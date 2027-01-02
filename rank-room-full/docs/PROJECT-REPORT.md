# Rank Room (EduPulse) — Project Report

**Product:** Rank Room — multi-institute coaching portal  
**Live website:** [rank-room-production.up.railway.app](https://rank-room-production.up.railway.app)  
**Source code:** [github.com/luckysikarwar16-hue/Rank-Room](https://github.com/luckysikarwar16-hue/Rank-Room)  
**Report date:** 2 January 2027  
**Audience:** Institute owners and customers (sections 1–8) · teammates and maintainers (sections 9–14)

---

## 1. Executive summary

Rank Room is a browser-based portal that helps coaching institutes run their daily operations in one place. Owners manage members, batches, tests, fees and notices. Teachers take attendance, publish marks and share announcements for their own batches. Students check their rank, marks, attendance and fees. Parents follow each of their children in a separate progress card and pay fees by UPI.

The product was built for small and rural coaching centres as well as growing multi-branch institutes. It works on phones, tablets, laptops and desktops with no app to install, and the interface is available in **English and Hindi** on the public landing page.

**Current status**

| Area | Status |
| --- | --- |
| Live deployment | Online on Railway (Docker + MySQL + Redis), health check returns `{"status":"ok"}` |
| Roles | Super Admin, Institute Owner, Teacher, Student, Parent |
| Attendance | Teacher marks **P** (Present), **L** (Late) or **A** (Absent); student and parent views included |
| Fees | UPI QR / UPI app intent, UTR submission, owner verification, offline payments, waive and void |
| Marks & Rank Room | Automatic rank, percentile and topper calculation |
| Responsive design | Phone, tablet, laptop and desktop layouts verified with zero horizontal overflow |
| Scaling & resilience | Shared Redis rate limits and login lock, 2-worker cluster load balancing, Redis response cache, tuned MySQL connection pool, MySQL job queue, circuit breakers and load-test tooling — see [SCALING.md](SCALING.md) |
| Security probe | **22 checks OK, 0 to review** |
| Automated tests | Unit tests **27/27 pass**, syntax checks pass, QA suites **656 passed** (5 known pre-existing failures) |

---

## 2. Who uses Rank Room

| Role | What they can do |
| --- | --- |
| **Super Admin** | Platform overview, create institutes and owner accounts, change institute UPI IDs, reset owner passwords, infrastructure operations |
| **Institute Owner** | Full institute dashboard: members and batches, parent–child links, tests and marks, fee demands and payment verification, notices, enquiries, settings |
| **Teacher** | Only their assigned batches: view roster, **attendance marking**, tests and marks, notices (roster add/remove is Owner-only) |
| **Student** | Own Rank Room entries, marks, **attendance box**, fees and notices |
| **Parent** | A separate progress card for **each linked child** (marks & rank, attendance, fees), UPI fee payment, notices |

Each institute is a private workspace. Data is always scoped to the signed-in user's institute and role, so one institute never sees another institute's members, marks or fees.

---

## 3. Public website and sign-in

The landing page introduces the product, shows the core workflows and role dashboards, and opens the sign-in dialog. It is fully responsive and supports a **हिंदी / EN** language switch.

![Rank Room landing page](screenshots/01-landing-page.png)
*Public landing page — desktop view.*

![Rank Room landing page on a phone](screenshots/mobile-landing.png)
*Public landing page on a 390 px phone screen.*

The sign-in dialog accepts the username and password issued by the institute. On first sign-in, new users and users whose password was reset are required to set a new password before they can continue. "Forgot password?" starts the self-service reset flow (a reset-token delivery relay must be configured for production email/SMS).

![Sign-in dialog](screenshots/02-sign-in.png)
*Sign-in dialog.*

---

## 4. Feature tour by role

### 4.1 Institute Owner dashboard

The owner sidebar has seven sections: **Overview**, **Members & Batches**, **Tests & Marks**, **Fees & UPI**, **Notices**, **Enquiries** and **Settings**.

**Overview** shows live institute totals — members, batches, outstanding fees, pending verification, collected amount, overdue demands and awaiting verification — followed by recent fee demands and the member list.

![Owner overview](screenshots/03-owner-overview.png)
*Owner overview with key totals, recent fee demands and members.*

**Members & Batches** lets the owner:

- create a batch with subject, schedule and an assigned teacher;
- add teachers, students and parents with a temporary password (forced change on first sign-in);
- assign a student to a batch during creation;
- link a parent to one or more students and unlink them later;
- revoke/reactivate members and reset passwords.

![Owner members and batches](screenshots/04-owner-members-batches.png)
*Members & Batches: create batches, add members, link parents to students.*

**Tests & Marks** lets the owner create tests (for one batch or institute-wide), publish or update marks and remarks for any student, and delete tests. Rank and percentile are computed automatically for every result.

![Owner tests and marks](screenshots/05-owner-tests-marks.png)
*Tests & Marks: create a test and publish or update marks.*

**Fees & UPI** lets the owner create fee demands, track outstanding and collected amounts, verify or reject parent-submitted UPI payments, record offline/cash payments (full or partial), waive or void unpaid fees, and edit unpaid demands.

![Owner fees and UPI](screenshots/06-owner-fees-upi.png)
*Fees & UPI: fee demands with amounts, status and payment references.*

**Notices** lets the owner post announcements for everyone or for a specific audience (teachers, students or parents) and delete old notices.

![Owner notices](screenshots/07-owner-notices.png)
*Notices: post targeted announcements.*

**Enquiries** is the office inbox for website admission enquiries. Each enquiry has contact details, a message, consent, status and received date, and can be marked as handled.

![Owner enquiries](screenshots/08-owner-enquiries.png)
*Website enquiries inbox.*

**Settings** (not shown) stores the institute profile and UPI VPA used to generate payment QR codes.

### 4.2 Teacher dashboard

Teachers only see the batches assigned to them. The sidebar has **Batches & Roster**, **Attendance**, **Tests & Marks** and **Notices**.

**Batches & Roster** shows the teacher's batches, student counts and roster (only students in the teacher's own batches are exposed). Teachers can create a batch; adding or removing students on a batch roster is restricted to the institute owner (or Super Admin) so a teacher cannot pull arbitrary institute students into a batch.

![Teacher batches and roster](screenshots/09-teacher-batches-roster.png)
*Teacher's Batches & Roster view.*

**Attendance** is the roll-call screen. The teacher selects a batch and a date, then marks each student with one of three colour-coded buttons:

- **P — Present**
- **L — Late**
- **A — Absent**

Live counts for Present, Late, Absent and Attendance % update as buttons are tapped. **Save Attendance** stores the day's records in one action (re-saving the same date updates the existing marks).

![Teacher attendance marking screen](screenshots/10-teacher-attendance-marking.png)
*Attendance tab — empty day ready for marking.*

![Teacher attendance saved](screenshots/11-teacher-attendance-saved.png)
*Attendance saved — live summary and confirmation banner.*

![Teacher attendance on a tablet](screenshots/mobile-teacher-attendance-tablet.png)
*Teacher attendance screen at tablet width (768 px).*

**Tests & Marks** lets teachers create tests for their assigned batches, publish or update marks, and view the Rank Room leaderboard.

![Teacher tests and marks](screenshots/12-teacher-tests-marks.png)
*Teacher Tests & Marks view.*

### 4.3 Student dashboard

The student sidebar has **Rank Room**, **My Marks**, **Attendance**, **My Fees** and **Notices**.

**Rank Room** lists the student's leaderboard entries: rank, test, date, marks and percentile, with a "Topper" badge for first place.

![Student Rank Room](screenshots/13-student-rank-room.png)
*Student Rank Room entries.*

**My Marks** lists every published test score with date, rank, percentile and teacher remarks.

![Student marks](screenshots/14-student-marks.png)
*Student My Marks view.*

**Attendance** is a dedicated box for the student's own record: totals for Present, Late and Absent, attendance percentage and the full date-wise history.

![Student attendance](screenshots/15-student-attendance.png)
*Student attendance tab — own counts, percentage and history.*

![Student attendance on a phone](screenshots/mobile-student-attendance.png)
*Student attendance on a phone (390 px).*

**My Fees** shows fee demands, amounts due, paid and outstanding, payment references and status. UPI payments are submitted by the linked parent or guardian.

![Student fees](screenshots/16-student-fees.png)
*Student My Fees view.*

### 4.4 Parent dashboard

The parent sidebar has **Child Progress**, **Pay Fees (UPI)** and **Notices**.

**Child Progress** shows one separate card for every linked child. Each card contains:

- the child's name, username and batch;
- summary chips for tests, attendance percentage and fees due;
- **Marks & Rank** — every published test with score, date, rank and percentile;
- **Attendance** — Present / Late / Absent counts, attendance percentage and date-wise history;
- **Fees & UPI** — each fee demand with a **Pay UPI** button that opens the payment panel.

A parent only ever sees their linked children.

![Parent child progress card for first child](screenshots/17-parent-child-progress-aarav.png)
*Child Progress — first child's separate card.*

![Parent child progress card for second child](screenshots/18-parent-child-progress-ananya.png)
*Child Progress — second child gets their own separate card.*

![Parent child progress on a phone](screenshots/mobile-parent-child-progress.png)
*Parent Child Progress on a phone (390 px).*

**Pay Fees (UPI)** opens the payment panel for the selected fee. It shows a scannable UPI QR code, the institute UPI ID, the payment reference and amount, an **Open UPI App** button, and a form to submit the UTR/reference with an optional payment screenshot. The fee moves to **Pending verification** until the institute office verifies it.

![Parent UPI payment panel](screenshots/parent-upi-payment-panel.png)
*Pay Fees (UPI) — QR payment panel with UTR submission.*

**Notices** shows announcements addressed to parents and everyone.

![Parent notices](screenshots/20-parent-notices.png)
*Parent Notices view.*

### 4.5 Super Admin dashboard

The Super Admin manages the platform directory: total institutes, active users and students, creating a new institute with its owner, changing an institute's UPI ID and resetting owner passwords.

![Super Admin overview](screenshots/superadmin-overview.png)
*Super Admin platform overview.*

---

## 5. Attendance — rules and behaviour

Attendance is shared across three roles and follows one consistent rule set:

| Rule | Behaviour |
| --- | --- |
| Marking values | **P = Present**, **L = Late**, **A = Absent** |
| Who can mark | Owner, Super Admin, or the teacher assigned to that batch |
| Granularity | One record per student, per batch, per date; saving again updates that record |
| Teacher view | Batch + date picker, colour-coded P/L/A buttons, live summary, Save Attendance |
| Student view | A separate Attendance box showing only the student's own counts, percentage and history |
| Parent view | Each linked child's attendance appears inside that child's own card (counts, percentage, history) |
| Attendance % | `(Present + Late) / (Present + Late + Absent) × 100` — **Late counts as attended**, Absent is excluded |
| Empty state | If no attendance is recorded yet, the percentage shows as `—` |
| Privacy | Teachers can only view/mark their assigned batches; students and parents only see their own / linked children's records |

The Attendance module was delivered with a database migration (`database/06_attendance.sql`), API endpoints, role-specific UI, unit tests and a dedicated 29-check QA suite. On the live demo, teacher `ravi_sir` has attendance records for batch "Physics & Maths Target", and parent `parent_demo` sees attendance for both linked children inside their separate cards.

---

## 6. Fees and UPI payment flow

Fees are managed by the institute owner and paid by parents using any UPI app.

| Step | Who | What happens |
| --- | --- | --- |
| 1 | Owner | Creates a fee demand for a student: title, optional period and due date, amount. A unique payment reference (`RR...`) is generated. |
| 2 | Parent | Opens **Pay Fees (UPI)**, scans the QR or taps **Open UPI App** (a `upi://pay?...` intent built from the institute's UPI ID and the fee amount), and pays in their UPI app. |
| 3 | Parent | Submits the UTR / UPI reference (4–64 characters) and optionally a payment screenshot (PNG/JPG/WEBP up to 140 KB). The fee status becomes **Pending verification** — submitting does **not** mark it paid. |
| 4 | Owner | Verifies the payment (fee becomes **Paid** or **Partial**) or rejects it with an optional note so the parent can retry. |
| 5 | Owner | Can also record an offline/cash payment (full or partial), waive an unpaid fee, void an unpaid fee, or edit an unpaid demand. |

**Fee statuses:** `PENDING`, `PENDING_VERIFICATION`, `PAID`, `REJECTED`, `PARTIAL`, `WAIVED`, `VOID`.

There is no live payment-gateway/PSP webhook integration. Payment confirmation is a deliberate manual step performed by the institute owner, and all status transitions are validated and row-locked on the server. Each UPI reference is unique across fees.

---

## 7. Marks, Rank Room and percentiles

- Tests are created for a batch or for the whole institute, with a title, date and maximum marks. Test titles are unique per batch/scope and date.
- Owners and the assigned teacher publish or update marks (with optional remarks) for students in scope.
- For each test, Rank Room automatically computes:
  - **Rank** — `1 + number of results with a strictly higher score` (competition ranking; tied scores share a rank);
  - **Percentile** — `((students strictly below + 0.5 × students tied) / total participants) × 100`, rounded to 2 decimals (a single participant gets 100);
  - **Topper** — the highest score in the test.
- Student and parent views re-use the same stored rank, percentile and topper flag, so everyone sees consistent numbers.

---

## 8. Notices, enquiries and responsive design

- **Notices** are posted by owners, teachers (for their batches/audience) or Super Admins, targeted to everyone or a specific role, and appear in the relevant dashboards.
- **Enquiries** submitted to the public API are listed in the owner's Enquiries tab with contact, message, consent and received date; the office can mark them as handled. Handled enquiries can be purged after 180 days.
- **Responsive design:** the interface uses one shared design system with a premium polish layer — gradient primary buttons, glass sticky top bar, elevated cards and panels, refined tables, focus rings and consistent spacing. Breakpoints at 1500, 1280, 1100, 900, 640 and 380 px scale the layout for large desktops, laptops, tablets and phones (including a slide-out sidebar menu and two-column stat cards on small screens).
- **Overflow check:** after the polish, automated captures at 1440, 1280, 1024, 768, 390 and 320 px confirm `scrollWidth == clientWidth` — no horizontal scrolling on owner, teacher, student or parent dashboards.

![Owner overview on a phone](screenshots/mobile-owner-overview.png)
*Owner overview at phone width (390 px) — two-column stat cards and a slide-out menu.*

---

## 9. Technical architecture (for teammates)

### 9.1 Stack

| Layer | Technology |
| --- | --- |
| Frontend | Plain HTML5, CSS3 and vanilla JavaScript (no framework/build step), Font Awesome icons (CDN with SRI), Google Fonts (DM Sans + Plus Jakarta Sans) |
| Backend | Node.js (≥ 18.18), Express 4, Helmet, CORS, express-rate-limit with a Redis-backed store, dotenv |
| Database | MySQL 8.0.19+ via `mysql2` (env-tunable promise pool, UTC, date strings, pool stats, graceful close) |
| Cache & shared state | Redis 8.2 via a zero-dependency RESP client (API response cache, shared rate-limit counters, per-username + client-IP login lock) with circuit-breaker memory fallback; MySQL `background_jobs` queue |
| Auth | Opaque 256-bit session tokens sent in the `x-session-token` header; SHA-256 hashes stored in `sessions`; scrypt password hashes |
| Hosting | Docker container on Railway + managed MySQL + Redis services; 2 Node cluster workers inside the single free-tier replica; Express serves the frontend and `/api` from the same origin |
| CI | GitHub Actions (`.github/workflows/ci.yml`) runs `npm run check` and `npm test` on Node 20 |

### 9.2 Project structure

```
rank-room-full/
  backend/
    src/
      server.js                Express app: security headers, CORS, Origin check, limiters, static SPA, errors, graceful shutdown
      cluster.js               Cluster entrypoint (Dockerfile CMD / npm run start:cluster)
      db.js                    mysql2 pool, env-tunable limits, pool stats
      middleware/auth.js       Session lookup, role/tenant checks, forced-password guard
      middleware/cache.js      Response cache keys, withCache, mutation invalidation
      routes/auth.routes.js    Login (Redis-backed lock), me, workspace switch, logout, password change/forgot/reset
      routes/core.routes.js    Institutes, members, links, batches, rosters, attendance,
                               settings, fees, tests, ranks, announcements, enquiries
      routes/ops.routes.js     Super Admin infrastructure/queue/backup/rollback endpoints
      utils/security.js        Password/text/number validation, sanitisation helpers
      utils/ranking.js         Rank, percentile and topper computation
      utils/attendance.js      Attendance status normalisation and summary helpers
      utils/upi.js             UPI URI builder
      utils/cache.js, redis.js Redis RESP client, cache service with memory fallback, shared Redis connection
      utils/rateLimitStore.js  Redis/in-memory rate-limit stores with circuit breaker
      utils/loginLock.js       Shared per-username + client-IP login failure counter and lock
      utils/loadBalancer.js    Node cluster primary, worker restart and graceful shutdown
      utils/circuitBreaker.js, delivery.js, jobQueue.js, timeout.js, idempotency.js, rollback.js, backup.js
    test/                      node:test unit tests (27 tests, no database needed)
  database/
    01_schema.sql              Fresh-install schema (18 tables, composite FKs, audit logs, attendance)
    02_seed.sql                Demo data
    03_migrate_existing.sql    One-shot migration for legacy databases
    04_background_jobs.sql     Queue table repair
    05_mariadb_cloud_schema.sql  Cloud/MariaDB schema variant
    06_attendance.sql          Attendance module migration
  deploy/
    nginx.conf                 Reverse proxy / upstream load-balancing example
    pm2.config.cjs             PM2 cluster config for VM deployments
  loadtest/
    load-test.mjs              Zero-dependency read-only GET load test
    k6-load-test.js            k6 scenario with thresholds
  frontend/
    index.html                 Landing page, sign-in, forgot/reset password
    dashboards/*.html          Dashboard shells for admin, owner, teacher, student, parent
    js/core.js                 Session storage, API client, shell/tabs, password modal, UPI dialog
    js/auth.js, js/landing.js  Login/logout/workspace and landing page behaviour
    js/roles/*.js              Role dashboards (owner, admin, teacher, student, parent)
    js/vendor/qrcode.js        Vendored UPI QR renderer (MIT)
    style.css                  Shared design system + premium polish layer (linked as style.css?v=4)
  docs/
    FREE-HOSTING.md            Deployment and update guide (Railway Free, MySQL + Redis)
    SCALING.md                 Rate limiting, load balancing, auto scaling, Redis, pooling, queue, breakers, load-test results
    PROJECT-REPORT.md          This report
    screenshots/               Report screenshots
```

### 9.3 Database overview (18 tables)

| Group | Tables |
| --- | --- |
| Identity & access | `institutes`, `users`, `memberships`, `sessions`, `password_resets` |
| Institute structure | `batches`, `batch_students`, `parent_child_links` |
| Academics | `tests`, `test_results`, `attendance` |
| Finance | `fees` |
| Communication | `announcements`, `enquiries` |
| Operations | `audit_logs`, `background_jobs`, `idempotency_keys`, `backups` |

Key design points:

- `memberships` links a user to an institute with a role (`OWNER`, `TEACHER`, `STUDENT`, `PARENT`) and status, so the same person can belong to more than one institute/workspace.
- Composite foreign keys and institute-scoped queries enforce tenant boundaries at the database and API levels.
- `attendance` stores one row per `(institute, batch, student membership, date)` with a status of `PRESENT`, `LATE` or `ABSENT`, and inherits the database collation (no hard-coded collation mismatch).
- `fees` carries the payment reference, UPI reference, claimed amount, optional screenshot, verification metadata and row-locked transitions.
- `test_results` stores marks plus computed rank, percentile and topper flag.
- `audit_logs` records security-relevant actions (member changes, links, batch assignments, roster changes, fee lifecycle, test/result/notice changes, attendance marks, enquiry status, settings).

### 9.4 API surface (summary)

| Area | Endpoints |
| --- | --- |
| Health | `GET /api/health`, `GET /api/ready` |
| Auth | `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/switch-workspace`, `POST /api/auth/logout`, `POST /api/auth/logout-all`, `POST /api/auth/change-password`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password` |
| Workspace | `GET /api/workspace/data` (role-tailored payload), `GET /api/rank-room` |
| Admin | `GET /api/admin/overview`, `POST /api/admin/institutes`, `PATCH /api/users/:userId/status` |
| Members & links | `POST /api/members`, `PATCH /api/members/:membershipId/status`, `POST /api/users/:userId/reset-password`, `POST /api/parents/link-child`, `POST /api/parents/unlink-child` |
| Batches & roster | `POST /api/batches`, `PATCH /api/batches/:batchId/assign-teacher`, `POST /api/batches/:batchId/students`, `DELETE /api/batches/:batchId/students/:studentMembershipId` |
| Attendance | `GET /api/batches/:batchId/attendance?date=YYYY-MM-DD`, `POST /api/batches/:batchId/attendance` |
| Settings | `PATCH /api/institutes/:instituteId/settings` |
| Fees | `POST /api/fees`, `GET /api/fees/:feeId/screenshot`, `POST /api/fees/pay-upi`, `POST /api/fees/:feeId/verify-payment`, `POST /api/fees/:feeId/reject-payment`, `POST /api/fees/:feeId/record-payment`, `POST /api/fees/:feeId/waive`, `POST /api/fees/:feeId/void`, `PATCH /api/fees/:feeId` |
| Tests & marks | `POST /api/tests`, `DELETE /api/tests/:testId`, `POST /api/tests/publish-marks`, `PATCH /api/results/:resultId`, `DELETE /api/results/:resultId` |
| Notices & enquiries | `POST /api/announcements`, `PATCH /api/announcements/:id`, `DELETE /api/announcements/:id`, `POST /api/enquiries`, `PATCH /api/enquiries/:id` |
| Ops (Super Admin) | `GET /api/ops/infrastructure`, `GET /api/ops/queue/:jobId`, `POST /api/ops/backup`, `POST /api/ops/rollback` |

All API responses use `Cache-Control: no-store`; HTML is served `no-cache`, static assets `max-age=3600` with `?v=` cache-busting query strings.

---

## 10. Security and privacy

Security is enforced in code, not only in the UI:

- **Same-origin delivery + strict CSP:** Express serves the SPA and API together. Helmet sets `Content-Security-Policy` with `script-src 'self'` and `script-src-attr 'none'`; there are no inline scripts or inline event handlers. Font Awesome is pinned with SRI and the QR renderer is vendored.
- **Sessions:** random 256-bit tokens stored only as SHA-256 hashes; sent in the `x-session-token` header (never in URLs). Sessions expire after 12 hours, are capped at 10 per user, and are revoked on logout, password change/reset, membership revoke and user block. Logout is broadcast across tabs.
- **Passwords:** 10–128 characters, not all whitespace, not a common password, must not contain the username; scrypt hashing with per-user salt. New/reset users must change their password on first sign-in; all other API routes return `403 PASSWORD_CHANGE_REQUIRED` until they do. Password changes and admin resets invalidate every unused self-service reset token for that user; forgot-password responses wait out a 1-second minimum floor so existing and unknown usernames cannot be distinguished by timing, and `devToken` is returned only outside production with an explicit `EXPOSE_RESET_TOKEN=true` opt-in.
- **Authorization:** role checks plus tenant scoping on every route. Teachers can only write to assigned batches and only receive students from their own batches; batch roster changes are Owner/Super Admin only. An Owner cannot reset a Super Admin, another Owner, or an account that belongs to another workspace/institute. Students and parents only see their own or linked children's results, attendance and fees; cross-tenant IDs return 403/404.
- **Input handling:** control characters stripped and lengths bounded; all dynamic HTML passes through `escapeHtml()`; numeric fields accept only finite numbers or canonical decimals; money is validated to 2 decimals and bounded; production errors never expose stack traces. UPI links/QRs are rendered only for `upi://` URIs.
- **Rate limits & lockout:** per-IP limiters on `/api`, login failures, password reset and enquiries; per-username + client-IP login failure counter with a 15-minute temporary lock after 8 failures (another IP can still sign in, so an attacker cannot lock a known account out globally). On the live deployment the counters live in Redis (shared across both cluster workers, atomic Lua increment) behind a circuit breaker that falls back to per-process memory if Redis fails; proxy trust is controlled by `TRUST_PROXY`.
- **Cross-site protection:** strict CORS allow-list, and state-changing requests with an `Origin`/`Referer` must be same-host or allow-listed. Tokens are not sent as cookies, so cookie CSRF does not apply.
- **Headers:** Helmet defaults plus CSP, `frame-ancestors 'none'`, `object-src 'none'`, `X-Content-Type-Options`, `Referrer-Policy`, HSTS in production.
- **Audit logs:** security-relevant actions are written to `audit_logs` without blocking the main action if logging fails.
- **Data minimisation:** payment screenshots are fetched on demand through an authorised endpoint and are not bulk-exposed in workspace payloads; fee submission stores only the claimed UTR/reference. UPI references are unique across fees and cannot be replayed on the same fee (including after partial/rejected claims), because the duplicate check covers the current fee plus the submitted/recorded reference history in `audit_logs`.

### Live security probe result

A safe probe against the live site (`qa/security-probe.cjs`) reported **22 OK, 0 to review**:

| Probe group | Result |
| --- | --- |
| Security headers present (CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, HSTS) | OK |
| Anonymous access to `/api/workspace/data`, `/api/admin/overview`, `/api/rank-room`, `/api/ops/infrastructure` | `401 Unauthorized` |
| SQL-injection login probes and operator-object (`$ne`) login probes | Rejected (`401`) |
| Credentialed wildcard CORS | Not present |
| `.env`, dotfiles and directory-traversal paths | `404` |
| `/api/health` response | Minimal (`{"status":"ok"}`, no internals) |

**Post-fix verification:** after the security hardening pass, a local 45-check probe (`qa/security-fixes.cjs`) passed **45 / 45**: owner-reset cross-tenant/super-admin restrictions, reset-token invalidation, UPI reference replay blocking (same fee, rejected claim and cross-fee), per-username + client-IP lockout isolation, production `devToken` suppression, forgot-password timing floor, and teacher batch/roster scoping.

**Crash-resistance pass:** a malformed-input and concurrency probe (`qa/crash-probe.cjs`) then tested malformed JSON/HTTP, deep nesting, prototype pollution, gzip bombs, path/query decoding, type-confused bodies and pool pressure. It found one crash vector: a burst of requests carrying `Idempotency-Key` could exceed the MySQL pool queue limit (`POOL_ENQUEUELIMIT`), and the rejected `pool.getConnection()` inside the idempotency middleware's un-awaited async block terminated the process as an unhandled rejection. That is fixed: the middleware now wraps every pool call, fails open with a logged error, pool-saturation errors return a clean `503` + `Retry-After`, and the server registers a last-resort `unhandledRejection` logger. After the fix, 180- and 400-request same-key bursts, 300 concurrent logins and 200 concurrent workspace reads all left the server healthy (excess load is shed as `503` instead of crashing).

**Important for production:** the seed in `database/02_seed.sql` uses a documented evaluation password and is **only** for local installs — do not load it into production. The live demo's account passwords were rotated after the security review and are kept outside this repository. For a real institute deployment, remove or rotate all demo accounts, replace the demo UPI ID, use a least-privilege database user, configure a password-reset delivery relay, and enable HTTPS/HSTS (already provided by Railway). See `README.md` §8 (deployment checklist) and `docs/FREE-HOSTING.md`.

---

## 11. Quality assurance

| Check | Result |
| --- | --- |
| Backend syntax (`npm run check`) | Pass (exit code 0) |
| Unit tests (`npm test`, Node test runner) | **27 / 27 pass** — security, ranking, UPI, attendance, circuit breaker, cache/RESP auth, limiter store fallback, login lock, DB pool options, cluster worker sizing, queue backoff and idempotency helpers (including fail-open on pool rejection) |
| Attendance QA suite (`qa/10-attendance.cjs`) | **29 / 29 pass** |
| Full QA regression (suites 01–10) | **656 pass, 5 known pre-existing failures** (artifact expectations in suites 01–03, unchanged from baseline) |
| Security probe (live) | **22 OK, 0 review** |
| Load tests | Local single process: 954 requests, 37.4 RPS, 0 failures, p95 8.7 ms. Local 2-worker cluster: 995 requests, 39.4 RPS, 0 failures, p95 6.5 ms; authenticated API mix 441 requests, 28.8 RPS, 0 failures. Live Railway Free smoke: 119 requests, 0 failures, p50 409 ms / p95 1317 ms (intercontinental client; see [SCALING.md](SCALING.md)) |
| Scaling & resilience live check | Redis cache `MISS` then `HIT` across workers; 120/min shared limit returned `429` with `Retry-After`; 2 worker PIDs serving requests; rate-limit/login-lock Redis stats positive with 0 errors; all breakers `CLOSED` |
| Responsive overflow scans | 1440, 1280, 1024, 768, 390 and 320 px — `scrollWidth == clientWidth` |
| Live smoke checks | Landing, sign-in, all dashboards, attendance marking, fee demand/UPI panel, notices verified on the live Railway site |
| CI | GitHub Actions workflow runs check + tests on pushes and pull requests (Node 20) |

---

## 12. Live demo — how to explore

**Website:** [rank-room-production.up.railway.app](https://rank-room-production.up.railway.app)

The live demo accounts use rotated passwords that are **not published** in this repository or report (the `RankRoom@2026` password is only for the local `02_seed.sql` evaluation seed). Account usernames and roles:

| Role | Username | Notes |
| --- | --- | --- |
| Super Admin | `admin_super` | Platform overview and institute directory |
| Owner | `owner_demo` | Rank Room Demo Institute (101) — full owner tour |
| Owner | `owner_apex` | Apex Science Academy (102) — second tenant |
| Teacher | `ravi_sir` | Physics & Maths Target batch; attendance tab has demo records |
| Student | `stu101` | Aarav Patel — Rank Room, marks, attendance, fees |
| Student | `stu102` | Ananya Gupta — second student in the same institute |
| Parent | `parent_demo` | Suresh Sharma — linked to **two** children, each in a separate progress card |

**Suggested 5-minute tour for customers**

1. Open the landing page and switch **हिंदी / EN**.
2. Sign in as `owner_demo`: view Overview → Members & Batches → Fees & UPI → Notices.
3. Sign in as `ravi_sir`, open **Attendance**, choose the batch/date, tap **P / L / A** and save.
4. Sign in as `stu101`: check **Rank Room**, **My Marks** and the new **Attendance** box.
5. Sign in as `parent_demo`: open **Child Progress** to see the two separate child cards, then open **Pay Fees (UPI)** for the QR payment panel.

> The live demo database is shared and may change while people test it (fee demands, attendance dates and totals shown in the screenshots may differ from the current live state).

---

## 13. Current limitations and roadmap

| Area | Current state | Suggested next step |
| --- | --- | --- |
| Online payments | UPI intent/QR + UTR/screenshot submission, verified manually by the owner. No payment-gateway/PSP webhook. | Integrate a PSP (e.g. Razorpay/Cashfree) that calls the existing verified-transition logic server-side. |
| Password reset delivery | Reset tokens are stored hashed and expire in 30 minutes, but sending them requires a mail/SMS relay webhook (`PASSWORD_RESET_DELIVERY_URL`). | Connect an email/SMS provider relay in production. |
| Rate limiting | Per-IP limiters and the per-username + client-IP login lock are backed by Redis on the live deployment (shared by both cluster workers) with circuit-breaker memory fallback. | If Redis itself is unavailable, limits fall back to per-worker memory until Redis recovers. |
| Horizontal scaling / auto scaling | Railway Free runs one replica and has no auto-scaler; the 2 cluster workers share the container's single vCPU. The app is scale-ready (stateless workers, shared Redis/MySQL, `/api/health` + `/api/ready`, graceful shutdown) and ships `deploy/nginx.conf` and `deploy/pm2.config.cjs`. | Use multiple replicas on a paid plan or VMs behind Nginx/PM2 and size DB pools / MySQL `max_connections` accordingly. |
| Background jobs / backups | Queue worker and backup scheduler are disabled on the live free Railway deployment (`JOB_WORKER_ENABLED=false`, `BACKUP_SCHEDULER_ENABLED=false`). | Enable the worker on a paid/always-on instance or run backups externally. |
| Hosting | Railway Free plan (MySQL, Redis and rank-room services); services may sleep when idle, so the first request can take a few seconds. Free trial/credit ends around 30 January 2027. | Switch the Railway workspace to the Free plan before the trial ends (no card required). |
| Demo accounts | Live demo passwords were rotated after the security review and are not published; the local seed keeps a documented evaluation password. | Remove demo users or keep rotating credentials for real production use. |
| Offline use | Font Awesome and Google Fonts load from CDNs (with SRI). | Self-host fonts/icons if the deployment must work fully offline. |
| Public enquiries | Enquiry API and owner inbox exist. | Add CAPTCHA/Turnstile if a public contact form is exposed. |

---

## 14. Deployment and operations notes (for teammates)

- **Live environment:** Railway project `rank-room`, service `rank-room` (Docker, 2 cluster workers), MySQL service `MySQL`, Redis service `Redis` (`redis:8.2`). Latest deployment status **SUCCESS**; logs show `[cluster] primary pid 1 started 2 worker(s)` and `Rank Room listening on 0.0.0.0:8080` for both workers; `GET /api/health` returns `{"status":"ok"}`.
- **Asset versions:** stylesheet is linked as `style.css?v=4`; dashboard and core scripts use `?v=4`. Bump versions when changing static assets so browsers pick up the update (use UTF-8-safe tooling; avoid PowerShell `Set-Content` on HTML/JS which can corrupt Unicode).
- **Database migrations:** `database/06_attendance.sql` has been applied to the live database (4 foreign keys, 18 tables). It intentionally omits an explicit `COLLATE` so the table inherits the database collation (`utf8mb4_0900_ai_ci` on Railway) and avoids `ER_FK_INCOMPATIBLE_COLUMNS`.
- **Updating the deployment:** follow `docs/FREE-HOSTING.md` for Railway CLI login/link, running migrations (temporary TCP proxy for private MySQL), `railway up --detach --service rank-room`, and verifying `/api/health` plus the changed page/CSS. Scaling/resilience changes and their runbook are in `docs/SCALING.md`.
- **Environment flags on live:** `JOB_WORKER_ENABLED=false`, `BACKUP_SCHEDULER_ENABLED=false` (free tier); `PORT=8080`; `TRUST_PROXY=1`; `CLUSTER_WORKERS=2`; `REDIS_URL` references the `Redis` service (`${{Redis.REDIS_URL}}`); `RATE_LIMIT_MAX=120`, `AUTH_RATE_LIMIT_MAX=10`; `EXPOSE_RESET_TOKEN=false` (production never returns reset tokens); do not commit `backend/.env` or print secrets.
- **Scaling & resilience on live:** `GET /api/ops/infrastructure` (Super Admin) reports `cache.backend: "redis"`, `cache.redisErrors: 0`, `rateLimits` and `loginLock` on Redis with breakers `CLOSED`, DB pool limit 10 per worker and both worker PIDs. `GET /api/admin/overview` returns `X-Cache: MISS` then `HIT` across workers, and the 120 req/min global limit is shared by both workers (429 with `Retry-After`).
- **Load testing:** `loadtest/load-test.mjs` (zero-dep) and `loadtest/k6-load-test.js` are read-only GET tests; results are recorded in `docs/SCALING.md`. Keep live runs short and low-rate on the Free plan.
- **Backups:** before applying migrations or bulk data changes, take a dump; demo data can be re-seeded with `database/02_seed.sql` only on a fresh database.
- **Useful commands (from `rank-room-full/backend`):**

```bash
npm run check    # syntax check of backend source files
npm test         # unit tests (no database required)
npm start        # local server on http://localhost:3000 (serves frontend + API)
npm run start:cluster   # multi-worker mode using CLUSTER_WORKERS from backend/.env
npm run loadtest:smoke  # read-only live smoke load test
```

---

## Appendix — screenshot index

All screenshots in this report are stored in [`docs/screenshots/`](https://github.com/luckysikarwar16-hue/Rank-Room/tree/main/rank-room-full/docs/screenshots) and were captured from the live Rank Room site (desktop at 1920×940; mobile at 390×844; tablet at 768×1024; Super Admin at 1440×900).

| File | Shows |
| --- | --- |
| `01-landing-page.png` | Public landing page (desktop) |
| `mobile-landing.png` | Public landing page (phone) |
| `02-sign-in.png` | Sign-in dialog |
| `03-owner-overview.png` | Owner overview |
| `04-owner-members-batches.png` | Owner: Members & Batches |
| `05-owner-tests-marks.png` | Owner: Tests & Marks |
| `06-owner-fees-upi.png` | Owner: Fees & UPI |
| `07-owner-notices.png` | Owner: Notices |
| `08-owner-enquiries.png` | Owner: Enquiries |
| `09-teacher-batches-roster.png` | Teacher: Batches & Roster |
| `10-teacher-attendance-marking.png` | Teacher: mark attendance (empty day) |
| `11-teacher-attendance-saved.png` | Teacher: attendance saved |
| `12-teacher-tests-marks.png` | Teacher: Tests & Marks |
| `13-student-rank-room.png` | Student: Rank Room |
| `14-student-marks.png` | Student: My Marks |
| `15-student-attendance.png` | Student: Attendance |
| `16-student-fees.png` | Student: My Fees |
| `17-parent-child-progress-aarav.png` | Parent: Child Progress — first child |
| `18-parent-child-progress-ananya.png` | Parent: Child Progress — second child |
| `parent-upi-payment-panel.png` | Parent: Pay Fees (UPI) panel with QR |
| `20-parent-notices.png` | Parent: Notices |
| `superadmin-overview.png` | Super Admin platform overview |
| `mobile-owner-overview.png` | Owner overview on a phone |
| `mobile-teacher-attendance-tablet.png` | Teacher attendance on a tablet |
| `mobile-student-attendance.png` | Student attendance on a phone |
| `mobile-parent-child-progress.png` | Parent Child Progress on a phone |

---

*Prepared for the Rank Room team and its customers. For setup, hosting and security checklists see `README.md`, `docs/FREE-HOSTING.md` and the role dashboards on the live site.*
