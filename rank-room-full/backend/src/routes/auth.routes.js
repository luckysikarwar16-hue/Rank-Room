const express = require("express");
const { pool } = require("../db");
const { verifyPassword, generateToken, cleanText } = require("../utils/security");
const { requireAuth } = require("../middleware/auth");

const router = express.Router();

// POST /api/auth/login
router.post("/login", async (req, res, next) => {
  try {
    const username = cleanText(req.body?.username, 64);
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!username || !password || password.length > 128) {
      return res.status(400).json({ error: "Valid username and password are required" });
    }

    const [users] = await pool.query(
      `SELECT id, username, password_hash, full_name, is_super_admin, status
       FROM users
       WHERE username = ?
       LIMIT 1`,
      [username]
    );

    if (!users.length || users[0].status !== "ACTIVE" || !verifyPassword(password, users[0].password_hash)) {
      return res.status(401).json({ error: "Invalid username or password" });
    }

    const user = users[0];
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

    if (!workspaces.length) {
      return res.status(403).json({ error: "No active workspace assigned to this account" });
    }

    const active = workspaces[0];
    const token = generateToken();

    // Opportunistic expired session cleanup
    await pool.query(`DELETE FROM sessions WHERE expires_at <= NOW() LIMIT 100`).catch(() => {});

    await pool.query(
      `INSERT INTO sessions (token, user_id, active_institute_id, active_role, expires_at)
       VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 12 HOUR))`,
      [token, user.id, active.instituteId, active.role]
    );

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
      workspaces
    });
  } catch (err) {
    return next(err);
  }
});

// GET /api/auth/me
router.get("/me", requireAuth, (req, res) => {
  return res.json({
    user: {
      id: req.session.userId,
      username: req.session.username,
      fullName: req.session.fullName,
      role: req.session.activeRole
    },
    activeRole: req.session.activeRole,
    activeInstituteId: req.session.activeInstituteId
  });
});

// POST /api/auth/switch-workspace
router.post("/switch-workspace", requireAuth, async (req, res, next) => {
  try {
    const rawInst = req.body?.instituteId;
    const requestedInstituteId = rawInst && rawInst !== "null" ? cleanText(rawInst, 64) : null;
    const requestedRole = cleanText(req.body?.role, 32).toUpperCase();

    if (requestedRole === "SUPER_ADMIN") {
      if (!req.session.isSuperAdmin) {
        return res.status(403).json({ error: "Forbidden" });
      }
      await pool.query(
        `UPDATE sessions SET active_institute_id = NULL, active_role = 'SUPER_ADMIN' WHERE token = ?`,
        [req.session.token]
      );
      return res.json({ activeRole: "SUPER_ADMIN", activeInstituteId: null });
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
      return res.status(403).json({ error: "Forbidden: workspace not assigned to user" });
    }

    await pool.query(
      `UPDATE sessions SET active_institute_id = ?, active_role = ? WHERE token = ?`,
      [requestedInstituteId, requestedRole, req.session.token]
    );

    return res.json({ activeRole: requestedRole, activeInstituteId: requestedInstituteId });
  } catch (err) {
    return next(err);
  }
});

// POST /api/auth/logout
router.post("/logout", requireAuth, async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM sessions WHERE token = ?`, [req.session.token]);
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
