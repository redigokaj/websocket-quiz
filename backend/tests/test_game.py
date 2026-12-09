import asyncio
import time

import fakeredis
from fastapi.testclient import TestClient

from app.bus import RedisBus
from app.engine import CLOSE_REPLACED, GameEngine, score_answer
from app.main import app
from app.models import Quiz
from app.store import InMemoryGameStore, RedisGameStore

QUIZ = {
    "title": "Test quiz",
    "questions": [
        {"text": "2 + 2?", "options": ["3", "4"], "correct_index": 1, "time_limit": 10},
        {"text": "Sky colour?", "options": ["Blue", "Green", "Red"], "correct_index": 0},
    ],
}


def recv_until(ws, predicate):
    for _ in range(50):
        msg = ws.receive_json()
        if predicate(msg):
            return msg
    raise AssertionError("expected message not received")


def test_score_answer():
    assert score_answer(False, 1, 20) == 0
    assert score_answer(True, 0, 20) == 1000
    assert score_answer(True, 20, 20) == 500


def test_invalid_quiz_rejected():
    with TestClient(app) as client:
        bad = {"title": "x", "questions": [{"text": "q", "options": ["a", "b"], "correct_index": 5}]}
        assert client.post("/api/games", json=bad).status_code == 422


def test_full_game_flow():
    # `with` runs the app's startup, which starts the event bus and the ticker.
    with TestClient(app) as client:
        r = client.post("/api/games", json=QUIZ)
        assert r.status_code == 201
        game_id, token = r.json()["game_id"], r.json()["presenter_token"]
        assert client.get(f"/api/games/{game_id}").json()["phase"] == "lobby"

        with client.websocket_connect(f"/ws/presenter/{game_id}?token=wrong") as bad:
            try:
                bad.receive_json()
                raise AssertionError("should have been closed")
            except Exception as e:  # WebSocketDisconnect
                assert getattr(e, "code", None) == 4403

        with (
            client.websocket_connect(f"/ws/presenter/{game_id}?token={token}") as pres,
            client.websocket_connect(f"/ws/player/{game_id}") as alice,
            client.websocket_connect(f"/ws/player/{game_id}") as bob,
        ):
            assert pres.receive_json()["phase"] == "lobby"

            alice.send_json({"type": "join", "name": "Alice"})
            alice_id = recv_until(alice, lambda m: m["type"] == "joined")["player_id"]
            bob.send_json({"type": "join", "name": "alice"})
            assert recv_until(bob, lambda m: m["type"] == "error")["message"] == "That name is already taken"
            bob.send_json({"type": "join", "name": "Bob"})
            recv_until(bob, lambda m: m["type"] == "joined")
            recv_until(pres, lambda m: m["type"] == "state" and m["player_count"] == 2)

            # Question 1: players must not see the correct answer.
            pres.send_json({"type": "start"})
            q = recv_until(alice, lambda m: m["type"] == "state" and m["phase"] == "question")
            assert q["correct_index"] is None and q["question"]["text"] == "2 + 2?"

            alice.send_json({"type": "answer", "option": 1})
            alice.send_json({"type": "answer", "option": 0})
            assert recv_until(alice, lambda m: m["type"] == "error")["message"] == "You already answered"
            bob.send_json({"type": "answer", "option": 0})

            # Everyone answered -> auto reveal.
            rev = recv_until(pres, lambda m: m["type"] == "state" and m["phase"] == "reveal")
            assert rev["correct_index"] == 1 and rev["distribution"] == [1, 1]
            me = recv_until(alice, lambda m: m["type"] == "state" and m["phase"] == "reveal")["you"]
            assert me["correct"] is True and me["points"] > 900 and me["rank"] == 1

            # Question 2, presenter ends it early, then finishes.
            pres.send_json({"type": "next"})
            recv_until(pres, lambda m: m["type"] == "state" and m["phase"] == "question")
            pres.send_json({"type": "next"})
            recv_until(pres, lambda m: m["type"] == "state" and m["phase"] == "reveal")
            pres.send_json({"type": "next"})
            fin = recv_until(alice, lambda m: m["type"] == "state" and m["phase"] == "finished")
            assert fin["podium"][0]["name"] == "Alice"

        # Reconnect with the stored player id keeps the score.
        with client.websocket_connect(f"/ws/player/{game_id}") as again:
            again.send_json({"type": "join", "player_id": alice_id})
            recv_until(again, lambda m: m["type"] == "joined")
            st = recv_until(again, lambda m: m["type"] == "state")
            assert st["you"]["name"] == "Alice" and st["you"]["score"] > 900


def test_in_memory_deadlines_pop_once():
    async def run():
        store = InMemoryGameStore()
        await store.schedule_deadline("G", 0, time.time() - 1)
        await store.schedule_deadline("G", 1, time.time() + 60)
        assert await store.pop_due(time.time()) == [("G", 0)]
        assert await store.pop_due(time.time()) == []

    asyncio.run(run())


# ------------------------------------------------------------- multi-instance


class FakeWS:
    def __init__(self) -> None:
        self.msgs: list[dict] = []
        self.closed: int | None = None

    async def send_json(self, msg: dict) -> None:
        self.msgs.append(msg)

    async def close(self, code: int) -> None:
        self.closed = code

    def last_state(self) -> dict | None:
        return next((m for m in reversed(self.msgs) if m["type"] == "state"), None)


async def eventually(predicate, timeout: float = 3.0) -> None:
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > deadline:
            raise AssertionError("condition not met in time")
        await asyncio.sleep(0.02)


def test_two_instances_share_games_through_redis():
    """A presenter on instance A and players on instance B play the same game."""

    async def run():
        server = fakeredis.FakeServer()

        def instance() -> GameEngine:
            r = fakeredis.aioredis.FakeRedis(server=server, decode_responses=True)
            return GameEngine(RedisGameStore(r, 3600), RedisBus(r))

        a, b = instance(), instance()
        await a.start()
        await b.start()
        await asyncio.sleep(0.1)  # let both subscribe to pub/sub
        try:
            game = await a.store.create(Quiz.model_validate(QUIZ))
            assert (await b.store.get(game.id)).quiz.title == "Test quiz"

            pres = FakeWS()
            await a.connect_presenter(game, pres)

            alice = FakeWS()
            player = await b.join_player(game.id, alice, "conn-1", "Alice", None)
            await eventually(lambda: pres.last_state()["player_count"] == 1)

            await a.presenter_action(game.id, {"type": "start"})
            await eventually(lambda: (alice.last_state() or {}).get("phase") == "question")

            await b.answer(game.id, player.id, 1)  # the only player answered -> reveal
            await eventually(lambda: pres.last_state()["phase"] == "reveal")
            assert pres.last_state()["players"][0]["score"] > 900

            # The same player reconnects on instance A: B closes its old socket,
            # and the old socket's disconnect must not mark the player offline.
            alice2 = FakeWS()
            await a.join_player(game.id, alice2, "conn-2", "", player.id)
            await eventually(lambda: alice.closed == CLOSE_REPLACED)
            await b.disconnect_player(game.id, player.id, "conn-1")
            assert (await a.store.get(game.id)).players[player.id].connected is True

            # Question timer: only one instance receives a due deadline.
            await a.store.schedule_deadline("X", 0, time.time() - 1)
            got = await asyncio.gather(a.store.pop_due(time.time()), b.store.pop_due(time.time()))
            assert sorted(len(g) for g in got) == [0, 1]
        finally:
            await a.stop()
            await b.stop()

    asyncio.run(run())


def test_question_times_out_on_another_instance():
    """The instance that started the question dies; another one still reveals it."""

    async def run():
        server = fakeredis.FakeServer()

        def instance() -> GameEngine:
            r = fakeredis.aioredis.FakeRedis(server=server, decode_responses=True)
            return GameEngine(RedisGameStore(r, 3600), RedisBus(r))

        a, b = instance(), instance()
        await b.start()
        await asyncio.sleep(0.1)
        try:
            game = await a.store.create(Quiz.model_validate(QUIZ))
            pres = FakeWS()
            await b.connect_presenter(game, pres)
            await b.join_player(game.id, FakeWS(), "c", "Alice", None)

            # Instance A (never started, so no ticker) starts the question, and
            # we move its deadline into the past to avoid waiting 10 seconds.
            await a.presenter_action(game.id, {"type": "start"})
            await a.store.schedule_deadline(game.id, 0, time.time() - 1)
            await eventually(lambda: pres.last_state()["phase"] == "reveal")
        finally:
            await b.stop()

    asyncio.run(run())
