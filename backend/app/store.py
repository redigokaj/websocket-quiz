"""Game storage, per-game locks and question deadlines.

Two implementations share the `GameStore` protocol:

* `InMemoryGameStore`: a single process, no dependencies (local development).
* `RedisGameStore`: shared by any number of backend instances.

Deadlines are what make the question timer work across instances: when a
question starts, its deadline is recorded in the store, and every instance
polls `pop_due()`. Exactly one instance receives each deadline, so the answer
is revealed once, even if the instance that started the question has died.
"""

from __future__ import annotations

import asyncio
import secrets
import time
from collections import defaultdict
from contextlib import AbstractAsyncContextManager
from typing import Protocol

from pydantic import TypeAdapter
from redis.asyncio import Redis

from .models import Game, Quiz

# Avoid look-alike characters (0/O, 1/I/L) so ids are easy to type from a screen.
_ID_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
_ID_LENGTH = 6


def _new_id() -> str:
    return "".join(secrets.choice(_ID_ALPHABET) for _ in range(_ID_LENGTH))


def _new_game(quiz: Quiz) -> Game:
    return Game(id=_new_id(), presenter_token=secrets.token_urlsafe(24), quiz=quiz)


class GameStore(Protocol):
    async def create(self, quiz: Quiz) -> Game: ...
    async def get(self, game_id: str) -> Game | None: ...
    async def save(self, game: Game) -> None: ...
    async def purge_inactive(self, max_idle_seconds: float) -> list[str]: ...
    def lock(self, game_id: str) -> AbstractAsyncContextManager[object]: ...
    async def schedule_deadline(self, game_id: str, question_index: int, at: float) -> None: ...
    async def pop_due(self, now: float) -> list[tuple[str, int]]: ...
    async def close(self) -> None: ...


def _deadline_member(game_id: str, index: int) -> str:
    return f"{game_id}:{index}"


def _parse_member(member: str) -> tuple[str, int]:
    game_id, index = member.rsplit(":", 1)
    return game_id, int(index)


# --------------------------------------------------------------------- memory


class InMemoryGameStore:
    def __init__(self) -> None:
        self._games: dict[str, Game] = {}
        self._locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._deadlines: dict[str, float] = {}

    async def create(self, quiz: Quiz) -> Game:
        game = _new_game(quiz)
        while game.id in self._games:
            game = _new_game(quiz)
        self._games[game.id] = game
        return game

    async def get(self, game_id: str) -> Game | None:
        return self._games.get(game_id.upper())

    async def save(self, game: Game) -> None:
        game.last_activity = time.time()
        self._games[game.id] = game

    async def purge_inactive(self, max_idle_seconds: float) -> list[str]:
        cutoff = time.time() - max_idle_seconds
        stale = [gid for gid, g in self._games.items() if g.last_activity < cutoff]
        for gid in stale:
            del self._games[gid]
            self._locks.pop(gid, None)
        return stale

    def lock(self, game_id: str) -> asyncio.Lock:
        return self._locks[game_id]

    async def schedule_deadline(self, game_id: str, question_index: int, at: float) -> None:
        self._deadlines[_deadline_member(game_id, question_index)] = at

    async def pop_due(self, now: float) -> list[tuple[str, int]]:
        due = [m for m, at in self._deadlines.items() if at <= now]
        for m in due:
            del self._deadlines[m]
        return [_parse_member(m) for m in due]

    async def close(self) -> None:
        pass


# ---------------------------------------------------------------------- redis

_game_json = TypeAdapter(Game)


class RedisGameStore:
    """Games are JSON strings at `quiz:game:<id>`, and they expire after `ttl` seconds idle."""

    DEADLINES_KEY = "quiz:deadlines"  # sorted set: "<game_id>:<question_index>" -> unix time

    def __init__(self, redis: Redis, ttl_seconds: int) -> None:
        self.redis = redis
        self.ttl = ttl_seconds

    @staticmethod
    def _key(game_id: str) -> str:
        return f"quiz:game:{game_id.upper()}"

    async def create(self, quiz: Quiz) -> Game:
        while True:
            game = _new_game(quiz)
            # NX: never overwrite an existing game that has the same id.
            if await self.redis.set(self._key(game.id), _game_json.dump_json(game), nx=True, ex=self.ttl):
                return game

    async def get(self, game_id: str) -> Game | None:
        data = await self.redis.get(self._key(game_id))
        return None if data is None else _game_json.validate_json(data)

    async def save(self, game: Game) -> None:
        game.last_activity = time.time()
        await self.redis.set(self._key(game.id), _game_json.dump_json(game), ex=self.ttl)

    async def purge_inactive(self, max_idle_seconds: float) -> list[str]:
        return []  # Redis expires idle games on its own (see `ttl`)

    def lock(self, game_id: str) -> AbstractAsyncContextManager[object]:
        # `timeout` frees the lock if its holder crashes. `blocking_timeout` bounds the wait.
        return self.redis.lock(f"quiz:lock:{game_id.upper()}", timeout=10, blocking_timeout=10)

    async def schedule_deadline(self, game_id: str, question_index: int, at: float) -> None:
        await self.redis.zadd(self.DEADLINES_KEY, {_deadline_member(game_id, question_index): at})

    async def pop_due(self, now: float) -> list[tuple[str, int]]:
        members = await self.redis.zrangebyscore(self.DEADLINES_KEY, "-inf", now)
        won = []
        for m in members:
            # ZREM returns 1 only to the instance that actually removed it: exactly-once.
            if await self.redis.zrem(self.DEADLINES_KEY, m):
                won.append(_parse_member(m))
        return won

    async def close(self) -> None:
        await self.redis.aclose()
