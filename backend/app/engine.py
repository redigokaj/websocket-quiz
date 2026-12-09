"""Game engine: state transitions, scoring, timers and broadcasting.

The engine is safe to run as several instances that share a Redis store:

* every change happens inside `store.lock(game_id)` and is saved to the store;
* after a change, an event is published on the bus, and each instance pushes
  fresh state to the sockets it holds (`_on_event`);
* question deadlines live in the store, and each instance polls them
  (`_ticker`), so a timer does not depend on any one instance staying up.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import secrets
import time
from collections import defaultdict
from dataclasses import dataclass
from typing import Any

from fastapi import WebSocket

from .bus import Event, EventBus
from .models import Answer, Game, Phase, Player
from .store import GameStore

log = logging.getLogger(__name__)

MAX_POINTS = 1000
MAX_NAME_LENGTH = 24
TICK_SECONDS = 0.2

# WebSocket close codes (4000-4999 are reserved for applications).
CLOSE_KICKED = 4001
CLOSE_REPLACED = 4002


class GameError(Exception):
    """An error that should be reported back to the client that caused it."""


def score_answer(correct: bool, elapsed: float, time_limit: int) -> int:
    """Correct answers earn 500..1000 points depending on speed."""
    if not correct:
        return 0
    ratio = min(max(elapsed / time_limit, 0.0), 1.0)
    return round(MAX_POINTS * (1 - ratio / 2))


@dataclass
class PlayerConn:
    conn_id: str
    ws: WebSocket


class Connections:
    """Live sockets held by *this* instance, per game."""

    def __init__(self) -> None:
        self.presenters: dict[str, set[WebSocket]] = defaultdict(set)
        self.players: dict[str, dict[str, PlayerConn]] = defaultdict(dict)

    def has_game(self, game_id: str) -> bool:
        return bool(self.presenters.get(game_id) or self.players.get(game_id))

    def drop_game(self, game_id: str) -> None:
        self.presenters.pop(game_id, None)
        self.players.pop(game_id, None)


async def _send(ws: WebSocket, payload: dict[str, Any]) -> None:
    with contextlib.suppress(Exception):
        await ws.send_json(payload)


async def _close(ws: WebSocket, code: int) -> None:
    with contextlib.suppress(Exception):
        await ws.close(code=code)


class GameEngine:
    def __init__(self, store: GameStore, bus: EventBus) -> None:
        self.store = store
        self.bus = bus
        self.conns = Connections()
        self._tasks: list[asyncio.Task[None]] = []

    async def start(self) -> None:
        self._tasks = [
            asyncio.create_task(self.bus.run(self._on_event)),
            asyncio.create_task(self._ticker()),
        ]

    async def stop(self) -> None:
        for t in self._tasks:
            t.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        await self.store.close()

    # ------------------------------------------------------------------ views

    @staticmethod
    def _question_payload(game: Game) -> dict[str, Any] | None:
        q = game.current_question
        if q is None or game.phase in (Phase.LOBBY, Phase.FINISHED):
            return None
        return {"text": q.text, "options": q.options, "time_limit": q.time_limit}

    def _base_view(self, game: Game) -> dict[str, Any]:
        q = game.current_question
        reveal = game.phase == Phase.REVEAL and q is not None
        return {
            "type": "state",
            "game_id": game.id,
            "title": game.quiz.title,
            "phase": game.phase.value,
            "question_index": game.current_index,
            "total_questions": len(game.quiz.questions),
            "question": self._question_payload(game),
            "time_left": round(game.time_left(), 2),
            "correct_index": q.correct_index if reveal else None,
            "player_count": len(game.players),
        }

    def presenter_view(self, game: Game) -> dict[str, Any]:
        view = self._base_view(game)
        q = game.current_question
        distribution = None
        if game.phase == Phase.REVEAL and q is not None:
            distribution = [0] * len(q.options)
            for a in game.answers.values():
                distribution[a.option] += 1
        view.update(
            role="presenter",
            answered_count=len(game.answers),
            distribution=distribution,
            players=[
                {
                    "id": p.id,
                    "name": p.name,
                    "score": p.score,
                    "connected": p.connected,
                    "last_points": game.answers[p.id].points if p.id in game.answers else 0,
                }
                for p in game.leaderboard()
            ],
        )
        return view

    def player_view(self, game: Game, player_id: str) -> dict[str, Any]:
        view = self._base_view(game)
        player = game.players.get(player_id)
        answer = game.answers.get(player_id)
        show_result = game.phase == Phase.REVEAL
        view.update(
            role="player",
            you=None
            if player is None
            else {
                "id": player.id,
                "name": player.name,
                "score": player.score,
                "rank": game.rank_of(player_id),
                "answer": answer.option if answer else None,
                "correct": answer.correct if (answer and show_result) else None,
                "points": answer.points if (answer and show_result) else None,
            },
            podium=[{"name": p.name, "score": p.score} for p in game.leaderboard()[:3]]
            if game.phase == Phase.FINISHED
            else None,
        )
        return view

    # ------------------------------------------------------ events & broadcast

    async def _publish_state(self, game_id: str) -> None:
        await self.bus.publish({"kind": "state", "game_id": game_id})

    async def _on_event(self, event: Event) -> None:
        """Runs on every instance for every event, including its own."""
        game_id = event["game_id"]
        if event["kind"] == "state":
            if not self.conns.has_game(game_id):
                return
            game = await self.store.get(game_id)
            if game is not None:
                await self._broadcast_local(game)
        elif event["kind"] == "close_player":
            # Close a player's socket if it is held here, unless it is the one to keep.
            conn = self.conns.players.get(game_id, {}).get(event["player_id"])
            if conn is None or conn.conn_id == event.get("keep_conn_id"):
                return
            del self.conns.players[game_id][event["player_id"]]
            if event.get("payload"):
                await _send(conn.ws, event["payload"])
            await _close(conn.ws, event["code"])

    async def _broadcast_local(self, game: Game) -> None:
        sends = [_send(ws, self.presenter_view(game)) for ws in list(self.conns.presenters.get(game.id, ()))]
        sends += [
            _send(c.ws, self.player_view(game, pid))
            for pid, c in list(self.conns.players.get(game.id, {}).items())
        ]
        if sends:
            await asyncio.gather(*sends)

    # ------------------------------------------------------- presenter side

    async def connect_presenter(self, game: Game, ws: WebSocket) -> None:
        self.conns.presenters[game.id].add(ws)
        await _send(ws, self.presenter_view(game))

    def disconnect_presenter(self, game_id: str, ws: WebSocket) -> None:
        self.conns.presenters[game_id].discard(ws)
        if not self.conns.presenters[game_id]:
            del self.conns.presenters[game_id]

    async def presenter_action(self, game_id: str, msg: dict[str, Any]) -> None:
        action = msg.get("type")
        kicked: str | None = None
        async with self.store.lock(game_id):
            game = await self._require(game_id)
            if action == "start":
                if game.phase != Phase.LOBBY:
                    raise GameError("Game already started")
                if not game.players:
                    raise GameError("Wait for at least one player to join")
                await self._start_question(game, 0)
            elif action == "next":
                if game.phase == Phase.QUESTION:
                    self._reveal(game)
                elif game.phase == Phase.REVEAL:
                    nxt = game.current_index + 1
                    if nxt < len(game.quiz.questions):
                        await self._start_question(game, nxt)
                    else:
                        game.phase = Phase.FINISHED
                else:
                    raise GameError(f"Cannot advance from phase '{game.phase}'")
            elif action == "end":
                game.phase = Phase.FINISHED
            elif action == "kick":
                kicked = str(msg.get("player_id", ""))
                if game.players.pop(kicked, None) is None:
                    raise GameError("Unknown player")
                game.answers.pop(kicked, None)
            else:
                raise GameError(f"Unknown action '{action}'")
            await self.store.save(game)
        if kicked:
            await self.bus.publish({
                "kind": "close_player", "game_id": game.id, "player_id": kicked,
                "code": CLOSE_KICKED, "payload": {"type": "kicked"},
            })
        await self._publish_state(game.id)

    # ---------------------------------------------------------- player side

    async def join_player(
        self, game_id: str, ws: WebSocket, conn_id: str, name: str, player_id: str | None
    ) -> Player:
        async with self.store.lock(game_id):
            game = await self._require(game_id)
            player = game.players.get(player_id) if player_id else None
            if player is None:
                name = " ".join(name.split())[:MAX_NAME_LENGTH]
                if not name:
                    raise GameError("Please enter a name")
                if any(p.name.lower() == name.lower() for p in game.players.values()):
                    raise GameError("That name is already taken")
                if game.phase == Phase.FINISHED:
                    raise GameError("This game has already finished")
                player = Player(id=secrets.token_urlsafe(12), name=name)
                game.players[player.id] = player
            player.connected = True
            player.conn_id = conn_id
            await self.store.save(game)

        # A newer connection for the same player replaces the old one (page
        # refresh, second tab), whichever instance the old one is on.
        local = self.conns.players[game.id]
        old = local.get(player.id)
        local[player.id] = PlayerConn(conn_id, ws)
        if old is not None and old.conn_id != conn_id:
            await _close(old.ws, CLOSE_REPLACED)
        await self.bus.publish({
            "kind": "close_player", "game_id": game.id, "player_id": player.id,
            "code": CLOSE_REPLACED, "keep_conn_id": conn_id,
        })
        await _send(ws, {"type": "joined", "player_id": player.id, "name": player.name})
        await self._publish_state(game.id)
        return player

    async def disconnect_player(self, game_id: str, player_id: str, conn_id: str) -> None:
        local = self.conns.players.get(game_id, {})
        if (c := local.get(player_id)) is not None and c.conn_id == conn_id:
            del local[player_id]
        async with self.store.lock(game_id):
            game = await self.store.get(game_id)
            player = game.players.get(player_id) if game else None
            # Only the player's latest connection may mark them as offline.
            if game is None or player is None or player.conn_id != conn_id:
                return
            player.connected = False
            await self.store.save(game)
        await self._publish_state(game_id)

    async def answer(self, game_id: str, player_id: str, option: Any) -> None:
        async with self.store.lock(game_id):
            game = await self._require(game_id)
            q = game.current_question
            if game.phase != Phase.QUESTION or q is None or game.question_started_at is None:
                raise GameError("Not accepting answers right now")
            if player_id not in game.players:
                raise GameError("You are not part of this game")
            if player_id in game.answers:
                raise GameError("You already answered")
            if not isinstance(option, int) or not 0 <= option < len(q.options):
                raise GameError("Invalid option")

            elapsed = time.time() - game.question_started_at
            correct = option == q.correct_index
            points = score_answer(correct, elapsed, q.time_limit)
            game.answers[player_id] = Answer(option, elapsed, correct, points)

            connected = {pid for pid, p in game.players.items() if p.connected}
            if connected and connected.issubset(game.answers):
                self._reveal(game)  # everyone answered, no need to wait
            await self.store.save(game)
        await self._publish_state(game_id)

    # ------------------------------------------------------------- internals

    async def _require(self, game_id: str) -> Game:
        game = await self.store.get(game_id)
        if game is None:
            raise GameError("Game not found")
        return game

    async def _start_question(self, game: Game, index: int) -> None:
        game.phase = Phase.QUESTION
        game.current_index = index
        game.answers = {}
        game.question_started_at = time.time()
        limit = game.quiz.questions[index].time_limit
        await self.store.schedule_deadline(game.id, index, game.question_started_at + limit)

    @staticmethod
    def _reveal(game: Game) -> None:
        for pid, a in game.answers.items():
            if pid in game.players:
                game.players[pid].score += a.points
        game.phase = Phase.REVEAL

    async def _ticker(self) -> None:
        """Reveal questions whose time is up. Runs on every instance."""
        while True:
            await asyncio.sleep(TICK_SECONDS)
            try:
                for game_id, index in await self.store.pop_due(time.time()):
                    await self._timeout(game_id, index)
            except Exception:
                log.exception("Ticker error")

    async def _timeout(self, game_id: str, index: int) -> None:
        async with self.store.lock(game_id):
            game = await self.store.get(game_id)
            # The deadline may be stale: the question was revealed early, or the game moved on.
            if game is None or game.phase != Phase.QUESTION or game.current_index != index:
                return
            self._reveal(game)
            await self.store.save(game)
        await self._publish_state(game_id)

    async def purge_inactive(self, max_idle_seconds: float) -> None:
        for gid in await self.store.purge_inactive(max_idle_seconds):
            self.conns.drop_game(gid)
            log.info("Purged inactive game %s", gid)
