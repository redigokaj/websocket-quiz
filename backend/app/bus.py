"""Event bus between backend instances.

A WebSocket lives in the instance that accepted it. When a game changes, the
instance that changed it publishes an event, and every instance (itself
included) reacts for the sockets it holds. With one process the bus is a
direct function call. With several, it is a Redis pub/sub channel.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any, Protocol

from redis.asyncio import Redis

log = logging.getLogger(__name__)

Event = dict[str, Any]
Handler = Callable[[Event], Awaitable[None]]


class EventBus(Protocol):
    async def publish(self, event: Event) -> None: ...
    async def run(self, handler: Handler) -> None:
        """Deliver events to `handler` until cancelled."""
        ...


class LocalBus:
    def __init__(self) -> None:
        self._handler: Handler | None = None

    async def publish(self, event: Event) -> None:
        if self._handler is not None:
            await self._handler(event)

    async def run(self, handler: Handler) -> None:
        self._handler = handler
        await asyncio.Event().wait()  # nothing to listen to: just stay alive


class RedisBus:
    CHANNEL = "quiz:events"

    def __init__(self, redis: Redis) -> None:
        self.redis = redis

    async def publish(self, event: Event) -> None:
        await self.redis.publish(self.CHANNEL, json.dumps(event))

    async def run(self, handler: Handler) -> None:
        while True:  # resubscribe if the connection to Redis drops
            try:
                async with self.redis.pubsub() as pubsub:
                    await pubsub.subscribe(self.CHANNEL)
                    async for msg in pubsub.listen():
                        if msg["type"] != "message":
                            continue
                        try:
                            await handler(json.loads(msg["data"]))
                        except Exception:
                            log.exception("Error handling event %r", msg["data"])
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("Redis pub/sub connection lost, retrying in 1s")
                await asyncio.sleep(1)
