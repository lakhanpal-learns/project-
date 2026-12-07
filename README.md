# Random Video Chat Platform

An Omegle-style random video chat app built with **TypeScript, Express, Socket.io and WebRTC**, including a moderation filter, reporting/ban system and an admin dashboard.

## Features

- 🎥 Peer-to-peer video/audio via WebRTC (direct browser-to-browser)
- 🔀 Instant random matchmaking with a **Next** button
- 🎤 Mic and 📷 camera on/off toggles
- 💬 Moderated text chat (explicit words are blocked)
- 🚩 Report button + IP ban list
- 🛡️ Security headers, CORS, rate limiting, small payload limits
- 📊 Admin dashboard (live stats, reports, ban/unban)
- 🧩 Cluster-ready: set `REDIS_URL` to enable the Socket.io Redis adapter
- 👤 Graceful single-instance mode when no Redis is configured (free/local)

## Quick start

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env
npm run dev
```

Open **http://localhost:5000** in two browser tabs (or two devices on the same network) and press **Start** in both.

Admin dashboard: **http://localhost:5000/admin**
(default token: `change-me-admin-token` — change it in `.env`)

## Production build

```bash
npm run build
npm start
```

## Run with Docker (scalable, cluster-ready)

A multi-instance stack is included: **Nginx → (3× app) → Redis**.

```bash
docker compose up --build --scale app=3
```

Open **http://localhost**. All app instances share Socket.io events through
Redis, so users on different containers can still be paired together.

| File | Purpose |
|------|---------|
| `Dockerfile` | Multi-stage build (TypeScript → slim runtime, healthcheck) |
| `docker-compose.yml` | Redis + app + Nginx reverse proxy |
| `nginx.conf` | WebSocket upgrade + load balancing across app instances |

Set `ADMIN_TOKEN` before launching:

```bash
# Windows PowerShell
$env:ADMIN_TOKEN="a-long-secret"; docker compose up --build --scale app=3

# Linux / macOS
ADMIN_TOKEN="a-long-secret" docker compose up --build --scale app=3
```

> **Scaling note:** with `REDIS_URL` set, the waiting queue and active pairs
> live in Redis, and the Socket.io Redis adapter delivers match/signaling
> events across containers. A user waiting on instance A can therefore be
> paired with a user on instance C — no sticky sessions required.

## Smoke test

With the server running:

```bash
node scripts/smoke.js
```

It connects two clients, checks they get matched, and confirms an explicit
message is rejected.

## Environment variables

| Variable | Description |
|----------|-------------|
| `PORT` | HTTP port (default `5000`) |
| `CORS_ORIGIN` | Allowed origin, e.g. `https://your-app.onrender.com` |
| `ADMIN_TOKEN` | Secret token for the admin API/dashboard |
| `REDIS_URL` | Optional Redis URL to enable multi-instance clustering |

## Deploy (free tier options)

### Render.com
1. Push this folder to a GitHub repo.
2. New **Web Service** → connect repo.
3. Build command: `npm install && npm run build`
4. Start command: `npm start`
5. Add environment variables (`ADMIN_TOKEN`, `CORS_ORIGIN`).

### Railway.app
1. New project → deploy from GitHub.
2. (Optional) Add a Redis plugin and copy its URL into `REDIS_URL`.
3. Set environment variables and deploy.

> **Note on WebRTC and hosting:** WebRTC uses STUN for most connections. Some
> networks (strict NAT/symmetric NAT) require a **TURN** server. For a public
> product, add a TURN service (e.g. Metered/Twilio) to `rtcConfig.iceServers`
> in `public/app.js`.

## Project structure

```
src/
  config/      env + optional Redis adapter
  middleware/  security (helmet, CORS, rate limit)
  routes/      health + admin API
  services/    matchmaker + admin/moderation store
  sockets/     Socket.io event handlers
  utils/       explicit-word filter
  app.ts       Express app
  index.ts     server bootstrap
public/
  index.html   main UI
  app.js       WebRTC + chat client logic
  style.css    styling
  admin.html   admin dashboard
```

## Scaling / clustering

By default the matchmaker is in-memory (great for one instance / free tier).
For multiple instances:

1. Set `REDIS_URL` so Socket.io shares events across instances.
2. For a shared waiting queue across instances, replace the in-memory
   `waiting` array in `MatchService` with a Redis list (`LPUSH`/`RPOP`).

## Moderation limitations

The bundled filter blocks a fixed list of explicit words. It is **not** an
image/nudity classifier. Production-grade video moderation requires a
dedicated ML model or moderation API and human review. Do not advertise
"fully moderated" video until such a system is in place.
