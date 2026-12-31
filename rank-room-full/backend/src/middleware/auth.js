const { pool } = require("../db");
const { hashSessionToken } = require("../utils/security");

// Auth status contract:
//   401 AUTH_REQUIRED           - no token supplied
//   401 SESSION_INVALID         - token unknown/expired, user blocked, or workspace no longer active
//   403 FORBIDDEN_ROLE          - authenticated, but the active role may not access the route
//   403 PASSWORD_CHANGE_REQUIRED- temporary password must be changed before other API calls
const PASSWORD_CHANGE_ALLOWED_PATHS = [
  "/api/auth/me",
  "/api/auth/change-password",
  "/api/auth/logout",
  "/api/auth/logout-all"
];

async function requireAuth(req, res, next) {
  try {
    const rawToken = String(req.headers["x-session-token"] || "").trim();
    if (!rawToken) {
      return res.status(401).json({ error: "Authentication required", code: "AUTH_REQUIRED" });
    }
    const tokenHash = hashSessionToken(rawToken);

    const [rows] = await pool.query(
      `SELECT s.token_hash, s.user_id, s.active_institute_id, s.active_role, s.expires_at,
              u.username, u.full_name, u.is_super_admin, u.status AS user_status,
              u.must_change_password,
              m.status AS membership_status,
              i.status AS institute_status
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       LEFT JOIN memberships m
         ON m.user_id = s.user_id
        AND m.institute_id = s.active_institute_id
        AND m.role = s.active_role
       LEFT JOIN institutes i
         ON i.id = s.active_institute_id
       WHERE s.token_hash = ? AND s.expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );

    if (!rows.length || rows[0].user_status !== "ACTIVE") {
      return res.status(401).json({ error: "Invalid or expired session", code: "SESSION_INVALID" });
    }

    const row = rows[0];
    if (row.active_role === "SUPER_ADMIN") {
      if (!row.is_super_admin) {
        return res.status(403).json({ error: "Forbidden: super admin access revoked", code: "FORBIDDEN_ROLE" });
      }
    } else if (!row.active_institute_id || row.membership_status !== "ACTIVE" || row.institute_status !== "ACTIVE") {
      return res.status(401).json({ error: "Workspace membership or institute is no longer active", code: "SESSION_INVALID" });
    }

    const mustChange = Boolean(row.must_change_password);
    if (mustChange) {
      const reqPath = String(req.originalUrl || req.url || "").split("?")[0];
      if (!PASSWORD_CHANGE_ALLOWED_PATHS.includes(reqPath)) {
        return res.status(403).json({
          error: "You must change your temporary password before continuing.",
          code: "PASSWORD_CHANGE_REQUIRED"
        });
      }
    }

    req.session = {
      tokenHash: row.token_hash,
      userId: row.user_id,
      username: row.username,
      fullName: row.full_name,
      isSuperAdmin: Boolean(row.is_super_admin),
      mustChangePassword: mustChange,
      activeInstituteId: row.active_institute_id,
      activeRole: row.active_role
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.session) {
      return res.status(401).json({ error: "Authentication required", code: "AUTH_REQUIRED" });
    }
    if (!allowedRoles.includes(req.session.activeRole)) {
      return res.status(403).json({ error: "Forbidden: insufficient permissions", code: "FORBIDDEN_ROLE" });
    }
    return next();
  };
}

module.exports = { requireAuth, requireRoles };
