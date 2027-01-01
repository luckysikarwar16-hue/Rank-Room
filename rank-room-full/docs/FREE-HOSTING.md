# Free hosting guide (Railway Free + managed MySQL)

Rank Room ships as one container: Express serves the API under `/api` **and** the static
frontend from the same origin, so a single web service plus a MySQL database is all that is
needed. The primary zero-cost target is **Railway Free** (no credit card required).

## Current deployment

| Item | Value |
| --- | --- |
| Public URL | https://rank-room-production.up.railway.app |
| Railway project | `rank-room` |
| App service | `rank-room` (built from `Dockerfile` via `railway.json`) |
| Database service | `MySQL` (official MySQL 9 template, single node, private networking only) |
| App port | `8080` (set `PORT=8080`; the service domain targets port 8080) |
| Database | `railway`, user `root`, random password in the `MySQL` service variables |

The database was loaded with schema `database/01_schema.sql` (works as-is on MySQL 9,
including the functional unique index on `tests`) plus a data-only export of the local
`rank_room` database (sessions/jobs/idempotency/backup rows excluded). For MariaDB hosts use
`database/05_mariadb_cloud_schema.sql` instead. The one-off import used a temporary Railway
TCP proxy on the MySQL service, which was deleted after loading.

## What runs where

| Piece | Railway resource | Notes |
| --- | --- | --- |
| Web app + API + frontend | Service `rank-room` | `railway.json` sets the Docker builder and `/api/health` healthcheck |
| Database | Service `MySQL` | 0.5 GB volume; reachable only on the project's private network |
| Public URL | `https://<service>.up.railway.app` | Automatic TLS; custom domains on container services need the paid Hobby plan |

## Free plan limits to know

- **$5 of usage credit per month**, shared by CPU, RAM, egress and volume storage. New accounts
  start on a 30-day Trial with a one-time $5 grant; switch the workspace to the **Free plan**
  (Plans page in the Railway dashboard) before the trial ends or services stop.
- **Sleeping:** services and databases sleep after 5–10 minutes without outbound traffic and
  wake on the next request. The first request after a pause can take a while (the database
  restarts on its next connection); reload once if the first login times out.
- Per service: 0.5 GB RAM, 1 vCPU; one 0.5 GB volume per project; up to 3 services in one project.
- Accounts signed up without GitHub verification may be on the Limited Trial, which restricts
  outbound network access. Rank Room only uses Railway's private network, so it is unaffected.

### Settings that keep the free plan truly free

- The background job worker polls MySQL every second. On Railway set
  `JOB_WORKER_ENABLED=false`; otherwise the app and database never go idle and burn the
  monthly credit. Queued password-reset deliveries and `POST /api/ops/backup` with
  `mode: "async"` are then not processed (synchronous backups still work).
- `DB_MAX_IDLE=2` and `DB_IDLE_TIMEOUT_MS=30000` make `backend/src/db.js` close idle pool
  connections so both services can reach the idle state. This is opt-in because mysql2's
  idle-reaper timer would otherwise keep local test and helper processes alive after the
  pool is no longer needed.
- `BACKUP_SCHEDULER_ENABLED=false`: the container filesystem is ephemeral, so scheduled file
  backups would be lost on the next deploy.
- `AUTO_ROLLBACK` stays unset. `EXPOSE_RESET_TOKEN=false`.

## Environment variables for the app service

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `PORT` | `8080` (must match the service domain's target port) |
| `TRUST_PROXY` | `1` |
| `DB_HOST` / `DB_PORT` | `MySQL` service's `MYSQLHOST` / `MYSQLPORT` (e.g. `mysql.railway.internal` / `3306`) |
| `DB_USER` / `DB_PASSWORD` / `DB_NAME` | `MySQL` service's `MYSQLUSER` / `MYSQLPASSWORD` / `MYSQLDATABASE` |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | `true` (MySQL 9 `caching_sha2_password` over the private network without TLS) |
| `DB_MAX_IDLE` / `DB_IDLE_TIMEOUT_MS` | `2` / `30000` |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` | `60000` / `120` |
| `AUTH_RATE_LIMIT_MAX` / `RESET_RATE_LIMIT_MAX` / `ENQUIRY_RATE_LIMIT_MAX` | `10` / `5` / `5` |
| `EXPOSE_RESET_TOKEN` | `false` |
| `JOB_WORKER_ENABLED` | `false` (see above) |
| `BACKUP_SCHEDULER_ENABLED` | `false` |

`CORS_ORIGINS` can stay empty: the frontend is served from the same origin as the API.
`DB_SSL` is not needed for Railway's private network; enable it only for managed providers
that require TLS.

## Deploying from scratch with the Railway CLI

Run all commands from the repository root (the directory linked to the Railway project).
`railway login` signs in or creates the account through the browser (no card required).

```powershell
railway init --name rank-room
railway add --database mysql --service mysql   # Railway names the service "MySQL"
railway add --service rank-room

# Credentials from the MySQL service
$mv = (railway variables --service MySQL --json | ConvertFrom-Json)
railway variable set --service rank-room --skip-deploys `
  NODE_ENV=production PORT=8080 TRUST_PROXY=1 `
  "DB_HOST=$($mv.MYSQLHOST)" "DB_PORT=$($mv.MYSQLPORT)" "DB_USER=$($mv.MYSQLUSER)" "DB_NAME=$($mv.MYSQLDATABASE)" `
  DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true DB_MAX_IDLE=2 DB_IDLE_TIMEOUT_MS=30000 `
  RATE_LIMIT_WINDOW_MS=60000 RATE_LIMIT_MAX=120 AUTH_RATE_LIMIT_MAX=10 `
  RESET_RATE_LIMIT_MAX=5 ENQUIRY_RATE_LIMIT_MAX=5 `
  EXPOSE_RESET_TOKEN=false JOB_WORKER_ENABLED=false BACKUP_SCHEDULER_ENABLED=false
$mv.MYSQLPASSWORD | railway variable set DB_PASSWORD --stdin --service rank-room --skip-deploys

railway up --detach --service rank-room
railway domain --service rank-room --port 8080
```

Notes:
- If `railway variables --service MySQL --json` prints a deprecation warning line before the
  JSON, slice the text from the first `{` to the last `}` before `ConvertFrom-Json`.
- Railway CLI prints a warning that `railway.json` (Config as Code) is deprecated in favour
  of `.railway/railway.ts`. The existing file keeps working (announced until 2027-01-01) and
  sets the Docker builder plus the `/api/health` healthcheck.

### Loading the schema and data

The database is private by default. For the one-off import, expose it through a temporary
TCP proxy, load the schema/data from your machine, then remove the proxy:

```powershell
railway tcp-proxy create --port 3306 --service MySQL --json   # shows domain + proxyPort
# set $env:DB_HOST/$env:DB_PORT (proxy host/port) and DB_USER/DB_PASSWORD/DB_NAME from MySQL
$env:DB_ALLOW_PUBLIC_KEY_RETRIEVAL = "true"
node backend/scripts/cloud-load-db.cjs schema database/01_schema.sql
node backend/scripts/cloud-load-db.cjs data path/to/data-only.sql
node backend/scripts/cloud-load-db.cjs verify
railway tcp-proxy delete <proxy-id> --service MySQL --yes
```

`cloud-load-db.cjs` accepts `MYSQL_URL`/`DATABASE_URL` or `DB_HOST`/`DB_PORT`/`DB_USER`/
`DB_PASSWORD`/`DB_NAME`, strips UTF-8 BOMs and the `CREATE DATABASE`/`USE rank_room` lines
from the schema, and supports `DB_SSL=true` and `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true`.
`delete` needs the `--service` flag because the linked service in the repo directory is the
app, not the database.

## Updating an existing deployment

New releases are deployed with `railway up --detach --service rank-room`. When a release adds
tables (for example attendance, migration `database/06_attendance.sql`), apply the migration to
the existing MySQL service through the temporary TCP proxy before or right after deploying:

```powershell
railway tcp-proxy create --port 3306 --service MySQL --json   # note domain + proxyPort
# set DB_HOST/DB_PORT to the proxy endpoint, DB_USER/DB_PASSWORD/DB_NAME from the MySQL vars,
# and DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true
node backend/scripts/cloud-load-db.cjs schema database/06_attendance.sql
railway tcp-proxy delete <proxy-id> --service MySQL --yes
```

The migration uses `CREATE TABLE IF NOT EXISTS`, so it is safe to re-run. Fresh installs already
get the table from `database/01_schema.sql`.

## Post-deploy checklist

- `GET https://rank-room-production.up.railway.app/api/health` returns `{"status":"ok"}` and
  the landing page loads.
- Log in as `owner_demo` / `RankRoom@2026` (or `admin_super` / `RankRoom@2026`), open the
  dashboard, rank room, fees and enquiries.
- Change every demo password (they are published in `database/02_seed.sql`), or load only
  your real data.
- Password reset delivery stays disabled until `PASSWORD_RESET_DELIVERY_URL` (and optional
  secret) are configured; to process those jobs turn `JOB_WORKER_ENABLED` back on and expect
  the service to stay awake.
