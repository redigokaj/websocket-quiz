# Live Quiz

A real-time quiz game with one presenter and many players.

- **backend/**: FastAPI + WebSockets. Game state lives in Redis, or in memory when `REDIS_URL` is not set.
- **frontend/**: React + TypeScript + Tailwind v4 + Vite. The message types shared with the backend are in `frontend/src/lib/types.ts`.
- **nginx/**: serves the built frontend and load-balances `/api` and `/ws` across the backends with round robin.
- **docker-compose.yml**: Redis, two backend instances and nginx.

## Screenshots

Click a screenshot to open it at full size.

<table>
  <tr>
    <td align="center"><a href="docs/screenshots/presenter-create-game.png"><img src="docs/screenshots/presenter-create-game.png" width="240" alt="Presenter building a quiz"></a><br><sub>Create a quiz</sub></td>
    <td align="center"><a href="docs/screenshots/presenter-lobby.png"><img src="docs/screenshots/presenter-lobby.png" width="240" alt="Lobby with game code, QR code and joined players"></a><br><sub>Lobby: code, QR code and players</sub></td>
    <td align="center"><a href="docs/screenshots/presenter-live-question.png"><img src="docs/screenshots/presenter-live-question.png" width="240" alt="Presenter showing a live question with timer"></a><br><sub>Live question (presenter)</sub></td>
  </tr>
  <tr>
    <td align="center"><a href="docs/screenshots/players.png"><img src="docs/screenshots/players.png" width="240" alt="Three players answering on their own screens"></a><br><sub>Players answering</sub></td>
    <td align="center"><a href="docs/screenshots/presenter-result.png"><img src="docs/screenshots/presenter-result.png" width="240" alt="Final results podium and leaderboard"></a><br><sub>Final results</sub></td>
    <td></td>
  </tr>
</table>

## Run with Docker (scalable setup)

```bash
docker compose up -d --build
```

Open http://localhost:8080/presenter. Set `PORT=80 docker compose up -d` to use another port.

```
                       ┌──────────────► backend-1 ──┐
browser ──► nginx :80 ─┤  round robin               ├──► redis
  (SPA, /api, /ws)     └──────────────► backend-2 ──┘   (games, pub/sub, locks, timers)
```

- **nginx** serves the built React app. Each new `/api` request or `/ws` connection goes to
  the next backend. The instances share a round-robin counter (`zone`) and know which
  instances are down. If an instance doesn't accept a connection within 2s, nginx tries the
  next one.
- **backend-1, backend-2** run the same image. Any instance can serve any game, so the
  presenter and the players of one game may be connected to different instances.
- **redis** stores the games (with an append-only file, kept in the `redis-data` volume).

Each response carries an `X-Instance` header, and `/api/health` returns the instance name, so
you can watch the rotation:

```bash
for i in 1 2 3 4; do curl -s localhost:8080/api/health; echo; done
```

To add an instance, copy the `backend-2` service in `docker-compose.yml` as `backend-3`, add
`server backend-3:8000 ...;` to the `upstream` block in `nginx/nginx.conf`, and run
`docker compose up -d --build`.

When you put this on a domain, terminate TLS in front of nginx (or in nginx itself). The QR
code then points to `https://your-domain/player/<id>`.

## Run in development

```bash
# terminal 1: backend on :8000
cd backend
uv sync
uv run uvicorn app.main:app --reload --port 8000

# terminal 2: frontend on :5173 (proxies /api and /ws to :8000)
cd frontend
npm install
npm run dev
```

Open http://localhost:5173/presenter, build a quiz and click **Create game**. You are sent to
`/presenter/<GAME_ID>`, which shows the game code and a QR code. Players join at
`/player/<GAME_ID>`, or at `/player` by typing the code.

Vite listens on your LAN (`host: true`). If you open the presenter page through your LAN IP
(for example `http://192.168.1.20:5173/presenter/...`), phones on the same Wi-Fi can scan the QR code.

To test with several players on one machine, open several tabs. Each tab is its own player
(see "Sessions" below).

## Run without Docker (single process)

```bash
cd frontend && npm ci && npm run build      # creates frontend/dist
cd ../backend && uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

When `frontend/dist` exists, the backend also serves the SPA, so the QR code
(`https://your-domain/player/<id>`) works without any extra setup. Without `REDIS_URL`,
state is in memory, so run **one** worker. Set `REDIS_URL` to run several. Your reverse proxy
must forward WebSocket upgrades on `/ws/`.

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `REDIS_URL` | not set (in-memory) | e.g. `redis://redis:6379/0`. Required for more than one instance |
| `INSTANCE_ID` | hostname | Name reported in `X-Instance` and `/api/health` |
| `GAME_MAX_IDLE_SECONDS` | `21600` | Inactive games are deleted after this many seconds (a Redis TTL with Redis) |
| `FRONTEND_DIST` | `../frontend/dist` | Built SPA to serve |
| `CORS_ORIGINS` | `*` | Comma-separated origins, when the frontend is hosted elsewhere |
| `VITE_API_URL` (frontend build) | same origin | Backend URL, when it runs on a different domain |

## How it works

### Game flow

`lobby → question → reveal → question → … → finished`

- The presenter sends `start`, then `next` to move forward. During a question, `next` reveals
  the answer early.
- Each question has a server-side timer. The answer is revealed automatically when time runs
  out, or as soon as every connected player has answered.
- Scoring: a correct answer is worth 500–1000 points, depending on how fast it came in.

### API

| | Endpoint | |
|---|---|---|
| `POST` | `/api/games` | Body `{title, questions:[{text, options[2-4], correct_index, time_limit}]}` → `{game_id, presenter_token}` |
| `GET` | `/api/games/{id}` | Public game info |
| `WS` | `/ws/presenter/{id}?token=…` | Client sends `{type: start \| next \| end \| kick, player_id?}` |
| `WS` | `/ws/player/{id}` | Client sends `{type:"join", name}` or `{type:"join", player_id}` (resume), then `{type:"answer", option}` |

After every change, the server pushes a full `{"type":"state", ...}` snapshot to each client.
The snapshot is tailored per role: players never receive the correct answer before the reveal.
Errors arrive as `{"type":"error","message"}`. Close codes: `4404` game not found,
`4403` bad presenter token, `4001` kicked, `4002` replaced by a newer connection.

### Sessions

- **Presenter:** the `presenter_token` is stored in `localStorage`. Only the browser that
  created the game can control it, and it can reopen `/presenter/<id>` after a restart.
- **Player:** the `player_id` is stored in `sessionStorage`. A refresh or a dropped
  connection resumes the same player with the same score. Each tab counts as a separate player.

### Running several instances

A WebSocket always lives in the instance that accepted it, so the instances coordinate through
Redis. Each part has an in-memory version, used when `REDIS_URL` is not set.

| Concern | Redis (`store.py`, `bus.py`) | In memory |
|---|---|---|
| Game state | JSON at `quiz:game:<id>`, with a TTL | dict |
| Changes to a game | distributed lock `quiz:lock:<id>` | `asyncio.Lock` |
| Pushing updates | after a change, the instance publishes on `quiz:events`, and every instance sends fresh state to the sockets it holds | direct call |
| Question timer | deadline in the sorted set `quiz:deadlines`. Every instance polls it every 200 ms, and `ZREM` makes sure only one reveals the question | dict |
| Kicks and reconnects | a `close_player` event closes the player's old socket on whichever instance holds it | same |

As a result, if an instance dies, its clients reconnect through nginx to another instance and
keep their scores. A running question is still revealed on time, because any instance can
handle its deadline.

## Tests

```bash
cd backend && uv run pytest
cd frontend && npm run typecheck   # `npm run build` also type-checks first
```
