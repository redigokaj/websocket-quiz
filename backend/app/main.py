"""FastAPI application: REST endpoints to create games, WebSockets to play them."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import secrets
import socket
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from redis.asyncio import Redis
from redis.exceptions import LockError

from .bus import EventBus, LocalBus, RedisBus
from .engine import GameEngine, GameError
from .models import Quiz
from .store import GameStore, InMemoryGameStore, RedisGameStore

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("quiz")

GAME_MAX_IDLE_SECONDS = int(os.getenv("GAME_MAX_IDLE_SECONDS", 6 * 3600))
FRONTEND_DIST = Path(os.getenv("FRONTEND_DIST", Path(__file__).parents[2] / "frontend" / "dist"))
# Set REDIS_URL (e.g. redis://redis:6379/0) to share games between several instances.
REDIS_URL = os.getenv("REDIS_URL")
INSTANCE_ID = os.getenv("INSTANCE_ID") or socket.gethostname()

# Custom WebSocket close codes (4000-4999 are reserved for applications).
WS_NOT_FOUND = 4404
WS_FORBIDDEN = 4403


def _build_engine() -> GameEngine:
    store: GameStore
    bus: EventBus
    if REDIS_URL:
        redis = Redis.from_url(REDIS_URL, decode_responses=True)
        store, bus = RedisGameStore(redis, GAME_MAX_IDLE_SECONDS), RedisBus(redis)
    else:
        store, bus = InMemoryGameStore(), LocalBus()
    return GameEngine(store, bus)


engine = _build_engine()


async def _janitor() -> None:
    while True:
        await asyncio.sleep(600)
        await engine.purge_inactive(GAME_MAX_IDLE_SECONDS)


@asynccontextmanager
async def lifespan(_: FastAPI):
    log.info("Instance %s using %s", INSTANCE_ID, "Redis" if REDIS_URL else "in-memory store")
    await engine.start()
    janitor = asyncio.create_task(_janitor())
    yield
    janitor.cancel()
    await engine.stop()


app = FastAPI(title="WebSocket Quiz", lifespan=lifespan)


@app.middleware("http")
async def add_instance_header(request: Request, call_next):
    # Shows which backend instance answered (useful to see the load balancer at work).
    response = await call_next(request)
    response.headers["X-Instance"] = INSTANCE_ID
    return response

app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "*").split(","),
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------- REST API


@app.post("/api/games", status_code=201)
async def create_game(quiz: Quiz) -> dict[str, str]:
    game = await engine.store.create(quiz)
    return {"game_id": game.id, "presenter_token": game.presenter_token}


@app.get("/api/games/{game_id}")
async def get_game(game_id: str) -> dict[str, str | int]:
    game = await engine.store.get(game_id)
    if game is None:
        raise HTTPException(404, "Game not found")
    return {
        "game_id": game.id,
        "title": game.quiz.title,
        "phase": game.phase.value,
        "player_count": len(game.players),
    }


@app.get("/api/health")
async def health() -> dict[str, str]:
    if REDIS_URL:
        await engine.store.redis.ping()  # type: ignore[attr-defined]
    return {"status": "ok", "instance": INSTANCE_ID}


# --------------------------------------------------------------- WebSockets


async def _send_error(ws: WebSocket, message: str) -> None:
    with contextlib.suppress(Exception):
        await ws.send_json({"type": "error", "message": message})


@app.websocket("/ws/presenter/{game_id}")
async def presenter_ws(ws: WebSocket, game_id: str, token: str = "") -> None:
    await ws.accept()
    game = await engine.store.get(game_id)
    if game is None:
        await ws.close(code=WS_NOT_FOUND, reason="Game not found")
        return
    if not secrets.compare_digest(token, game.presenter_token):
        await ws.close(code=WS_FORBIDDEN, reason="Invalid presenter token")
        return

    game_id = game.id
    await engine.connect_presenter(game, ws)
    try:
        while True:
            msg = await ws.receive_json()
            try:
                await engine.presenter_action(game_id, msg)
            except GameError as e:
                await _send_error(ws, str(e))
            except LockError:
                await _send_error(ws, "Server busy, please try again")
    except (WebSocketDisconnect, ValueError):
        pass
    finally:
        engine.disconnect_presenter(game_id, ws)


@app.websocket("/ws/player/{game_id}")
async def player_ws(ws: WebSocket, game_id: str) -> None:
    await ws.accept()
    game = await engine.store.get(game_id)
    if game is None:
        await ws.close(code=WS_NOT_FOUND, reason="Game not found")
        return
    game_id = game.id
    player_id: str | None = None
    conn_id = secrets.token_hex(8)

    try:
        # First phase: the client must identify itself. It sends either a new
        # name, or the player_id it got earlier (to resume after a refresh).
        while player_id is None:
            msg = await ws.receive_json()
            if msg.get("type") != "join":
                await _send_error(ws, "Join the game first")
                continue
            try:
                player = await engine.join_player(
                    game_id, ws, conn_id, str(msg.get("name", "")), msg.get("player_id") or None
                )
                player_id = player.id
            except GameError as e:
                await _send_error(ws, str(e))
            except LockError:
                await _send_error(ws, "Server busy, please try again")

        while True:
            msg = await ws.receive_json()
            try:
                if msg.get("type") == "answer":
                    await engine.answer(game_id, player_id, msg.get("option"))
                else:
                    raise GameError(f"Unknown message '{msg.get('type')}'")
            except GameError as e:
                await _send_error(ws, str(e))
            except LockError:
                await _send_error(ws, "Server busy, please try again")
    except (WebSocketDisconnect, ValueError):
        pass
    finally:
        if player_id is not None:
            await engine.disconnect_player(game_id, player_id, conn_id)


# ------------------------------------------------- built frontend (optional)
# In production, `npm run build` the frontend and this app serves it too, so a
# single process/domain hosts everything (and the QR code links just work).

if FRONTEND_DIST.is_dir():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    async def spa(path: str) -> FileResponse:
        file = (FRONTEND_DIST / path).resolve()
        if path and file.is_file() and file.is_relative_to(FRONTEND_DIST.resolve()):
            return FileResponse(file)
        return FileResponse(FRONTEND_DIST / "index.html")
