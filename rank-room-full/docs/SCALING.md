# Scaling & resilience

Rank Room is built to stay reliable as traffic grows and to degrade gracefully when a
dependency fails. This guide covers the eight production concerns the project implements,
what is switched on for the live Railway Free deployment, and how to verify each piece.

| # | Capability | Implementation | Live on Railway Free |
| --- | --- | --- | --- |
| 1 | Rate limiting | `express-rate-limit` + Redis-backed shared stores with circuit-breaker fallback, plus per-username + client-IP login lock | **On** - Redis store, 120 req/min global, 10/min login, 5/15min reset, 5/10min enquiry |
| 2 | Load balancing | Node `cluster` in `backend/src/utils/loadBalancer.js` (`cluster.js` entrypoint) + Nginx/PM2 configs for upstream balancing | **On** - `CLUSTER_WORKERS=2` inside the single container (2 workers, round-robin) |
| 3 | Auto scaling | CPU-sized `CLUSTER_WORKERS=auto` (1-8), crash-loop restart throttle, stateless workers, `/api/health` + `/api/ready` probes, graceful shutdown | **App-level only** - Railway Free runs 1 replica; no platform autoscaler on Free |
| 4 | Redis cache | `backend/src/utils/cache.js` - zero-dependency RESP client, Redis + in-memory LRU fallback, cache middleware | **On** - Railway `Redis` service (`redis:8.2`), `cache` backend = `redis`, shared by both workers |
| 5 | Connection pooling | `mysql2` pool in `backend/src/db.js`, env-tunable, stats exposed in ops | **On** - pool of 10 per worker, 100 queued, 10s connect timeout |
| 6 | Message queue | MySQL `background_jobs` table + `backend/src/utils/jobQueue.js` worker (atomic claim, retry backoff, `SKIP LOCKED`) | **Code-ready, worker off** - `JOB_WORKER_ENABLED=false` to let the free service sleep; queued jobs remain in MySQL |
| 7 | Circuit breaker | `backend/src/utils/circuitBreaker.js` guarding Redis (rate limits + login lock) and password-reset webhook delivery | **On** - all breakers `CLOSED`; automatic memory fallback if Redis fails |
| 8 | Load testing | `loadtest/load-test.mjs` (zero-dep Node, read-only) and `loadtest/k6-load-test.js` (k6) + measured results below | **Runnable** - live smoke run completed with 0 failures |

Unit tests (`backend/test/production.test.js`) cover the limiter store fallback and breaker,
the login lock fallback, RESP `AUTH` handling, pool option parsing, cluster worker sizing,
queue backoff and idempotency fail-open behaviour. Run `npm run check && npm test` in
`backend/` (27 tests, no database needed).

## Request path (live topology)

```
Internet
  -> Railway edge (TLS, port 8080)
     -> rank-room container (1 vCPU / 0.5 GB on Free)
        -> Node cluster primary (pid 1)
           -> worker A (Express + static frontend + /api)
           -> worker B (Express + static frontend + /api)
              |-- MySQL 9 (mysql.railway.internal:3306)  -> data, sessions, job queue
              |-- Redis 8.2 (redis.railway.internal:6379) -> shared cache, rate-limit counters, login lock
```

Workers share nothing in process memory that matters for correctness: sessions,
idempotency keys, jobs and business data live in MySQL; rate-limit counters, the login lock
and cached API responses live in Redis (with per-worker memory fallback). No sticky sessions
are required.

## 1. Rate limiting

Limiters are registered in `backend/src/server.js`:

| Limiter | Scope | Default | Env override |
| --- | --- | --- | --- |
| `global` | all `/api/*` | 120 req / 60s per IP | `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS` |
| `auth` | `POST /api/auth/login` (successful logins are not counted) | 10 failed req / 60s per IP | `AUTH_RATE_LIMIT_MAX` |
| `forgot` | `POST /api/auth/forgot-password` | 5 req / 15 min per IP | `RESET_RATE_LIMIT_MAX` |
| `reset` | `POST /api/auth/reset-password` | 5 req / 15 min per IP | `RESET_RATE_LIMIT_MAX` |
| `enquiry` | `POST /api/enquiries` | 5 req / 10 min per IP | `ENQUIRY_RATE_LIMIT_MAX` |

- **Shared store.** `backend/src/utils/rateLimitStore.js` gives every limiter its own
  namespaced store (`rr:rl:<name>:<client-key>`). With `REDIS_URL` set it uses an atomic
  Lua script (`INCR` + `PTTL`/`PEXPIRE`) so all cluster workers and replicas enforce one
  limit per IP. Without `REDIS_URL` an in-process store is used.
- **Fail-open via circuit breaker.** Every Redis call runs through `CircuitBreaker`
  (threshold 3 failures, 15s reset by default). While Redis is unavailable or the breaker is
  OPEN, the store serves from its per-worker memory store and retries Redis after the reset
  window. Limits may temporarily apply per worker during an outage instead of globally.
- **Per-username + client-IP login lock.** `backend/src/utils/loginLock.js` (used by
  `routes/auth.routes.js`) counts failed logins per username **and** client IP in Redis
  (hashed key, 15-minute window); after 8 failures that username is locked from that IP for
  15 minutes. Another IP can still sign in, so an attacker cannot lock a known account out
  for everyone (the deployment-wide per-IP login limiter still bounds distributed guesses).
  A successful login from that IP clears its counter and lock. Memory fallback works the
  same way per worker.
- **Proxy awareness.** `TRUST_PROXY=1` is set on Railway so the limiter sees the real client
  IP from the platform edge. Set it to the real hop count if you add Nginx/Caddy in front.
- **Headers.** Responses include `RateLimit-Policy`, `RateLimit` and, when limited,
  `Retry-After` plus JSON `{"error":"Too many requests, please try again later."}` with HTTP 429.

**Live check:** after 107 more requests in the same minute window (13 earlier requests made
up the 120 budget), `GET /api/auth/me` returned `429`, `Retry-After: 5`,
`RateLimit-Policy: 120;w=60`, `RateLimit-Remaining: 0` - one shared counter across both
workers.

Tune with: `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`, `AUTH_RATE_LIMIT_MAX`,
`RESET_RATE_LIMIT_MAX`, `ENQUIRY_RATE_LIMIT_MAX`, `RATE_LIMIT_BREAKER_THRESHOLD`,
`RATE_LIMIT_BREAKER_RESET_MS`, `LOGIN_LOCK_BREAKER_THRESHOLD`, `LOGIN_LOCK_BREAKER_RESET_MS`.

## 2. Load balancing

- **In-container cluster.** `backend/src/utils/loadBalancer.js` forks `CLUSTER_WORKERS`
  copies of the Express app (`backend/src/cluster.js` is the Dockerfile `CMD`). On Linux
  (Railway containers) connections are distributed round-robin by the Node cluster primary.
  `CLUSTER_WORKERS=2` is set on the live service. Workers can also be started with
  `npm run start:cluster` or `CLUSTER_WORKERS=2 npm start`.
- **Worker lifecycle.** The primary restarts crashed workers after 250 ms and throttles crash
  loops (>5 exits in 10s pauses restarts for 30s). `SIGINT`/`SIGTERM` are forwarded to
  workers; each worker stops accepting connections, closes the HTTP server, the cache client
  and the MySQL pool within a 10s force-exit window (the primary allows 12s).
- **Upstream load balancing (for multiple hosts/ports).** `deploy/nginx.conf` is a ready
  reverse-proxy example (gzip, static caching, `X-Forwarded-For`, health-checked upstreams);
  `deploy/pm2.config.cjs` runs cluster mode under PM2 on a VM. Use `/api/health` for
  liveness and `/api/ready` for readiness.
- **Live evidence.** 10 sequential authenticated requests to
  `GET /api/ops/infrastructure` returned worker PIDs `9` and `10` split 5 / 5; both workers
  logged `Rank Room listening on 0.0.0.0:8080` under primary PID 1.

Note: the two workers share the container's single vCPU on Railway Free. The cluster mainly
improves overlap of I/O-bound waits (MySQL, Redis, network) and keeps the app serving while a
worker restarts; it does not double CPU capacity.

## 3. Auto scaling

Honest scope on the free tier: **Railway Free runs one replica per service and has no
auto-scaler.** This project therefore provides app-level scale readiness and horizontal
configs you can enable on a paid plan or your own servers:

- `CLUSTER_WORKERS=auto` sizes workers to the available CPU count (capped at 8), or set an
  explicit number (1-32). Resolved via `resolveWorkerCount()` and reported in
  `/api/ops/infrastructure` as `config.clusterWorkers`.
- **Stateless API workers**: sessions/idempotency/jobs in MySQL, shared limits and cache in
  Redis, static frontend included in each worker - so extra replicas need no sticky sessions.
- **Probes**: `GET /api/health` (no DB touch, used by Railway healthcheck) and authenticated
  `GET /api/ready` (checks MySQL, cached 5s) for load-balancer readiness.
- **Graceful shutdown** makes rolling deploys/scale-in safe (`server.js` `shutdown()`).
- **Pool sizing** is per worker: with `DB_CONNECTION_LIMIT=10` and 2 workers the app can open
  up to 20 MySQL connections; raise MySQL `max_connections` or lower the pool limit before
  scaling to many replicas.
- To scale horizontally: run more `rank-room` replicas on a plan that allows it (or multiple
  containers behind `deploy/nginx.conf`), set the same `REDIS_URL` and DB env on every
  replica, keep `CLUSTER_WORKERS` modest per replica, and point the platform/proxy at
  `/api/health` and `/api/ready`.

## 4. Redis cache

- `backend/src/utils/cache.js` implements a small RESP client (`RespClient`) with no external
  dependencies, plus `MemoryCache` (LRU with TTL) and `CacheService`.
- When `REDIS_URL` is set, reads/writes go to Redis and memory is kept as fallback. If Redis
  errors, the service logs once, increments `redisErrors`, and uses memory so requests never
  fail because of the cache. `Cache-Control: no-store` stays on all API responses; cached
  payloads are private (keyed by session/role/institute) and mutations invalidate keys.
- Cached endpoints include `GET /api/admin/overview` (15s TTL, `X-Cache: HIT|MISS`) and the
  ranks listing (20s TTL); mutation middleware invalidates on successful writes.
- Timeouts: `REDIS_COMMAND_TIMEOUT_MS=1500`, `REDIS_CONNECT_TIMEOUT_MS=3000` (defaults). The
  client sends `AUTH` before any command (fixed and covered by a unit test), detects command
  timeouts, destroys the socket and fails pending commands so replies can never shift queues.
- On Railway, the `Redis` service (`redis:8.2`, private networking) is wired into `rank-room`
  as `REDIS_URL=${{Redis.REDIS_URL}}`. `backend/src/utils/redis.js` keeps a separate shared
  connection for limiters/login lock so cache traffic cannot head-of-line block them.

**Live check:** `GET /api/admin/overview` #1 returned `X-Cache: MISS` on worker 9, #2 returned
`X-Cache: HIT` on worker 10; `/api/ops/infrastructure` reported `cache.backend: "redis"`,
`redisErrors: 0` and 0 Redis errors on both workers.

## 5. Connection pooling

`backend/src/db.js` creates one `mysql2/promise` pool per worker:

| Env | Default | Meaning |
| --- | --- | --- |
| `DB_CONNECTION_LIMIT` | `10` | Max simultaneous connections per worker (1-100) |
| `DB_QUEUE_LIMIT` | `100` | Max waiting requests (`0` = unlimited) |
| `DB_CONNECT_TIMEOUT_MS` | `10000` | TCP/connect timeout |
| `DB_WAIT_FOR_CONNECTIONS` | `true` | Queue requests when the pool is full (false returns an error instead) |
| `DB_KEEP_ALIVE` | `true` | TCP keep-alive for idle pooled connections |
| `DB_MAX_IDLE` / `DB_IDLE_TIMEOUT_MS` | unset | Opt-in idle reaper so free-tier services can sleep |

- Live Railway sets `DB_MAX_IDLE=2`, `DB_IDLE_TIMEOUT_MS=30000`; `DB_CONNECTION_LIMIT` is
  left at 10 (so 2 workers x 10 = 20 max connections).
- Pool health is exposed at `GET /api/ops/infrastructure` under `dbPool`
  (`totalConnections`, `activeConnections`, `freeConnections`, `queuedRequests`,
  `connectionLimit`, `queueLimit`, `waitForConnections`, `connectTimeoutMs`).
- Invalid env values fall back to defaults (unit-tested); `buildPoolOptions(env)` is pure.

## 6. Message queue

- Durable queue in MySQL: table `background_jobs` (create with
  `database/04_background_jobs.sql` if missing). `backend/src/utils/jobQueue.js` supports
  `enqueue`, `claimNext` (`SELECT ... FOR UPDATE SKIP LOCKED` so multiple workers never grab
  the same job), retries with capped exponential backoff (`backoffSeconds`: 5, 10, 20, ...
  max 300s), and stats.
- Current producer: password-reset delivery (`PASSWORD_RESET_DELIVERY` job when
  `PASSWORD_RESET_DELIVERY_URL` is configured; enqueued by `auth.routes.js`).
- Worker: `startWorker()` polls every `JOB_WORKER_INTERVAL_MS` (default 1000 ms) when
  `JOB_WORKER_ENABLED` is not `false`. On the Free plan it is **disabled**
  (`JOB_WORKER_ENABLED=false`) because polling every second prevents the service and database
  from idling, burning the monthly credit. Jobs stay `QUEUED` in MySQL and are processed as
  soon as a worker is enabled.
- Super Admin endpoints: `GET /api/ops/queue/:jobId` (job status) and
  `GET /api/ops/infrastructure` (`queue` counts by status).
- Live check: `queue: {"QUEUED":0,"RUNNING":0,"DONE":0,"FAILED":0}`,
  `config.jobWorkerEnabled: false`. The worker enable/disable path and backoff maths are
  unit-tested; there is no live worker processing jobs on Free by design.

## 7. Circuit breaker

`backend/src/utils/circuitBreaker.js` implements `CLOSED -> OPEN -> HALF_OPEN -> CLOSED`:

- In `OPEN`, calls fail immediately with `CircuitOpenError` until `resetTimeoutMs` passes.
- The next call after the timeout moves to `HALF_OPEN`; a success (after
  `successThreshold`, default 1) closes it, a failure re-opens it.
- `execute(fn)` wraps async calls; `getState()` reports state, failures, rejections,
  `retryAfterMs` and `lastFailure`.

Where it is used:

| Dependency | Location | Behaviour when open |
| --- | --- | --- |
| Rate-limit Redis | `utils/rateLimitStore.js` (`rate-limit-redis:<limiter>`) | Use per-worker memory limiter; skip Redis until reset window elapses |
| Login-lock Redis | `utils/loginLock.js` (`login-lock-redis`) | Use per-worker memory failure counter/lock |
| Password-reset webhook | `utils/delivery.js` (`deliveryBreaker`, `DELIVERY_BREAKER_THRESHOLD` / `DELIVERY_BREAKER_RESET_MS`) | Delivery job fails fast and is retried by the queue with backoff |

Breaker states are visible in `/api/ops/infrastructure` under `circuitBreakers`,
`rateLimits.limiters[].circuitBreaker` and `loginLock.circuitBreaker`. Unit tests cover both
the generic breaker and the Redis limiter store opening, skipping Redis while open, and
recovering after the reset timeout. Verified locally against an unreachable Redis
(`REDIS_URL=redis://127.0.0.1:6399`): login, cache and rate-limited requests kept working
from memory while the breaker opened.

## 8. Load testing

Two read-only, GET-only tools live in `loadtest/` (authorized targets only; no login, no data
mutation):

- `loadtest/load-test.mjs` - zero-dependency Node script. Profiles `smoke`, `baseline`,
  `stress`; options `--target`, `--concurrency` (1-50), `--ramp-seconds`, `--steady-seconds`,
  `--max-rps` (1-200), `--paths`, `--no-cache`, `--confirm-authorized`; optional
  `RANK_ROOM_SESSION_TOKEN` for authenticated GET probes. Writes JSON reports to
  `loadtest/reports/` (git-ignored).
- `loadtest/k6-load-test.js` - equivalent k6 scenario (`PROFILE=smoke|load|stress`,
  `BASE_URL`, `SESSION_TOKEN`, `INCLUDE_ME=true`) with thresholds (failed <1%,
  p95 <800 ms, p99 <2 s). Use `--summary-export=loadtest/reports/k6-summary.json`.
- npm helper: `cd backend && npm run loadtest:smoke` (runs against production with default
  smoke profile - prefer a short low-rate run on the Free plan).

Default path mix: `/`, `/style.css?v=4`, `/js/core.js?v=4`, `/js/auth.js?v=4`,
`/js/landing.js?v=4`, `/favicon.svg`, `/api/health`. `/api/health` and static assets are not
rate limited; other `/api/*` paths count against 120 req/min per IP on production, so keep
production runs low-rate or point the tool at a local server with raised limits.

### Measured results

Local runs used a local QA server (`PORT=3011` single process, `PORT=3012` cluster with
`CLUSTER_WORKERS=2`, QA database, rate limits raised) on the same machine (Node 26, Windows).
Live run used the Railway URL over the internet from the same client.

| Run | Target | Load | Requests | Throughput | Failures | Latency p50 / p95 / p99 / max |
| --- | --- | --- | --- | --- | --- | --- |
| Local single process, static mix | `127.0.0.1:3011` | 10 VUs, 5s ramp, 20s steady, 40 RPS cap | 954 | 37.4 RPS | 0 (0.00%) | 3.5 / 8.7 / 135.0 / 415.0 ms |
| Local cluster (2 workers), static mix | `127.0.0.1:3012` | 10 VUs, 5s ramp, 20s steady, 40 RPS cap | 995 | 39.4 RPS | 0 (0.00%) | 2.9 / 6.5 / 12.7 / 128.1 ms |
| Local cluster (2 workers), authenticated API mix (`/api/health`, `/api/admin/overview`, `/api/auth/me`) | `127.0.0.1:3012` | 10 VUs, 3s ramp, 12s steady, 30 RPS cap | 441 | 28.8 RPS | 0 (0.00%) | 4.2 / 11.2 / 126.5 / 500.3 ms |
| Live Railway Free smoke, static mix + `/api/health` | `https://rank-room-production.up.railway.app` | 5 VUs, 3s ramp, 15s steady, 8 RPS cap | 119 | 5.4 RPS | 0 (0.00%) | 409 / 1317 / 5149 / 8717 ms |

Notes on the live row: all 119 responses were `200`, 1.75 MiB received in 22.0 s; the run
happened right after a fresh deploy (first requests include cold worker/connection setup),
and the client is far from Railway's `iad` region, so absolute latency is dominated by
network round trips rather than server processing. The local runs show the app itself
answering static/health traffic in single-digit milliseconds at ~40 RPS on one shared dev
machine, with the 2-worker cluster reducing tail latency (p99 12.7 ms vs 135 ms).
The local API-mix run (10 VUs, 30 RPS cap) returned 200 for every request
(`/api/admin/overview` p95 13.9 ms using the memory cache; Redis was not available locally).

## Operations endpoint

`GET /api/ops/infrastructure` (Super Admin; requires `x-session-token`) is the single pane
for all of the above:

- `process`: `pid`, `uptimeSeconds`, `nodeVersion` (call repeatedly to see worker distribution)
- `cache`: `backend` (`redis` or `memory`), `redisConfigured`, hits/misses/sets/invalidations,
  `redisErrors`, `memoryEntries`
- `dbPool`: live pool counters and configured limits
- `rateLimits`: `redisConfigured` and per-limiter `backend`, `windowMs`, Redis stats and breaker state
- `loginLock`: backend, Redis stats, breaker, `memoryEntries`, lock policy
- `queue`: job counts by status
- `circuitBreakers`: `passwordResetDelivery` state
- `config`: `apiTimeoutMs`, `clusterWorkers`, `autoRollbackEnabled`, `redisConfigured`, `jobWorkerEnabled`

## Honest limits of the free deployment

- Railway Free allows **one replica** of `rank-room`, so load balancing is limited to workers
  inside that container; platform auto-scaling and multi-node failover require a paid plan
  or self-hosting with `deploy/nginx.conf` / `deploy/pm2.config.cjs`.
- The project now uses **3 of the 3 free services** (MySQL, Redis, rank-room) and 2 of the
  allowed volumes (MySQL, Redis). Adding another service requires removing one or upgrading.
- If Redis itself is down or sleeping, rate limits and the per-username + client-IP login
  lock fall back to per-worker memory (so limits are enforced per worker), and the cache
  falls back to memory; service continues without errors. The first request after Redis
  wakes may take a moment.
- The job worker and automatic backup scheduler stay off on Free; see `docs/FREE-HOSTING.md`
  and the backup notes in the project report.
- The MySQL pool (10 connections, queue limit 100) sheds excess load with `503 Server is busy`
  and `Retry-After: 1`. The `Idempotency-Key` middleware fails open (logs and continues) if the
  pool rejects a connection, and stray rejected promises are logged instead of terminating the
  worker. A crash probe (`qa/crash-probe.cjs`) verifies 400-request bursts no longer kill the
  process.

## Runbook

```powershell
# Unit tests + syntax check
cd backend; npm run check; npm test

# Local load tests (start local server first; see README)
node loadtest/load-test.mjs --profile baseline --target http://127.0.0.1:3011 --confirm-authorized
node loadtest/load-test.mjs --profile baseline --target http://127.0.0.1:3012 --confirm-authorized

# Live low-rate smoke (defaults to the production URL; keep it short on Free)
node loadtest/load-test.mjs --profile smoke --concurrency 5 --max-rps 8 --ramp-seconds 3 --steady-seconds 15 --confirm-authorized

# Deploy (from repository root)
railway up --detach --service rank-room
```

After deploying, verify:

1. `GET /api/health` -> `{"status":"ok"}` and the landing page loads.
2. Login as `admin_super`, then `GET /api/ready` -> `{"status":"ready","db":"ok"}`.
3. `GET /api/admin/overview` twice: `X-Cache: MISS` then `X-Cache: HIT`.
4. `GET /api/ops/infrastructure`: `config.clusterWorkers: 2`, `config.redisConfigured: true`,
   `cache.backend: "redis"`, `cache.redisErrors: 0`, rate limiters and `loginLock` showing
   `redisHits > 0` / `breaker.state: "CLOSED"`; repeat the call to see both worker PIDs.
