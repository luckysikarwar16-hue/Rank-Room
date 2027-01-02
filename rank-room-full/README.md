# Rank Room (EduPulse)

Multi-institute coaching portal: roles for Super Admin, Institute Owner, Teacher, Parent and Student. It covers batches and rosters, attendance, tests and marks, an automatic Rank Room leaderboard, notices, UPI fee collection with owner verification, enquiries, and account recovery. The frontend is plain HTML/CSS/JS and is served by the same Express server as the API.

**Project report & feature guide (with screenshots):** [docs/PROJECT-REPORT.md](docs/PROJECT-REPORT.md) · [PDF version](docs/RankRoom-Project-Report.pdf) — written for both customers and teammates.
**Operations guides:** [Scaling & resilience](docs/SCALING.md) (rate limiting, load balancing, auto scaling, Redis cache, connection pooling, message queue, circuit breaker, load testing) · [Free hosting on Railway](docs/FREE-HOSTING.md).

## 1. Requirements

- Node.js **18.18 or newer** (developed and checked on Node 26; `npm run check` and `npm test` also run in CI on Node 20)
- MySQL **8.0.19 or newer** (functional unique index on `tests` requires 8.0.13+; the upsert alias `AS new ON DUPLICATE KEY UPDATE` requires 8.0.19+)
- A modern browser (Chrome, Edge, Firefox, Safari)

## 2. Setup

### Step 1 - Database

Fresh install (creates the database, tables, indexes and constraints):

```bash
mysql -u root -p < database/01_schema.sql
mysql -u root -p < database/02_seed.sql
```

```powershell
Get-Content database\01_schema.sql | mysql -u root -p
Get-Content database\02_seed.sql | mysql -u root -p
```

Or run `database/01_schema.sql` and then `database/02_seed.sql` in MySQL Workbench.

Upgrading an existing (pre-audit) database: back it up first, then run `database/03_migrate_existing.sql` **once**. That script is a one-shot migration: it adds the missing columns/tables, backfills fee payment data and drops `users.phone_e164`, but it does not retroactively replace old foreign keys with composite ones or deduplicate fee rows (the comments in the file explain the manual follow-ups). New installs should use `01_schema.sql`.

If the backend reports `[queue] worker error: Table 'rank_room.background_jobs' doesn't exist`, run `database/04_background_jobs.sql` against the `rank_room` database (the file's `USE` statement selects it). If `DB_NAME` is configured to a different database, change that `USE` statement to match. This focused, repeatable repair creates only the missing queue table; do not rerun the one-shot `03_migrate_existing.sql` just to fix the queue.

### Step 2 - Backend

```bash
cd backend
cp .env.example .env
# edit .env with your DB credentials and production settings
npm ci
npm start
```

```powershell
cd backend
Copy-Item .env.example .env
# edit .env with your DB credentials and production settings
npm ci
npm start
```

The server listens on `http://localhost:3000` by default. Because it also serves `frontend/` statically, open **http://localhost:3000/** for the landing page and dashboards.

- `GET /api/health` - liveness probe, returns `{"status":"ok"}` without touching the database.
- `GET /api/ready` - authenticated readiness probe that checks MySQL (cached for 5 seconds).

### Step 3 - Demo accounts (local evaluation only)

The seed creates these accounts for **local evaluation only**. All use the password **`RankRoom@2026`**; each row has its own scrypt salt. **Do not load `02_seed.sql` into production**, and rotate or delete these accounts before any real deployment. The seed sets `must_change_password = FALSE` so local demos are quick; accounts created in the app (new owners and members, or after a password reset) are forced to choose a new password at first sign-in.

> The public live demo at `rank-room-production.up.railway.app` does **not** use the seed password: its demo account passwords were rotated after the security review and are kept out of this repository. The usernames below still describe the demo roles.

| Role | Username | Institute |
| --- | --- | --- |
| Super Admin | `admin_super` | Platform |
| Owner | `owner_demo` | 101 - Rank Room Demo Institute |
| Owner | `owner_apex` | 102 - Apex Science Academy |
| Teacher | `ravi_sir` | 101 |
| Student | `stu101` | 101 |
| Student | `stu102` | 101 |
| Parent | `parent_demo` | 101 (linked to `stu101`) |

### Optional: static frontend dev server

**Recommended:** always open **http://localhost:3000/** while `npm start` is running in `backend/`. The Express server serves both the frontend and `/api` on the same origin.

Otherwise, the frontend sends API calls to the same origin that served the page, and a plain static server answers `POST /api/auth/login` with **405 Method Not Allowed**. To make development with a static server work:

1. Add that page origin (e.g. `http://localhost:5500,http://127.0.0.1:5500`) to `CORS_ORIGINS` in `backend/.env`. The backend must be running on port 3000.
2. VS Code Live Server pages on `localhost`/`127.0.0.1` ports **5500** or **5501** are detected automatically and send API calls to `http://localhost:3000/api`. For any other static server or port, load this line **before** `js/core.js` in the page you are previewing:
   `<script>window.RANK_ROOM_API_BASE = "http://localhost:3000/api";</script>`
   (That inline script is only for the static-server scenario; it is not needed when the app is served by Express, where the CSP blocks inline scripts.)

## 3. Passwords and account recovery

- Policy: **10-128 characters**, not all whitespace, not a common password, and must not contain the username. Enforced on the server (`validatePasswordStrength`) and in the forms.
- Forced change: new owners and members, and any user whose password was reset by an owner or Super Admin, receive a temporary password with `must_change_password = TRUE`. Until they change it, every API route except `/auth/me`, `/auth/change-password`, `/auth/logout` and `/auth/logout-all` responds `403 PASSWORD_CHANGE_REQUIRED`, and the dashboard shows a non-dismissible "Set a new password" dialog. Changing a password rotates the session token and revokes all other sessions.
- Self-service reset: **Forgot password?** on the landing page calls `POST /api/auth/forgot-password`. The response is always neutral and the handler waits at least `FORGOT_PASSWORD_RESPONSE_FLOOR_MS` (default 1000 ms) so existing and unknown usernames cannot be told apart by response timing. A single-use token valid for 30 minutes is stored hashed in `password_resets`; requesting a new token invalidates earlier unused ones. To deliver it, set `PASSWORD_RESET_DELIVERY_URL` (and optionally `PASSWORD_RESET_DELIVERY_SECRET`) to a mail/SMS relay webhook. `devToken` is returned **only** when `NODE_ENV` is not `production` **and** `EXPOSE_RESET_TOKEN=true` (explicit local-testing opt-in; production never returns it). `POST /api/auth/reset-password` consumes the token, sets the new password, invalidates every other unused reset token for that user and revokes all sessions. Changing or admin-resetting a password also marks outstanding reset tokens as used.
- Owner / Super Admin reset: Owners can reset a teacher, parent or student in their institute; Super Admins can reset any non-Super-Admin from the Institutes tab. An Owner cannot reset a Super Admin, another Owner, or any account that also belongs to another workspace/institute (that would cross tenant boundaries). The API returns a generated temporary password **once**; existing sessions of that user are revoked and any unused self-service reset tokens are invalidated.

## 4. Security model (what the code enforces)

- **Same-origin delivery + strict CSP**: Express serves the SPA and API together. Helmet sets `Content-Security-Policy` with `script-src 'self'` and `script-src-attr 'none'`, so there are no inline `<script>` blocks and no inline event handlers anywhere in the frontend; all behaviour is attached with `addEventListener`/event delegation. Font Awesome is pinned with SRI; the UPI QR renderer is vendored (`frontend/js/vendor/qrcode.js`, MIT).
- **Sessions**: random 256-bit tokens stored only as SHA-256 hashes in `sessions`, sent in the `x-session-token` header (never in a URL). Sessions expire after 12 hours, are capped at 10 per user, and are revoked on logout, password change/reset, membership revoke and user block. Switching workspace rotates the token. Logout is broadcast to other tabs (`BroadcastChannel` + `storage` event).
- **Authorization**: role checks plus tenant scoping on every route. Teachers can only write to batches assigned to them, and their workspace payload lists only students enrolled in those batches; batch roster add/remove is Owner/Super Admin only so a teacher cannot pull arbitrary students into a batch. Students and parents only see their own (or linked children's) results and fees; fees and rosters resolve through institute-scoped SQL. Cross-tenant IDs return 403/404. Parent fee submission never marks a fee paid - see below.
- **Input handling**: `cleanText` strips control characters and bounds lengths; it is **not** output encoding. All dynamic HTML in the frontend goes through `escapeHtml()` at the interpolation point; numbers are escaped too. Numeric fields accept only finite numbers or canonical decimal strings (no arrays, hex or scientific notation). Money is validated to 2 decimals and bounded. Errors never expose stack traces in production. Request bodies are capped at 512 KB (413 above that, including compressed bodies); `Idempotency-Key` bookkeeping fails open if the DB pool rejects a connection, and excess load is shed with `503 Server is busy` + `Retry-After` instead of crashing the process.
- **Rate limits and backoff**: per-IP limiters on `/api` (global), login (failed attempts only), password reset and enquiries; login also has a per-username + client-IP failure counter with a 15-minute temporary lock after 8 failures. Keying the lock by IP as well as username means an attacker can only lock their own network out for that username, not lock a known account out for everyone. Proxy trust is controlled by `TRUST_PROXY` (set it to the real hop count behind Nginx/Caddy so IP limits see client IPs). When `REDIS_URL` is set, rate-limit counters and the login lock live in Redis and are shared by every cluster worker/replica (atomic Lua increment); each Redis call is guarded by a circuit breaker and falls back to per-process memory if Redis is unreachable. Without `REDIS_URL`, an in-process store is used.
- **Cross-site protection**: strict CORS allow-list for cross-origin calls, and state-changing requests carrying an `Origin`/`Referer` are rejected unless same-host or explicitly allow-listed (`B8`). Tokens are not sent as cookies, so cookie CSRF does not apply.
- **Headers**: Helmet defaults plus explicit CSP, `frame-ancestors 'none'`, `object-src 'none'`, `X-Content-Type-Options`, `Referrer-Policy`, HSTS in production. `Cache-Control: no-store` on all `/api` responses; HTML is served `no-cache`, static assets with `max-age=3600` and a versioned `?v=` cache-busting query.
- **Audit logs**: security-relevant actions (institute creation, member create/revoke/reactivate/password reset, parent link/unlink, batch teacher assignment, roster changes, settings, fee lifecycle, test/result/notice changes, enquiry status) are written to `audit_logs` without blocking the main action if the log insert fails.

## 5. Fees (UPI flow)

Fee statuses: `PENDING`, `PENDING_VERIFICATION`, `PAID`, `REJECTED`, `PARTIAL`, `WAIVED`, `VOID`.

1. Owner creates a demand for a student (title, optional period and due date, amount) with an optional due date. Each fee gets a unique payment reference (`RR...`).
2. If the institute has a UPI VPA (`Settings` tab or Super Admin), each payable fee carries a `upi://pay?...` intent. Parents see a QR code and "Open UPI App" link; the API never builds a link when the VPA is missing, and the UI only renders/opens links that start with `upi://` (rejecting `javascript:`, `data:` or relative URLs) and disables payment until the VPA is configured.
3. Parent submits the UTR / UPI reference (4-64 chars: letters, digits, `/`, `_`, `-`) and optionally a PNG/JPG/WEBP screenshot (<= 140 KB raw, <= 200k chars as data URL). The fee moves to `PENDING_VERIFICATION`; it is not marked paid.
4. Owner clicks **Verify** (fee becomes `PAID` or `PARTIAL`, using the claimed amount - or the outstanding amount for older rows without a claim) or **Reject** with an optional note (fee becomes `REJECTED`; UTR, claim and screenshot are cleared so the parent can retry). UPI references are unique across fees and cannot be replayed on the same fee or after a rejection: the duplicate check includes the current fee and the audit history of submitted/recorded references.
5. Owner can also record an offline/cash payment (full or partial), waive an unpaid fee, void an unpaid fee, or edit unpaid fees. All transitions are validated and row-locked on the server.

There is no live payment-gateway/PSP webhook integration in this codebase; verification is performed by the institute owner. If a gateway is added later, it should call the same verified-transition logic server-side.

## 6. Scaling and resilience

Production features beyond the request handlers, all configurable through `backend/.env.example`
and detailed with measured results in [docs/SCALING.md](docs/SCALING.md):

| Feature | Where | Notes |
| --- | --- | --- |
| **Rate limiting** | `server.js`, `utils/rateLimitStore.js` | Per-IP limiters for all `/api` traffic, failed logins, forgot/reset password and enquiries; per-username + client-IP login lock (`utils/loginLock.js`). Shared Redis store when `REDIS_URL` is set, with circuit-breaker memory fallback. |
| **Load balancer** | `utils/loadBalancer.js`, `cluster.js`, `Dockerfile`, `deploy/nginx.conf`, `deploy/pm2.config.cjs` | Node cluster entrypoint (`CLUSTER_WORKERS=2` or `auto`) round-robins connections across workers, restarts crashed workers with a crash-loop throttle and forwards graceful shutdown. Nginx/PM2 configs cover multi-host/VM setups. Live: 2 workers in one container. |
| **Auto scaling** | `utils/loadBalancer.js`, `/api/health`, `/api/ready` | `CLUSTER_WORKERS=auto` sizes workers to CPU (cap 8); workers are stateless (sessions/jobs in MySQL, limits/cache in Redis), so replicas need no sticky sessions. Railway Free runs a single replica - platform autoscaling needs a paid plan or self-hosting. |
| **Redis cache** | `utils/cache.js`, `middleware/cache.js` | Zero-dependency RESP client to Redis (Railway `Redis` service) with in-memory LRU fallback; caches admin overview (15s) and ranks listing (20s), invalidates on mutations. |
| **Connection pooling** | `db.js` | mysql2 pool, defaults 10 connections / 100 queued / 10s connect; tune with `DB_CONNECTION_LIMIT`, `DB_QUEUE_LIMIT`, `DB_CONNECT_TIMEOUT_MS`, `DB_WAIT_FOR_CONNECTIONS`, `DB_KEEP_ALIVE` (plus opt-in `DB_MAX_IDLE` / `DB_IDLE_TIMEOUT_MS`). Live pool stats are in the ops endpoint. |
| **Message queue** | `utils/jobQueue.js`, `database/04_background_jobs.sql` | Durable MySQL `background_jobs` queue with `FOR UPDATE SKIP LOCKED` claims, exponential retry backoff and a polling worker. Disabled on the Free deployment (`JOB_WORKER_ENABLED=false`) so the service can sleep; jobs wait in MySQL until a worker is enabled. |
| **Circuit breaker** | `utils/circuitBreaker.js`, `utils/delivery.js` | `CLOSED -> OPEN -> HALF_OPEN -> CLOSED` guard around Redis (rate limits, login lock) and the password-reset delivery webhook; state is exposed in ops. |
| **Load testing** | `loadtest/load-test.mjs`, `loadtest/k6-load-test.js` | Read-only GET load tests (Node, zero dependencies, and k6) with smoke/baseline/stress profiles, RPS caps and JSON reports. `npm run loadtest:smoke` in `backend/`. Measured local cluster: ~39 RPS at 0 failures, p95 6.5 ms. |

Super Admin visibility: `GET /api/ops/infrastructure` returns process/worker PID, cache backend
and stats, DB pool counters, per-limiter Redis stats and breaker states, login-lock health,
queue counts, backup list and feature flags. Railway Free deployment specifics (Redis service,
`CLUSTER_WORKERS=2`, free-plan limits) are in [docs/FREE-HOSTING.md](docs/FREE-HOSTING.md).

## 7. Tests, checks and project layout

```bash
cd backend
npm run check   # node --check on every backend source file
npm test        # node:test unit tests for security, ranking and UPI helpers (no DB needed)
```

```powershell
cd backend
npm run check
npm test
```

CI (`.github/workflows/ci.yml`) runs both on Node 20 for pushes and pull requests.

```
backend/
  scripts/check-syntax.cjs  walks src/**.js and runs `node --check` (npm run check)
  src/
    server.js              Express app: security headers, CORS, Origin check, limiters, static SPA, errors, graceful shutdown
    cluster.js             cluster entrypoint for the Dockerfile / `npm run start:cluster`
    db.js                  mysql2 pool (UTC, dateStrings, env-tunable limits, pool stats, graceful close)
    middleware/auth.js     session lookup (hashed token), tenant/role checks, forced-password guard
    middleware/cache.js    response cache key builder, withCache, mutation invalidation
    routes/auth.routes.js  login (Redis-backed lock + limiter), me, switch-workspace, logout(-all), change/forgot/reset password
    routes/core.routes.js  institutes, members, links, batches, rosters, attendance, settings, fees, tests, ranks, notices, enquiries
    routes/ops.routes.js   Super Admin infrastructure, queue, backup and rollback endpoints
    utils/                 security, ranking, UPI, cache (Redis RESP), redis, rateLimitStore, loginLock, loadBalancer,
                           circuitBreaker, delivery, jobQueue, timeout, idempotency, rollback, backup
  test/utils.test.js       unit tests for pure helpers
  test/production.test.js  breaker, cache, limiter store, login lock, pool, cluster, queue and idempotency tests
  test/attendance.test.js  attendance normalisation and summary tests
database/
  01_schema.sql            fresh-install schema (indexes, composite FKs, functional unique key on tests, audit_logs, password_resets)
  02_seed.sql              demo data (unique salts per demo user, consistent enrollments/percentiles)
  03_migrate_existing.sql  one-shot migration for pre-audit databases
  04_background_jobs.sql   queue table repair
  06_attendance.sql        attendance tables migration
deploy/
  nginx.conf               reverse proxy / upstream load-balancing example
  pm2.config.cjs           PM2 cluster config for VM deployments
docs/
  PROJECT-REPORT.md        full project report (+ PDF and screenshots/)
  SCALING.md               rate limiting, load balancing, auto scaling, Redis, pooling, queue, breaker, load test results
  FREE-HOSTING.md          Railway Free deployment guide and live environment
loadtest/
  load-test.mjs            zero-dependency read-only GET load test (profiles, RPS cap, JSON reports)
  k6-load-test.js          k6 scenario with thresholds
frontend/
  index.html               landing + login + forgot/reset password
  dashboards/*.html        thin shells for the five role dashboards
  js/core.js               session storage, API client, shell/tabs, password modal, cross-tab logout, QR/UPI dialog
  js/auth.js               login, workspace switch, logout
  js/landing.js            landing page i18n and reset forms
  js/roles/*.js            role dashboards (all event delegation, no inline handlers)
  js/vendor/qrcode.js      qrcode-generator (MIT)
  style.css
```

## 8. Deployment checklist (ops)

These items cannot be completed by code alone and must be handled for a real deployment:

- **Remove and rotate secrets**: delete `backend/.env` from any archive or repository (only `.env.example` is tracked); rotate the MySQL root password used during development; create a least-privilege database user (SELECT/INSERT/UPDATE/DELETE on `rank_room.*` only) for the app.
- **HTTPS reverse proxy** (Nginx/Caddy) in front of Express, with `TRUST_PROXY` set to the number of proxy hops. Update the placeholder `og:url`/`og:image`/`twitter:image` meta tags in `frontend/index.html` to your real domain and add `og-preview.png`.
- **Password reset delivery**: point `PASSWORD_RESET_DELIVERY_URL` to a real mail/SMS relay and set `PASSWORD_RESET_DELIVERY_SECRET`; keep `NODE_ENV=production` and `EXPOSE_RESET_TOKEN=false` (the API never returns `devToken` in production, and outside production it requires `EXPOSE_RESET_TOKEN=true`). Tune the forgot-password timing floor with `FORGOT_PASSWORD_RESPONSE_FLOOR_MS` (default 1000 ms).
- **Shared Redis for multiple processes**: set `REDIS_URL` (the live Railway setup uses a `Redis` service and `REDIS_URL=${{Redis.REDIS_URL}}`) so rate-limit counters, the per-username + client-IP login lock and the response cache are shared across cluster workers/replicas. Without it each process falls back to its own memory store. Verify with `/api/ops/infrastructure` (`cache.backend: "redis"`, limiter `redisHits > 0`, `redisErrors: 0`).
- **Workers and replicas**: `CLUSTER_WORKERS=2` (or `auto`) enables the in-container load balancer. Use `deploy/nginx.conf` / `deploy/pm2.config.cjs` for multi-host setups and size `DB_CONNECTION_LIMIT x workers x replicas` to stay under MySQL `max_connections`.
- **Database migration & backups**: run `database/03_migrate_existing.sql` once against a backup of an existing database, then test login, marks and fees. Schedule backups. On Railway Free the job worker and backup scheduler are off (`JOB_WORKER_ENABLED=false`, `BACKUP_SCHEDULER_ENABLED=false`) so the service can sleep; see `docs/FREE-HOSTING.md`.
- **Demo data**: remove the demo users/institutes from production or rotate their passwords; do not load `02_seed.sql` into production. The live demo's rotated credentials are not published in this repository.
- **Offline/LAN icons**: Font Awesome and Google Fonts are loaded from CDNs with SRI; self-host them if the deployment must work fully offline.
- **Enquiries**: owner inbox supports NEW/HANDLED with a 180-day purge of handled enquiries; configure a CAPTCHA (e.g. Turnstile) on any public contact form pointed at `POST /api/enquiries`.

## 9. License

MIT - see `LICENSE`. Third-party notices for Font Awesome and qrcode-generator are included there.
