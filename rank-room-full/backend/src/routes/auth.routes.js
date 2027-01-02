const crypto = require("crypto");
const express = require("express");
const { pool } = require("../db");
const {
  verifyPassword,
  verifyPasswordDummy,
  hashSessionToken,
  generateToken,
  generateId,
  normalizeUsername,
  isValidUsername,
  validatePasswordStrength,
  hashPassword
} = require("../utils/security");
const { requireAuth } = require("../middleware/auth");
const queue = require("../utils/jobQueue");
const {
  getLoginLockRemainingMs,
  recordLoginFailure,
  clearLoginFailures
} = require("../utils/loginLock");

const router = express.Router();

const MAX_SESSIONS_PER_USER = 10;
const RESET_TOKEN_MINUTES = 30;
const isProd = process.env.NODE_ENV === "production";

// A7: per-username + client-IP failure backoff with a temporary lock. Keying by IP as well
// as username means one attacker IP cannot lock a known account out for everyone else.
// Backed by Redis when REDIS_URL is set (shared across API processes), with an in-process
// fallback in utils/loginLock.js.

async function loadWorkspaces(user) {
  const [memberships] = await pool.query(
    `SELECT m.id AS membershipId, m.institute_id AS instituteId, m.role, i.name AS instituteName
     FROM memberships m
     INNER JOIN institutes i ON i.id = m.institute_id
     WHERE m.user_id = ? AND m.status = 'ACTIVE' AND i.status = 'ACTIVE'
     ORDER BY m.created_at ASC`,
    [user.id]
  );

  const workspaces = [];
  if (user.is_super_admin) {
    workspaces.push({ instituteId: null, instituteName: "Platform Directory", role: "SUPER_ADMIN" });
  }
  for (const m of memberships) {
    workspaces.push({
      instituteId: m.instituteId,
      instituteName: m.instituteName,
      role: m.role,
      membershipId: m.membershipId
    });
  }
  return workspaces;
}

// A5: cap sessions per user and store only the SHA-256 hash of the token.
async function issueSession(executor, userId, activeInstituteId, activeRole) {
  const db = executor || pool;
  const keep = Math.max(0, MAX_SESSIONS_PER_USER - 1);
  await db.query(
    `DELETE FROM sessions
     WHERE user_id = ?
       AND token_hash NOT IN (
         SELECT token_hash FROM (
           SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC, expires_at DESC LIMIT ?
         ) AS keep_rows
       )`,
    [userId, userId, keep]
  );
  const token = generateToken();
  const tokenHash = hashSessionToken(token);
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, active_institute_id, active_role, expires_at)
     VALUES (?, ?, ?, ?, DATE_ADD(NOW(3), INTERVAL 12 HOUR))`,
    [tokenHash, userId, activeInstituteId, activeRole]
  );
  return token;
}

// POST /api/auth/login
router.post("/login", async (req, res, next) => {
  try {
    // A11/A2: validate the RAW username (no trimming/stripping of control characters)
    // before canonicalising to lowercase for lookup.
    const rawUsername = typeof req.body?.username === "string" ? req.body.username : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!isValidUsername(rawUsername) || !password || password.length > 128) {
      await verifyPasswordDummy(password);
      return res.status(401).json({ error: "Invalid username or password", code: "INVALID_CREDENTIALS" });
    }
    const username = normalizeUsername(rawUsername);
    const clientIp = req.ip || "";

    // A7: temporary lock for repeated failures from this IP + username. Other IPs can still
    // sign in, so an attacker cannot lock a known account out globally.
    const lockRemainingMs = await getLoginLockRemainingMs(username, clientIp);
    if (lockRemainingMs > 0) {
      await verifyPasswordDummy(password);
      res.set("Retry-After", String(Math.ceil(lockRemainingMs / 1000)));
      return res.status(429).json({
        error: "Too many failed sign-in attempts. Please try again later.",
        code: "LOGIN_LOCKED"
      });
    }

    const [users] = await pool.query(
      `SELECT id, username, password_hash, full_name, is_super_admin, status, must_change_password
       FROM users
       WHERE username = ?
       LIMIT 1`,
      [username]
    );

    // A3: always run password verification work even when the user is missing.
    if (!users.length) {
      await verifyPasswordDummy(password);
      await recordLoginFailure(username, clientIp);
      return res.status(401).json({ error: "Invalid username or password", code: "INVALID_CREDENTIALS" });
    }

    const user = users[0];
    const ok = await verifyPassword(password, user.password_hash);
    if (!ok || user.status !== "ACTIVE") {
      // verifyPassword above already performed the scrypt work. Running a second dummy
      // verification here made existing usernames ~2x slower than unknown ones (timing oracle).
      await recordLoginFailure(username, clientIp);
      return res.status(401).json({ error: "Invalid username or password", code: "INVALID_CREDENTIALS" });
    }

    await clearLoginFailures(username, clientIp);
    const workspaces = await loadWorkspaces(user);
    if (!workspaces.length) {
      return res.status(403).json({ error: "No active workspace assigned to this account", code: "NO_WORKSPACE" });
    }

    const active = workspaces[0];
    // Opportunistic expired session cleanup
    await pool.query(`DELETE FROM sessions WHERE expires_at <= NOW() LIMIT 200`).catch(() => {});
    const token = await issueSession(pool, user.id, active.instituteId, active.role);

    return res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.full_name,
        role: active.role
      },
      activeRole: active.role,
      activeInstituteId: active.instituteId,
      mustChangePassword: Boolean(user.must_change_password),
      workspaces
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/me
router.get("/me", requireAuth, async (req, res, next) => {
  try {
    const [users] = await pool.query(
      `SELECT id, username, full_name, is_super_admin, status, must_change_password FROM users WHERE id = ? LIMIT 1`,
      [req.session.userId]
    );
    if (!users.length || users[0].status !== "ACTIVE") {
      return res.status(401).json({ error: "Invalid or expired session", code: "SESSION_INVALID" });
    }
    const user = users[0];
    const workspaces = await loadWorkspaces(user);
    return res.json({
      user: {
        id: user.id,
        username: user.username,
        fullName: user.full_name,
        role: req.session.activeRole
      },
      activeRole: req.session.activeRole,
      activeInstituteId: req.session.activeInstituteId,
      mustChangePassword: Boolean(user.must_change_password),
      workspaces
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/switch-workspace
// A5/A6: rotate the session token on workspace switch and replace the session row so
// another tab holding the old token is signed out instead of silently switching scope.
router.post("/switch-workspace", requireAuth, async (req, res, next) => {
  try {
    const rawInst = req.body?.instituteId;
    const requestedInstituteId = rawInst && rawInst !== "null" && rawInst !== "" ? String(rawInst).trim().slice(0, 64) : null;
    const requestedRole = String(req.body?.role || "").trim().toUpperCase();

    const rotate = async (instituteId, role) => {
      const newToken = generateToken();
      const newHash = hashSessionToken(newToken);
      await pool.query(
        `UPDATE sessions SET token_hash = ?, active_institute_id = ?, active_role = ? WHERE token_hash = ?`,
        [newHash, instituteId, role, req.session.tokenHash]
      );
      return newToken;
    };

    if (requestedRole === "SUPER_ADMIN") {
      if (!req.session.isSuperAdmin) {
        return res.status(403).json({ error: "Forbidden", code: "FORBIDDEN_ROLE" });
      }
      const token = await rotate(null, "SUPER_ADMIN");
      return res.json({ activeRole: "SUPER_ADMIN", activeInstituteId: null, token });
    }

    if (!requestedInstituteId || !requestedRole) {
      return res.status(400).json({ error: "instituteId and role are required" });
    }

    const [rows] = await pool.query(
      `SELECT m.id FROM memberships m
       INNER JOIN institutes i ON i.id = m.institute_id
       WHERE m.user_id = ? AND m.institute_id = ? AND m.role = ? AND m.status = 'ACTIVE' AND i.status = 'ACTIVE'
       LIMIT 1`,
      [req.session.userId, requestedInstituteId, requestedRole]
    );

    if (!rows.length) {
      return res.status(403).json({ error: "Forbidden: workspace not assigned to user", code: "FORBIDDEN_WORKSPACE" });
    }

    const token = await rotate(requestedInstituteId, requestedRole);
    return res.json({ activeRole: requestedRole, activeInstituteId: requestedInstituteId, token });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/logout
router.post("/logout", requireAuth, async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM sessions WHERE token_hash = ?`, [req.session.tokenHash]);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/logout-all
router.post("/logout-all", requireAuth, async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM sessions WHERE user_id = ?`, [req.session.userId]);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/change-password (self-service)
// Requires the current password, enforces the password policy, clears the forced-change
// flag and rotates the session token (all other sessions are revoked).
router.post("/change-password", requireAuth, async (req, res, next) => {
  const conn = await pool.getConnection();
  let inTx = false;
  try {
    const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
    const strength = validatePasswordStrength(newPassword, req.session.username);
    if (!currentPassword || !strength.ok) {
      return res.status(400).json({ error: strength.ok ? "Current password is required" : strength.message });
    }
    const [users] = await pool.query(
      `SELECT id, password_hash, status, must_change_password FROM users WHERE id = ? LIMIT 1`,
      [req.session.userId]
    );
    if (!users.length || users[0].status !== "ACTIVE") {
      return res.status(401).json({ error: "Invalid session", code: "SESSION_INVALID" });
    }
    const ok = await verifyPassword(currentPassword, users[0].password_hash);
    if (!ok) {
      return res.status(400).json({ error: "Current password is incorrect" });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ error: "New password must be different from the current password" });
    }
    const nextHash = await hashPassword(newPassword);

    await conn.beginTransaction();
    inTx = true;
    await conn.query(
      `UPDATE users SET password_hash = ?, must_change_password = FALSE, password_changed_at = NOW() WHERE id = ?`,
      [nextHash, req.session.userId]
    );
    // Any unused reset token issued before this password change must stop working.
    await conn.query(`UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL`, [req.session.userId]);
    await conn.query(`DELETE FROM sessions WHERE user_id = ?`, [req.session.userId]);
    const token = await issueSession(conn, req.session.userId, req.session.activeInstituteId, req.session.activeRole);
    await conn.commit();
    inTx = false;
    return res.json({ ok: true, token, mustChangePassword: false });
  } catch (err) {
    if (inTx) await conn.rollback().catch(() => {});
    return next(err);
  } finally {
    conn.release();
  }
});

// Fixed minimum response time so the existing-account path (multiple DB writes) and the
// unknown-account path (single SELECT) cannot be told apart by timing (username enumeration).
const FORGOT_RESPONSE_FLOOR_MS = (() => {
  const n = Number(process.env.FORGOT_PASSWORD_RESPONSE_FLOOR_MS);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 5000) : 1000;
})();

function waitForFloor(startedAt) {
  const remaining = FORGOT_RESPONSE_FLOOR_MS - (Date.now() - startedAt);
  return remaining > 0 ? new Promise((resolve) => setTimeout(resolve, remaining)) : Promise.resolve();
}

// POST /api/auth/forgot-password (public, neutral response)
// Issues a single-use, 30-minute reset token. Delivery is through PASSWORD_RESET_DELIVERY_URL
// if configured. devToken is returned only when EXPOSE_RESET_TOKEN=true AND NODE_ENV is not
// production (explicit local-testing opt-in).
router.post("/forgot-password", async (req, res, next) => {
  const startedAt = Date.now();
  try {
    const rawUsername = typeof req.body?.username === "string" ? req.body.username : "";
    const neutral = { ok: true, message: "If the account exists, password reset instructions have been issued." };
    const respondNeutral = async (extra) => {
      await waitForFloor(startedAt);
      return res.json(extra ? { ...neutral, ...extra } : neutral);
    };
    if (!isValidUsername(rawUsername)) return await respondNeutral();
    const username = normalizeUsername(rawUsername);

    const [[user]] = await pool.query(
      `SELECT id, username, status FROM users WHERE username = ? LIMIT 1`,
      [username]
    );
    if (!user || user.status !== "ACTIVE") return await respondNeutral();

    const token = generateToken();
    const tokenHash = hashSessionToken(token);
    await pool.query(`UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL`, [user.id]);
    await pool.query(
      `INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))`,
      [generateId("pr"), user.id, tokenHash, RESET_TOKEN_MINUTES]
    );
    await pool.query(`DELETE FROM password_resets WHERE expires_at < DATE_SUB(NOW(), INTERVAL 1 DAY) LIMIT 200`).catch(() => {});

    const deliveryUrl = process.env.PASSWORD_RESET_DELIVERY_URL;
    if (deliveryUrl) {
      // Async durable job: circuit breaker + timeout protect both the webhook and the
      // forgot-password response latency.
      try {
        await queue.enqueue("PASSWORD_RESET_DELIVERY", {
          username: user.username,
          resetToken: token,
          expiresInMinutes: RESET_TOKEN_MINUTES,
          url: deliveryUrl
        }, { maxAttempts: 3 });
      } catch (e) {
        console.error("[password-reset] failed to enqueue delivery job:", e && e.message ? e.message : e);
      }
    } else {
      console.log(`[password-reset] reset requested for ${user.username}; no PASSWORD_RESET_DELIVERY_URL configured.`);
    }

    // Explicit local-testing opt-in only; production never returns the token.
    const exposeDevToken = !isProd && process.env.EXPOSE_RESET_TOKEN === "true";
    return await respondNeutral(exposeDevToken ? { devToken: token, expiresInMinutes: RESET_TOKEN_MINUTES } : null);
  } catch (err) {
    await waitForFloor(startedAt).catch(() => {});
    return next(err);
  }
});

// POST /api/auth/reset-password (public, token-based)
router.post("/reset-password", async (req, res, next) => {
  const conn = await pool.getConnection();
  let inTx = false;
  try {
    const rawUsername = typeof req.body?.username === "string" ? req.body.username : "";
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
    if (!isValidUsername(rawUsername) || !/^[0-9a-f]{64}$/i.test(token)) {
      return res.status(400).json({ error: "Valid username and reset token are required" });
    }
    const username = normalizeUsername(rawUsername);
    const strength = validatePasswordStrength(newPassword, username);
    if (!strength.ok) {
      return res.status(400).json({ error: strength.message });
    }

    const tokenHash = hashSessionToken(token);
    const nextHash = await hashPassword(newPassword);

    let resetOutcome = "ok";
    await conn.beginTransaction();
    inTx = true;
    // Lock the token row so two concurrent submissions cannot both consume the same token.
    const [[row]] = await conn.query(
      `SELECT pr.id AS reset_id, u.id AS user_id
       FROM password_resets pr
       INNER JOIN users u ON u.id = pr.user_id
       WHERE pr.token_hash = ? AND pr.used_at IS NULL AND pr.expires_at > NOW()
         AND u.username = ? AND u.status = 'ACTIVE'
       LIMIT 1 FOR UPDATE`,
      [tokenHash, username]
    );
    if (!row) {
      resetOutcome = "invalid";
    } else {
      const [used] = await conn.query(
        `UPDATE password_resets SET used_at = NOW() WHERE id = ? AND used_at IS NULL`,
        [row.reset_id]
      );
      if (!used || used.affectedRows === 0) {
        resetOutcome = "invalid";
      } else {
        await conn.query(
          `UPDATE users SET password_hash = ?, must_change_password = FALSE, password_changed_at = NOW() WHERE id = ?`,
          [nextHash, row.user_id]
        );
        // Consume every other outstanding reset token for this user as well.
        await conn.query(`UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL`, [row.user_id]);
        await conn.query(`DELETE FROM sessions WHERE user_id = ?`, [row.user_id]);
      }
    }
    if (resetOutcome === "ok") {
      await conn.commit();
      inTx = false;
      return res.json({ ok: true });
    }
    await conn.rollback();
    inTx = false;
    return res.status(400).json({ error: "Invalid or expired reset token" });
  } catch (err) {
    if (inTx) await conn.rollback().catch(() => {});
    return next(err);
  } finally {
    conn.release();
  }
});

module.exports = router;
