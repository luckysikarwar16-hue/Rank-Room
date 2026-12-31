# Free hosting guide (Railway Free + managed MySQL)

Rank Room ships as one container: Express serves the API under `/api` **and** the static
frontend from the same origin, so a single web service plus a MySQL database is all that is
needed. The primary zero-cost target is **Railway Free** (no credit card required).

## What runs where

| Piece | Railway resource | Notes |
| --- | --- | --- |
| Web app + API + frontend | Service `rank-room` built from `Dockerfile` | `railway.json` sets the Docker builder and `/api/health` healthcheck |
| Database | Service `mysql` from the official `MySQL` template (MySQL 9, single node) | 0.5 GB volume; reachable only on the project's private network |
| Public URL | `https://<service>.up.railway.app` | Automatic TLS; custom domains on container services need the paid Hobby plan |

`database/01_schema.sql` works as-is on Railway's MySQL 9 (functional unique index on
`tests`). For MariaDB hosts use `database/05_mariadb_cloud_schema.sql` instead.

## Free plan limits to know

- **$5 of usage credit per month**, shared by CPU, RAM, egress and volume storage. New accounts
  also get a 30-day Trial with a one-time $5 grant; switch the workspace to the **Free plan**
  before the trial ends (Plans page) or services stop.
- **Sleeping:** services and databases sleep after 5–10 minutes without outbound traffic and
  wake on the next request (the first request after a pause can take a while).
- Per service: 0.5 GB RAM, 1 vCPU; one 0.5 GB volume per project; up to 3 services in one project.

### Settings that keep the free plan truly free

- The background job worker polls MySQL every second. On Railway set
  `JOB_WORKER_ENABLED=false`; otherwise the app and database never go idle and burn the
  monthly credit. Queued password-reset deliveries and `POST /api/ops/backup` with
  `mode: "async"` are then not processed (synchronous backups still work).
- `backend/src/db.js` can close idle pool connections when `DB_MAX_IDLE` (e.g. `2`) and
  `DB_IDLE_TIMEOUT_MS` (e.g. `30000`) are set, so both services can reach the idle state.
  The feature is opt-in: mysql2's idle-reaper timer would otherwise keep local test and
  helper processes alive after the pool is no longer needed.
- `BACKUP_SCHEDULER_ENABLED=false`: the container filesystem is ephemeral, so scheduled file
  backups would be lost on the next deploy.
- `AUTO_ROLLBACK` stays unset. `EXPOSE_RESET_TOKEN=false`.

## Environment variables for the app service

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `PORT` | Port the service domain targets (e.g. `8080`) |
| `TRUST_PROXY` | `1` |
| `DB_HOST` / `DB_PORT` | `${{mysql.MYSQLHOST}}` / `${{mysql.MYSQLPORT}}` (or the literal values) |
| `DB_USER` / `DB_PASSWORD` / `DB_NAME` | `${{mysql.MYSQLUSER}}` / `${{mysql.MYSQLPASSWORD}}` / `${{mysql.MYSQLDATABASE}}` |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | `true` (MySQL 9 `caching_sha2_password` over the private network without TLS) |
| `DB_MAX_IDLE` / `DB_IDLE_TIMEOUT_MS` | `2` / `30000` (close idle pool connections so both services can sleep) |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` | `60000` / `120` |
| `AUTH_RATE_LIMIT_MAX` / `RESET_RATE_LIMIT_MAX` / `ENQUIRY_RATE_LIMIT_MAX` | `10` / `5` / `5` |
| `EXPOSE_RESET_TOKEN` | `false` |
| `JOB_WORKER_ENABLED` | `false` (see above) |
| `BACKUP_SCHEDULER_ENABLED` | `false` |

`CORS_ORIGINS` can stay empty: the frontend is served from the same origin as the API.
`DB_SSL` is not needed for Railway's private network; enable it only for managed providers
that require TLS.

## Deploying with the Railway CLI

```powershell
# from the repository root, with the Railway CLI installed and `railway login` done
railway init --name rank-room
railway add --database mysql --service mysql
railway add --service rank-room
railway service link rank-room
railway variables --service rank-room --skip-deploys `
  RATE_LIMIT_WINDOW_MS=60000 RATE_LIMIT_MAX=120 AUTH_RATE_LIMIT_MAX=10 `
  RESET_RATE_LIMIT_MAX=5 ENQUIRY_RATE_LIMIT_MAX=5 EXPOSE_RESET_TOKEN=false `
  JOB_WORKER_ENABLED=false BACKUP_SCHEDULER_ENABLED=false TRUST_PROXY=1 `
  DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true DB_MAX_IDLE=2 DB_IDLE_TIMEOUT_MS=30000
railway up --detach
railway domain --service rank-room --port 8080
```

Then copy the MySQL service's credentials and URL (`railway variables --service mysql --json`)
into the app service as `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` (use
`MYSQLHOST`, `MYSQLPORT`, `MYSQLUSER`, `MYSQLPASSWORD`, `MYSQLDATABASE`), and set `PORT` to
the port given to `railway domain` (Railway injects its own `PORT`; keep the domain target
port equal to it or set `PORT=8080` explicitly and target 8080).

### Loading the schema and data

The database is private by default. For the one-off import, expose it through a temporary
TCP proxy, load the schema/data from your machine, then remove the proxy:

```powershell
railway tcp-proxy create --port 3306 --service mysql
# MYSQL_PUBLIC_URL now appears in: railway variables --service mysql --json
$env:MYSQL_URL = "mysql://root:<password>@<proxy-host>:<port>/railway"
node backend/scripts/cloud-load-db.cjs schema database/01_schema.sql
node backend/scripts/cloud-load-db.cjs data path/to/data-only.sql
node backend/scripts/cloud-load-db.cjs verify
railway tcp-proxy delete <proxy-id> --yes
```

`cloud-load-db.cjs` accepts `MYSQL_URL`/`DATABASE_URL` or `DB_HOST`/`DB_PORT`/`DB_USER`/
`DB_PASSWORD`/`DB_NAME`, strips the `CREATE DATABASE`/`USE rank_room` lines from the schema
and supports `DB_SSL=true`.

## Post-deploy checklist

- `GET https://<domain>/api/health` returns `{"status":"ok"}` and the landing page loads.
- Log in as `owner_demo` / `RankRoom@2026`, open the dashboard, rank room, fees and enquiries.
- Change every demo password (they are published in `database/02_seed.sql`), or load only
  your real data.
- Password reset delivery stays disabled until `PASSWORD_RESET_DELIVERY_URL` (and optional
  secret) are configured; to process those jobs turn `JOB_WORKER_ENABLED` back on and expect
  the service to stay awake.
