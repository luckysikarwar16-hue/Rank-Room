# Rank Room (Full App — Secured Frontend + Backend + Database)

## 1. Quick Start
1. **Database setup (MySQL Workbench):**
   - Run `database/01_schema.sql`
   - Run `database/02_seed.sql` (demo accounts use password `pass1234` — rotate before production!)
2. **Backend setup (`backend/`):**
   ```powershell
   cd backend
   Copy-Item .env.example .env
   # Edit .env with your MySQL DB_USER, DB_PASSWORD, DB_PORT
   npm install
   npm start
   ```
   Verify: `http://localhost:3000/api/health` returns `{"status":"ok","db":true}`.
3. **Frontend setup (`frontend/`):**
   - Serve `frontend/` with VS Code Live Server on `http://127.0.0.1:5500` or `http://localhost:5500` (matches `CORS_ORIGINS` in `backend/.env`).
   - Open `index.html`, click **Sign In**, and test any role:
     - Super Admin: `admin_super` / `pass1234`
     - Owner: `owner_demo` / `pass1234`
     - Teacher: `ravi_sir` / `pass1234`
     - Parent: `parent_demo` / `pass1234`
     - Student: `stu101` / `pass1234`

## 2. Security Checklist Verification
- Hidden API keys & secrets via `.env` + `.gitignore` (`.env` never committed)
- Protected admin & tenant routes (`requireAuth`, `requireRoles`, `resolveScopedInstituteId`)
- Proper `scrypt` password hashing with random salt & `timingSafeEqual`
- Strict server-side input sanitization (`cleanText`, numeric bounds checks)
- XSS protection via `escapeHtml()` on every rendered string in frontend JS
- Rate limiting (`express-rate-limit` on `/api` and strict `/api/auth/login`)
- Security headers (`helmet`, `x-powered-by` disabled, `256kb` JSON body cap)
- Strict CORS origin allow-list (no wildcard `*`)
- Debug stack traces disabled when `NODE_ENV=production`
- Run `npm audit --omit=dev` inside `backend/` after installing
