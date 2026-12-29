const { pool } = require("../db");

async function requireAuth(req, res, next) {
  try {
    const token = String(req.headers["x-session-token"] || "").trim();
    if (!token) {
      return res.status(401).json({ error: "Authentication required" });
    }

    const [rows] = await pool.query(
      `SELECT s.token, s.user_id, s.active_institute_id, s.active_role, s.expires_at,
              u.username, u.full_name, u.is_super_admin, u.status AS user_status,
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
       WHERE s.token = ? AND s.expires_at > NOW()
       LIMIT 1`,
      [token]
    );

    if (!rows.length || rows[0].user_status !== "ACTIVE") {
      return res.status(401).json({ error: "Invalid or expired session" });
    }

    const row = rows[0];
    if (row.active_role === "SUPER_ADMIN") {
      if (!row.is_super_admin) {
        return res.status(403).json({ error: "Forbidden: super admin access revoked" });
      }
    } else if (!row.active_institute_id || row.membership_status !== "ACTIVE" || row.institute_status !== "ACTIVE") {
      return res.status(401).json({ error: "Workspace membership or institute is no longer active" });
    }

    req.session = {
      token: row.token,
      userId: row.user_id,
      username: row.username,
      fullName: row.full_name,
      isSuperAdmin: Boolean(row.is_super_admin),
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
      return res.status(401).json({ error: "Authentication required" });
    }
    if (!allowedRoles.includes(req.session.activeRole)) {
      return res.status(403).json({ error: "Forbidden: insufficient permissions" });
    }
    return next();
  };
}

module.exports = { requireAuth, requireRoles };
