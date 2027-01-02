const express = require("express");
const { pool } = require("../db");
const { requireAuth, requireRoles } = require("../middleware/auth");
const {
  hashPassword,
  verifyPassword,
  generateId,
  generateTemporaryPassword,
  generatePaymentReference,
  cleanText,
  cleanMultilineText,
  isValidUsername,
  isValidInstituteCode,
  validatePasswordStrength,
  isValidUpiVpa,
  isValidUpiRef,
  normalizeUpiRef,
  normalizeUsername,
  isValidIsoDate,
  isValidTimeZone,
  todayIsoDate
} = require("../utils/security");
const { computeRankings } = require("../utils/ranking");
const { normalizeAttendanceStatus, summarizeAttendance } = require("../utils/attendance");
const { buildUpiUri } = require("../utils/upi");
const { makeCacheKey, withCache } = require("../middleware/cache");

const router = express.Router();

const FEE_PAYABLE_STATUSES = ["PENDING", "REJECTED", "PARTIAL"];
const FEE_STATUSES = ["PENDING", "PENDING_VERIFICATION", "PAID", "REJECTED", "PARTIAL", "WAIVED", "VOID"];

function badRequest(res, message) { return res.status(400).json({ error: message }); }
function forbidden(res, message = "Forbidden") { return res.status(403).json({ error: message, code: "FORBIDDEN" }); }
function notFound(res, message = "Not found") { return res.status(404).json({ error: message }); }
function round2(n) { return Math.round(Number(n) * 100) / 100; }

function normalizeDecimalString(val, maxDecimals = 2) {
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return null;
    const s = String(val);
    if (/e/i.test(s)) return null;
    const parts = s.split(".");
    if (parts[1] && parts[1].length > maxDecimals) return null;
    return s;
  }
  if (typeof val !== "string") return null;
  const s = val.trim();
  if (!s || !/^\d+(\.\d+)?$/.test(s)) return null;
  const parts = s.split(".");
  if (parts[1] && parts[1].length > maxDecimals) return null;
  return s;
}

function parseMoney(val, { min = 0.01, max = 1000000 } = {}) {
  const s = normalizeDecimalString(val, 2);
  if (s === null) return { ok: false, value: null };
  const n = round2(s);
  if (!Number.isFinite(n) || n < min || n > max) return { ok: false, value: null };
  if (Math.round(n * 100) !== Math.round(Number(s) * 100)) return { ok: false, value: null };
  return { ok: true, value: n };
}

function parseMarks(val, { min = 0, max = 1000 } = {}) {
  const s = normalizeDecimalString(val, 2);
  if (s === null) return { ok: false, value: null };
  const n = round2(s);
  if (!Number.isFinite(n) || n < min || n > max) return { ok: false, value: null };
  if (Math.round(n * 100) !== Math.round(Number(s) * 100)) return { ok: false, value: null };
  return { ok: true, value: n };
}

function optionalText(val, maxLen = 120) {
  const s = cleanText(val, maxLen);
  return s || null;
}

async function withTransaction(fn) {
  const conn = await pool.getConnection();
  let inTx = false;
  try {
    await conn.beginTransaction();
    inTx = true;
    const result = await fn(conn);
    await conn.commit();
    inTx = false;
    return result;
  } catch (err) {
    if (inTx) await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

async function writeAudit(executor, { instituteId = null, actorUserId = null, action, entityType, entityId = null, details = null }) {
  try {
    await executor.query(
      `INSERT INTO audit_logs (institute_id, actor_user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?, ?)`,
      [instituteId, actorUserId, action, entityType, entityId, details ? JSON.stringify(details) : null]
    );
  } catch (err) {
    console.error("[audit] failed to write audit log:", err && err.message ? err.message : err);
  }
}

async function resolveScopedInstitute(req) {
  const raw = req.query?.instituteId ?? req.body?.instituteId ?? req.params?.instituteId;
  const requested = raw === null || raw === undefined || raw === "" || raw === "null" ? "" : String(raw).trim().slice(0, 64);

  if (req.session.activeRole === "SUPER_ADMIN") {
    const id = requested || (req.session.activeInstituteId ? String(req.session.activeInstituteId) : "");
    if (!id) return { instituteId: null, institute: null, errorStatus: 400, errorMessage: "instituteId is required for platform admin scope" };
    const [[inst]] = await pool.query(
      `SELECT id, institute_code, name, upi_vpa, timezone, brand_color, status FROM institutes WHERE id = ? LIMIT 1`,
      [id]
    );
    if (!inst) return { instituteId: null, institute: null, errorStatus: 404, errorMessage: "Institute not found" };
    if (inst.status !== "ACTIVE") return { instituteId: null, institute: null, errorStatus: 403, errorMessage: "Institute is not active" };
    return { instituteId: inst.id, institute: inst };
  }

  if (!req.session.activeInstituteId) {
    return { instituteId: null, institute: null, errorStatus: 403, errorMessage: "Forbidden: no active institute scope" };
  }
  if (requested && requested !== String(req.session.activeInstituteId)) {
    return { instituteId: null, institute: null, errorStatus: 403, errorMessage: "Forbidden: invalid institute scope" };
  }
  const [[inst]] = await pool.query(
    `SELECT id, institute_code, name, upi_vpa, timezone, brand_color, status FROM institutes WHERE id = ? LIMIT 1`,
    [req.session.activeInstituteId]
  );
  if (!inst || inst.status !== "ACTIVE") {
    return { instituteId: null, institute: null, errorStatus: 403, errorMessage: "Institute is not active" };
  }
  return { instituteId: inst.id, institute: inst };
}

async function getTeacherMembership(req, instituteId) {
  const [[tm]] = await pool.query(
    `SELECT id FROM memberships WHERE institute_id = ? AND user_id = ? AND role = 'TEACHER' AND status = 'ACTIVE' LIMIT 1`,
    [instituteId, req.session.userId]
  );
  return tm || null;
}

async function teacherOwnsBatch(req, instituteId, batchId) {
  if (req.session.activeRole !== "TEACHER") return true;
  const tm = await getTeacherMembership(req, instituteId);
  if (!tm) return false;
  const [[batch]] = await pool.query(
    `SELECT id FROM batches WHERE id = ? AND institute_id = ? AND teacher_membership_id = ? LIMIT 1`,
    [batchId, instituteId, tm.id]
  );
  return Boolean(batch);
}

function canTeacherTargetRole(targetRole) {
  return ["ALL", "STUDENT"].includes(targetRole);
}

// Build the per-fee UPI intent (D2) from the institute VPA and the fee's stable payment reference.
function mapFeeRow(f) {
  const amountDue = round2(f.amount_due);
  const amountPaid = round2(f.amount_paid ?? 0);
  const amountWaived = round2(f.amount_waived ?? 0);
  const outstanding = Math.max(0, round2(amountDue - amountPaid - amountWaived));
  const payable = FEE_PAYABLE_STATUSES.includes(f.status) && outstanding > 0;
  let upiUri = null;
  if (payable && f.institute_upi_vpa && f.payment_ref) {
    try {
      upiUri = buildUpiUri({
        vpa: f.institute_upi_vpa,
        payeeName: f.institute_name || "Institute",
        amount: outstanding,
        reference: f.payment_ref,
        note: `Fee ${f.title}`
      });
    } catch {
      upiUri = null;
    }
  }
  return {
    ...f,
    amount_due: amountDue,
    amount_paid: amountPaid,
    amount_waived: amountWaived,
    claimed_amount: f.claimed_amount === null || f.claimed_amount === undefined ? null : round2(f.claimed_amount),
    outstanding,
    payable,
    upi_uri: upiUri
  };
}

const FEE_SELECT_FIELDS = `
  f.id, f.student_membership_id, f.title, f.period, f.due_date, f.amount_due, f.amount_paid, f.amount_waived, f.status,
  f.payment_ref, f.upi_ref, f.claimed_amount, f.submitted_at, f.paid_at, f.verified_at, f.waived_at,
  f.verification_note, i.upi_vpa AS institute_upi_vpa, i.name AS institute_name,
  su.full_name AS submitted_by_name, pu.full_name AS paid_by_name, vu.full_name AS verified_by_name`;

// GET /api/admin/overview (SUPER_ADMIN only, private server-side cache)
router.get("/admin/overview", requireAuth, requireRoles("SUPER_ADMIN"), async (req, res, next) => {
  try {
    const key = makeCacheKey(req, { instituteId: null });
    return res.json(await withCache(req, res, key, 15, async () => {
      const [institutes] = await pool.query(
        `SELECT i.id, i.institute_code, i.name, i.upi_vpa, i.timezone, i.brand_color, i.status, i.created_at,
                (SELECT m.user_id FROM memberships m WHERE m.institute_id = i.id AND m.role = 'OWNER' ORDER BY m.created_at ASC LIMIT 1) AS owner_user_id,
                (SELECT u.username FROM memberships m INNER JOIN users u ON u.id = m.user_id WHERE m.institute_id = i.id AND m.role = 'OWNER' ORDER BY m.created_at ASC LIMIT 1) AS owner_username
         FROM institutes i ORDER BY i.created_at DESC`
      );
      const [[userCount]] = await pool.query(`SELECT COUNT(*) AS total FROM users WHERE status = 'ACTIVE'`);
      const [[studentCount]] = await pool.query(`SELECT COUNT(*) AS total FROM memberships WHERE role = 'STUDENT' AND status = 'ACTIVE'`);
      return {
        institutes,
        stats: {
          institutes: institutes.length,
          users: Number(userCount.total || 0),
          students: Number(studentCount.total || 0)
        }
      };
    }));
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/institutes (SUPER_ADMIN only)
router.post("/admin/institutes", requireAuth, requireRoles("SUPER_ADMIN"), async (req, res, next) => {
  try {
    const name = cleanText(req.body?.name, 120);
    const instituteCode = cleanText(req.body?.instituteCode, 32).toUpperCase();
    const upiVpa = cleanText(req.body?.upiVpa, 120) || null;
    const ownerUsername = normalizeUsername(req.body?.ownerUsername);
    const ownerName = cleanText(req.body?.ownerName, 120);
    const ownerPassword = typeof req.body?.ownerPassword === "string" ? req.body.ownerPassword : "";

    if (!name || !ownerName) return badRequest(res, "Institute name and owner full name are required");
    if (!isValidInstituteCode(instituteCode)) return badRequest(res, "Institute code must be 3-32 chars (A-Z, 0-9, _ or -)");
    if (!isValidUsername(ownerUsername)) return badRequest(res, "Owner username must be 3-64 chars (letters, digits, ., _, -)");
    const strength = validatePasswordStrength(ownerPassword, ownerUsername);
    if (!strength.ok) return badRequest(res, strength.message);
    if (upiVpa && !isValidUpiVpa(upiVpa)) return badRequest(res, "Invalid UPI VPA format (example: institute@upi)");

    let passwordHash;
    try {
      passwordHash = await hashPassword(ownerPassword);
    } catch {
      return res.status(500).json({ error: "Could not process password" });
    }

    const conn = await pool.getConnection();
    let inTx = false;
    try {
      const instId = generateId("inst");
      const ownerId = generateId("usr");
      const memId = `${instId}_${ownerId}_OWNER`;

      await conn.beginTransaction();
      inTx = true;
      await conn.query(
        `INSERT INTO institutes (id, institute_code, name, upi_vpa, status) VALUES (?, ?, ?, ?, 'ACTIVE')`,
        [instId, instituteCode, name, upiVpa]
      );
      await conn.query(
        `INSERT INTO users (id, username, password_hash, full_name, is_super_admin, status, must_change_password) VALUES (?, ?, ?, ?, FALSE, 'ACTIVE', TRUE)`,
        [ownerId, ownerUsername, passwordHash, ownerName]
      );
      await conn.query(
        `INSERT INTO memberships (id, institute_id, user_id, role, status) VALUES (?, ?, ?, 'OWNER', 'ACTIVE')`,
        [memId, instId, ownerId]
      );
      await writeAudit(conn, {
        instituteId: instId,
        actorUserId: req.session.userId,
        action: "INSTITUTE_CREATE",
        entityType: "institute",
        entityId: instId,
        details: { instituteCode }
      });
      await conn.commit();
      inTx = false;

      return res.status(201).json({ ok: true, instituteId: instId, ownerId });
    } catch (err) {
      if (inTx) await conn.rollback().catch(() => {});
      if (err && err.code === "ER_DUP_ENTRY") {
        // B4: neutral conflict message (does not reveal which value collided)
        return res.status(409).json({ error: "That institute code or owner username is not available." });
      }
      return next(err);
    } finally {
      conn.release();
    }
  } catch (err) {
    return next(err);
  }
});

// GET /api/workspace/data
router.get("/workspace/data", requireAuth, async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) {
      return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    }
    const instituteId = scope.instituteId;
    const role = req.session.activeRole;
    const userId = req.session.userId;

    const [announcements] = await pool.query(
      `SELECT id, target_role, title, message, created_by, created_at, updated_at
       FROM announcements
       WHERE institute_id = ?
         AND (target_role = 'ALL' OR target_role = ? OR ? IN ('OWNER', 'SUPER_ADMIN')
              OR (? = 'TEACHER' AND (target_role = 'STUDENT' OR created_by = ?)))
       ORDER BY created_at DESC LIMIT 50`,
      [instituteId, role, role, role, userId]
    );

    if (role === "OWNER" || role === "SUPER_ADMIN") {
      const [members] = await pool.query(
        `SELECT m.id AS membership_id, m.role, m.status, m.created_at AS joined_at, u.id AS user_id, u.username, u.full_name,
                u.student_code, u.status AS user_status,
                GROUP_CONCAT(DISTINCT b.name ORDER BY b.name SEPARATOR ', ') AS batch_names
         FROM memberships m
         INNER JOIN users u ON u.id = m.user_id
         LEFT JOIN batch_students bs ON bs.student_membership_id = m.id AND bs.institute_id = m.institute_id
         LEFT JOIN batches b ON b.id = bs.batch_id
         WHERE m.institute_id = ?
         GROUP BY m.id, m.role, m.status, m.created_at, u.id, u.username, u.full_name, u.student_code, u.status
         ORDER BY m.created_at DESC`,
        [instituteId]
      );
      const [batches] = await pool.query(
        `SELECT b.id, b.name, b.subject, b.schedule_text, b.teacher_membership_id, b.created_at,
                tu.full_name AS teacher_name, tu.username AS teacher_username,
                (SELECT COUNT(*) FROM batch_students bs WHERE bs.batch_id = b.id) AS student_count
         FROM batches b
         LEFT JOIN memberships tm ON tm.id = b.teacher_membership_id
         LEFT JOIN users tu ON tu.id = tm.user_id
         WHERE b.institute_id = ?
         ORDER BY b.created_at DESC`,
        [instituteId]
      );
      const [feeRows] = await pool.query(
        `SELECT ${FEE_SELECT_FIELDS}, u.username, u.full_name, u.full_name AS student_name
         FROM fees f
         INNER JOIN institutes i ON i.id = f.institute_id
         INNER JOIN memberships m ON m.id = f.student_membership_id
         INNER JOIN users u ON u.id = m.user_id
         LEFT JOIN users su ON su.id = f.submitted_by
         LEFT JOIN users pu ON pu.id = f.paid_by
         LEFT JOIN users vu ON vu.id = f.verified_by
         WHERE f.institute_id = ? ORDER BY f.created_at DESC`,
        [instituteId]
      );
      const [parentLinks] = await pool.query(
        `SELECT pcl.id AS link_id, pcl.created_at,
                pu.full_name AS parent_name, pu.username AS parent_username,
                su.full_name AS student_name, su.username AS student_username,
                pcl.student_membership_id,
                (SELECT GROUP_CONCAT(b.name ORDER BY b.name SEPARATOR ', ')
                   FROM batch_students bs INNER JOIN batches b ON b.id = bs.batch_id
                  WHERE bs.student_membership_id = pcl.student_membership_id AND bs.institute_id = pcl.institute_id) AS student_batches
         FROM parent_child_links pcl
         INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
         INNER JOIN users pu ON pu.id = pm.user_id
         INNER JOIN memberships sm ON sm.id = pcl.student_membership_id
         INNER JOIN users su ON su.id = sm.user_id
         WHERE pcl.institute_id = ?
         ORDER BY pu.full_name ASC, su.full_name ASC`,
        [instituteId]
      );
      const [batchRoster] = await pool.query(
        `SELECT bs.batch_id, bs.student_membership_id, u.username, u.full_name
         FROM batch_students bs
         INNER JOIN memberships m ON m.id = bs.student_membership_id
         INNER JOIN users u ON u.id = m.user_id
         WHERE bs.institute_id = ?
         ORDER BY u.full_name ASC`,
        [instituteId]
      );
      const [tests] = await pool.query(
        `SELECT t.id, t.title, t.test_date, t.max_marks, t.batch_id, t.created_at,
                b.name AS batch_name,
                (SELECT COUNT(*) FROM test_results tr WHERE tr.test_id = t.id) AS result_count
         FROM tests t
         LEFT JOIN batches b ON b.id = t.batch_id
         WHERE t.institute_id = ?
         ORDER BY t.test_date DESC, t.created_at DESC`,
        [instituteId]
      );
      const [enquiries] = await pool.query(
        `SELECT id, name, phone, message, status, consent, handled_at, created_at
         FROM enquiries WHERE institute_id = ? ORDER BY created_at DESC LIMIT 200`,
        [instituteId]
      );
      return res.json({
        institute: scope.institute,
        members,
        batches,
        fees: feeRows.map(mapFeeRow),
        announcements,
        parentLinks,
        batchRoster,
        tests,
        enquiries
      });
    }

    if (role === "TEACHER") {
      const tm = await getTeacherMembership(req, instituteId);
      if (!tm) return forbidden(res, "Active teacher membership not found");
      const [batches] = await pool.query(
        `SELECT b.id, b.name, b.subject, b.schedule_text, b.teacher_membership_id,
                tu.full_name AS teacher_name, tu.username AS teacher_username,
                (SELECT COUNT(*) FROM batch_students bs WHERE bs.batch_id = b.id) AS student_count,
                CASE WHEN b.teacher_membership_id = ? THEN 1 ELSE 0 END AS is_assigned
         FROM batches b
         LEFT JOIN memberships tm2 ON tm2.id = b.teacher_membership_id
         LEFT JOIN users tu ON tu.id = tm2.user_id
         WHERE b.institute_id = ? AND b.teacher_membership_id = ?
         ORDER BY b.created_at DESC`,
        [tm.id, instituteId, tm.id]
      );
      const [students] = await pool.query(
        `SELECT m.id AS membership_id, u.username, u.full_name, b.id AS batch_id, b.name AS batch_name
         FROM batch_students bs
         INNER JOIN batches b ON b.id = bs.batch_id
         INNER JOIN memberships m ON m.id = bs.student_membership_id
         INNER JOIN users u ON u.id = m.user_id
         WHERE bs.institute_id = ? AND b.teacher_membership_id = ? AND m.status = 'ACTIVE' AND u.status = 'ACTIVE' AND m.role = 'STUDENT'
         ORDER BY b.name ASC, u.full_name ASC`,
        [instituteId, tm.id]
      );
      const [tests] = await pool.query(
        `SELECT t.id, t.title, t.test_date, t.max_marks, t.batch_id, t.created_at, b.name AS batch_name,
                (SELECT COUNT(*) FROM test_results tr WHERE tr.test_id = t.id) AS result_count
         FROM tests t
         INNER JOIN batches b ON b.id = t.batch_id
         WHERE t.institute_id = ? AND b.teacher_membership_id = ?
         ORDER BY t.test_date DESC, t.created_at DESC`,
        [instituteId, tm.id]
      );
      // Teachers only receive students from batches assigned to them (not the whole institute).
      const [studentDirectory] = await pool.query(
        `SELECT DISTINCT m.id AS membership_id, u.username, u.full_name
         FROM batch_students bs
         INNER JOIN batches b ON b.id = bs.batch_id AND b.institute_id = bs.institute_id
         INNER JOIN memberships m ON m.id = bs.student_membership_id AND m.institute_id = bs.institute_id
         INNER JOIN users u ON u.id = m.user_id
         WHERE bs.institute_id = ? AND b.teacher_membership_id = ?
           AND m.role = 'STUDENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
         ORDER BY u.full_name ASC`,
        [instituteId, tm.id]
      );
      const batchRoster = students.map((s) => ({
        batch_id: s.batch_id,
        student_membership_id: s.membership_id,
        username: s.username,
        full_name: s.full_name
      }));
      return res.json({ institute: scope.institute, batches, students, studentDirectory, announcements, tests, batchRoster });
    }

    if (role === "STUDENT") {
      const [results] = await pool.query(
        `SELECT tr.marks_obtained, tr.rank_position, tr.percentile, tr.is_topper, tr.remarks,
                t.id AS test_id, t.title AS test_title, t.max_marks, t.test_date
         FROM test_results tr
         INNER JOIN tests t ON t.id = tr.test_id
         INNER JOIN memberships m ON m.id = tr.student_membership_id
         WHERE tr.institute_id = ? AND m.user_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE'
         ORDER BY t.test_date DESC, t.id DESC, tr.rank_position ASC`,
        [instituteId, userId]
      );
      const [feeRows] = await pool.query(
        `SELECT ${FEE_SELECT_FIELDS}, u.full_name AS student_name
         FROM fees f
         INNER JOIN institutes i ON i.id = f.institute_id
         INNER JOIN memberships m ON m.id = f.student_membership_id
         INNER JOIN users u ON u.id = m.user_id
         LEFT JOIN users su ON su.id = f.submitted_by
         LEFT JOIN users pu ON pu.id = f.paid_by
         LEFT JOIN users vu ON vu.id = f.verified_by
         WHERE f.institute_id = ? AND m.user_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE'
         ORDER BY f.created_at DESC`,
        [instituteId, userId]
      );
      const [attendanceRows] = await pool.query(
        `SELECT a.attendance_date AS date, a.status, a.batch_id, b.name AS batch_name, a.updated_at
           FROM attendance a
           INNER JOIN memberships m ON m.id = a.student_membership_id
           LEFT JOIN batches b ON b.id = a.batch_id
          WHERE a.institute_id = ? AND m.user_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE'
          ORDER BY a.attendance_date DESC, b.name ASC
          LIMIT 500`,
        [instituteId, userId]
      );
      const attendanceSummary = summarizeAttendance(attendanceRows);
      return res.json({
        institute: scope.institute,
        results,
        fees: feeRows.map(mapFeeRow),
        attendance: attendanceRows,
        attendanceSummary,
        announcements
      });
    }

    if (role === "PARENT") {
      const [results] = await pool.query(
        `SELECT tr.student_membership_id, tr.marks_obtained, tr.rank_position, tr.percentile, tr.is_topper, tr.remarks,
                t.id AS test_id, t.title AS test_title, t.max_marks, t.test_date, su.full_name AS student_name
         FROM parent_child_links pcl
         INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
         INNER JOIN test_results tr ON tr.student_membership_id = pcl.student_membership_id AND tr.institute_id = pcl.institute_id
         INNER JOIN tests t ON t.id = tr.test_id
         INNER JOIN memberships sm ON sm.id = tr.student_membership_id
         INNER JOIN users su ON su.id = sm.user_id
         WHERE pcl.institute_id = ? AND pm.user_id = ? AND pm.role = 'PARENT' AND pm.status = 'ACTIVE'
           AND sm.status = 'ACTIVE' AND su.status = 'ACTIVE'
         ORDER BY t.test_date DESC, t.id DESC, tr.rank_position ASC`,
        [instituteId, userId]
      );
      const [feeRows] = await pool.query(
        `SELECT ${FEE_SELECT_FIELDS}, su2.full_name AS student_name
         FROM parent_child_links pcl
         INNER JOIN institutes i ON i.id = pcl.institute_id
         INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
         INNER JOIN fees f ON f.student_membership_id = pcl.student_membership_id AND f.institute_id = pcl.institute_id
         INNER JOIN memberships sm ON sm.id = f.student_membership_id
         INNER JOIN users su2 ON su2.id = sm.user_id
         LEFT JOIN users su ON su.id = f.submitted_by
         LEFT JOIN users pu ON pu.id = f.paid_by
         LEFT JOIN users vu ON vu.id = f.verified_by
         WHERE pcl.institute_id = ? AND pm.user_id = ? AND pm.role = 'PARENT' AND pm.status = 'ACTIVE'
           AND sm.status = 'ACTIVE' AND su2.status = 'ACTIVE'
         ORDER BY f.created_at DESC`,
        [instituteId, userId]
      );
      const [parentLinks] = await pool.query(
        `SELECT pcl.id AS link_id, pcl.student_membership_id, su.full_name AS student_name, su.username AS student_username,
                (SELECT GROUP_CONCAT(b.name ORDER BY b.name SEPARATOR ', ')
                   FROM batch_students bs INNER JOIN batches b ON b.id = bs.batch_id
                  WHERE bs.student_membership_id = pcl.student_membership_id AND bs.institute_id = pcl.institute_id) AS batch_names
         FROM parent_child_links pcl
         INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
         INNER JOIN memberships sm ON sm.id = pcl.student_membership_id
         INNER JOIN users su ON su.id = sm.user_id
         WHERE pcl.institute_id = ? AND pm.user_id = ? AND pm.role = 'PARENT' AND pm.status = 'ACTIVE'
           AND sm.status = 'ACTIVE' AND su.status = 'ACTIVE'
         ORDER BY su.full_name ASC`,
        [instituteId, userId]
      );
      const [attendanceRows] = await pool.query(
        `SELECT a.student_membership_id, a.attendance_date AS date, a.status, a.batch_id,
                b.name AS batch_name, su.full_name AS student_name, a.updated_at
           FROM parent_child_links pcl
           INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
           INNER JOIN attendance a ON a.student_membership_id = pcl.student_membership_id
                                  AND a.institute_id = pcl.institute_id
           LEFT JOIN batches b ON b.id = a.batch_id
           INNER JOIN memberships sm2 ON sm2.id = a.student_membership_id
           INNER JOIN users su ON su.id = sm2.user_id
          WHERE pcl.institute_id = ? AND pm.user_id = ? AND pm.role = 'PARENT' AND pm.status = 'ACTIVE'
            AND sm2.status = 'ACTIVE' AND su.status = 'ACTIVE'
          ORDER BY a.attendance_date DESC, su.full_name ASC
          LIMIT 1000`,
        [instituteId, userId]
      );
      // Rename the child name column so it does not clash with submitted_by name.
      const fees = feeRows.map((row) => ({ ...mapFeeRow(row), student_name: row.student_name }));
      return res.json({
        institute: scope.institute,
        results,
        fees,
        attendance: attendanceRows,
        announcements,
        parentLinks
      });
    }

    return forbidden(res, "Unsupported role");
  } catch (err) {
    return next(err);
  }
});

// POST /api/members (OWNER / SUPER_ADMIN)
router.post("/members", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const fullName = cleanText(req.body?.fullName, 120);
    const username = normalizeUsername(req.body?.username);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const role = cleanText(req.body?.role, 20).toUpperCase();
    const batchId = cleanText(req.body?.batchId, 64);

    if (!fullName || !["TEACHER", "PARENT", "STUDENT"].includes(role)) {
      return badRequest(res, "Valid full name and role (TEACHER, PARENT, STUDENT) are required");
    }
    if (!isValidUsername(username)) {
      return badRequest(res, "Username must be 3-64 chars (lowercase letters, digits, ., _, -)");
    }
    const strength = validatePasswordStrength(password, username);
    if (!strength.ok) return badRequest(res, strength.message);

    if (role === "STUDENT") {
      const [[batchCountRow]] = await pool.query(`SELECT COUNT(*) AS total FROM batches WHERE institute_id = ?`, [instituteId]);
      if (!batchCountRow || Number(batchCountRow.total) === 0) {
        return badRequest(res, "Please create at least one batch before adding a student.");
      }
      if (!batchId) return badRequest(res, "Please select an existing batch for this student.");
    }

    let passwordHash;
    try { passwordHash = await hashPassword(password); } catch { return res.status(500).json({ error: "Could not process password" }); }

    const conn = await pool.getConnection();
    let inTx = false;
    try {
      const userId = generateId("usr");
      const memId = `${instituteId}_${userId}_${role}`;
      const studentCode = role === "STUDENT" ? `STU${generateId("x").slice(2, 10).toUpperCase()}` : null;

      await conn.beginTransaction();
      inTx = true;

      if (role === "STUDENT") {
        const [[batch]] = await conn.query(`SELECT id FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`, [batchId, instituteId]);
        if (!batch) {
          await conn.rollback(); inTx = false;
          return notFound(res, "Selected batch not found in this institute");
        }
      }

      await conn.query(
        `INSERT INTO users (id, username, password_hash, student_code, full_name, is_super_admin, status, must_change_password)
         VALUES (?, ?, ?, ?, ?, FALSE, 'ACTIVE', TRUE)`,
        [userId, username, passwordHash, studentCode, fullName]
      );
      await conn.query(
        `INSERT INTO memberships (id, institute_id, user_id, role, status) VALUES (?, ?, ?, ?, 'ACTIVE')`,
        [memId, instituteId, userId, role]
      );
      if (role === "STUDENT") {
        const linkId = `${batchId}__${memId}`;
        await conn.query(
          `INSERT INTO batch_students (id, institute_id, batch_id, student_membership_id) VALUES (?, ?, ?, ?)`,
          [linkId, instituteId, batchId, memId]
        );
      }
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "MEMBER_CREATE",
        entityType: "membership",
        entityId: memId,
        details: { role, username }
      });

      await conn.commit();
      inTx = false;
      return res.status(201).json({ ok: true, userId, membershipId: memId, batchId: role === "STUDENT" ? batchId : null, studentCode });
    } catch (err) {
      if (inTx) await conn.rollback().catch(() => {});
      if (err && err.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "That username is not available." });
      return next(err);
    } finally {
      conn.release();
    }
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/members/:membershipId/status (OWNER / SUPER_ADMIN) - revoke / reactivate a membership (H5)
router.patch("/members/:membershipId/status", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const membershipId = cleanText(req.params?.membershipId, 128);
    const status = cleanText(req.body?.status, 12).toUpperCase();
    if (!["ACTIVE", "REVOKED"].includes(status)) return badRequest(res, "status must be ACTIVE or REVOKED");

    await withTransaction(async (conn) => {
      const [[member]] = await conn.query(
        `SELECT id, user_id, role, status FROM memberships WHERE id = ? AND institute_id = ? LIMIT 1 FOR UPDATE`,
        [membershipId, instituteId]
      );
      if (!member) { const e = new Error("Membership not found"); e.status = 404; throw e; }
      if (member.role === "OWNER") { const e = new Error("Owner membership cannot be revoked here"); e.status = 400; throw e; }
      await conn.query(`UPDATE memberships SET status = ?, updated_at = NOW() WHERE id = ?`, [status, membershipId]);
      if (status === "REVOKED") {
        await conn.query(
          `DELETE FROM sessions WHERE user_id = ? AND active_institute_id = ? AND active_role = ?`,
          [member.user_id, instituteId, member.role]
        );
      }
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: status === "REVOKED" ? "MEMBER_REVOKE" : "MEMBER_REACTIVATE",
        entityType: "membership",
        entityId: membershipId,
        details: { role: member.role }
      });
    });
    return res.json({ ok: true, membershipId, status });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// POST /api/users/:userId/reset-password (OWNER for non-owner members in own institute, or SUPER_ADMIN)
// Generates a one-time temporary password; the user must change it on next login (H1).
router.post("/users/:userId/reset-password", requireAuth, async (req, res, next) => {
  try {
    const targetUserId = cleanText(req.params?.userId, 64);
    if (!targetUserId) return badRequest(res, "userId is required");

    let instituteId = null;
    if (req.session.activeRole === "SUPER_ADMIN") {
      const [[target]] = await pool.query(`SELECT id, username, is_super_admin FROM users WHERE id = ? LIMIT 1`, [targetUserId]);
      if (!target) return notFound(res, "User not found");
      if (target.is_super_admin) return forbidden(res, "Super admin passwords can only be changed by the account owner");
      instituteId = req.body?.instituteId ? cleanText(req.body.instituteId, 64) : null;
    } else if (req.session.activeRole === "OWNER") {
      const scope = await resolveScopedInstitute(req);
      if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
      instituteId = scope.instituteId;
      const [[targetUser]] = await pool.query(`SELECT id, is_super_admin FROM users WHERE id = ? LIMIT 1`, [targetUserId]);
      if (!targetUser) return notFound(res, "User not found");
      if (targetUser.is_super_admin) return forbidden(res, "Super admin passwords can only be changed by the account owner");
      const [targetMemberships] = await pool.query(
        `SELECT institute_id, role FROM memberships WHERE user_id = ?`,
        [targetUserId]
      );
      const inInstitute = targetMemberships.filter((m) => m.institute_id === instituteId);
      if (!inInstitute.length) return notFound(res, "Member not found in this institute");
      if (inInstitute.some((m) => m.role === "OWNER")) return forbidden(res, "Use Change Password to update your own password");
      // Do not let an owner reset an account that also belongs to another workspace/institute:
      // the temporary password could otherwise be used to switch into that account's other
      // role (for example OWNER of a different institute).
      if (targetMemberships.some((m) => m.institute_id !== instituteId)) {
        return forbidden(res, "This account also belongs to another workspace; ask a platform administrator to reset it");
      }
    } else {
      return forbidden(res, "Insufficient permissions");
    }

    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);

    await withTransaction(async (conn) => {
      const [result] = await conn.query(
        `UPDATE users SET password_hash = ?, must_change_password = TRUE, password_changed_at = NULL WHERE id = ?`,
        [passwordHash, targetUserId]
      );
      if (!result || result.affectedRows === 0) { const e = new Error("User not found"); e.status = 404; throw e; }
      await conn.query(`DELETE FROM sessions WHERE user_id = ?`, [targetUserId]);
      // Invalidate any outstanding self-service reset tokens for this user.
      await conn.query(`UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL`, [targetUserId]);
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "PASSWORD_RESET_BY_ADMIN",
        entityType: "user",
        entityId: targetUserId
      });
    });

    return res.json({ ok: true, userId: targetUserId, temporaryPassword });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// PATCH /api/users/:userId/status (SUPER_ADMIN) - block / unblock a user account (H5)
router.patch("/users/:userId/status", requireAuth, requireRoles("SUPER_ADMIN"), async (req, res, next) => {
  try {
    const targetUserId = cleanText(req.params?.userId, 64);
    const status = cleanText(req.body?.status, 12).toUpperCase();
    if (!["ACTIVE", "BLOCKED"].includes(status)) return badRequest(res, "status must be ACTIVE or BLOCKED");
    if (targetUserId === req.session.userId) return badRequest(res, "You cannot change the status of your own account");
    const [[target]] = await pool.query(`SELECT id, is_super_admin FROM users WHERE id = ? LIMIT 1`, [targetUserId]);
    if (!target) return notFound(res, "User not found");
    if (target.is_super_admin) return badRequest(res, "Super admin accounts cannot be blocked here");
    await withTransaction(async (conn) => {
      await conn.query(`UPDATE users SET status = ?, updated_at = NOW() WHERE id = ?`, [status, targetUserId]);
      if (status === "BLOCKED") await conn.query(`DELETE FROM sessions WHERE user_id = ?`, [targetUserId]);
      await writeAudit(conn, {
        instituteId: req.body?.instituteId ? cleanText(req.body.instituteId, 64) : null,
        actorUserId: req.session.userId,
        action: status === "BLOCKED" ? "USER_BLOCK" : "USER_UNBLOCK",
        entityType: "user",
        entityId: targetUserId
      });
    });
    return res.json({ ok: true, userId: targetUserId, status });
  } catch (err) {
    return next(err);
  }
});

// POST /api/parents/link-child (OWNER / SUPER_ADMIN) - idempotent
router.post("/parents/link-child", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const parentUsername = normalizeUsername(req.body?.parentUsername);
    const studentUsername = normalizeUsername(req.body?.studentUsername);
    if (!isValidUsername(parentUsername) || !isValidUsername(studentUsername)) {
      return badRequest(res, "Valid parentUsername and studentUsername are required");
    }

    const [[parent]] = await pool.query(
      `SELECT m.id FROM memberships m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.institute_id = ? AND u.username = ? AND m.role = 'PARENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
       LIMIT 1`,
      [instituteId, parentUsername]
    );
    const [[student]] = await pool.query(
      `SELECT m.id FROM memberships m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.institute_id = ? AND u.username = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
       LIMIT 1`,
      [instituteId, studentUsername]
    );

    if (!parent || !student) return notFound(res, "Active parent or student not found in this institute");

    const linkId = `${parent.id}__${student.id}`;
    let alreadyLinked = false;
    try {
      const [linkRes] = await pool.query(
        `INSERT INTO parent_child_links (id, institute_id, parent_membership_id, student_membership_id, created_by) VALUES (?, ?, ?, ?, ?)`,
        [linkId, instituteId, parent.id, student.id, req.session.userId]
      );
      alreadyLinked = !(linkRes && linkRes.affectedRows > 0);
    } catch (err) {
      if (err && err.code === "ER_DUP_ENTRY") alreadyLinked = true;
      else throw err;
    }
    if (!alreadyLinked) {
      await writeAudit(pool, {
        instituteId,
        actorUserId: req.session.userId,
        action: "PARENT_LINK_CREATE",
        entityType: "parent_child_link",
        entityId: linkId
      });
    }
    return res.status(alreadyLinked ? 200 : 201).json({ ok: true, linkId, alreadyLinked });
  } catch (err) {
    return next(err);
  }
});

// POST /api/parents/unlink-child (OWNER / SUPER_ADMIN) - audited unlink (H2)
router.post("/parents/unlink-child", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const parentUsername = normalizeUsername(req.body?.parentUsername);
    const studentUsername = normalizeUsername(req.body?.studentUsername);
    if (!isValidUsername(parentUsername) || !isValidUsername(studentUsername)) {
      return badRequest(res, "Valid parentUsername and studentUsername are required");
    }
    const [r] = await pool.query(
      `DELETE pcl FROM parent_child_links pcl
       INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
       INNER JOIN users pu ON pu.id = pm.user_id
       INNER JOIN memberships sm ON sm.id = pcl.student_membership_id
       INNER JOIN users su ON su.id = sm.user_id
       WHERE pcl.institute_id = ? AND pu.username = ? AND su.username = ?`,
      [instituteId, parentUsername, studentUsername]
    );
    const removed = Boolean(r && r.affectedRows > 0);
    if (removed) {
      await writeAudit(pool, {
        instituteId,
        actorUserId: req.session.userId,
        action: "PARENT_LINK_REMOVE",
        entityType: "parent_child_link",
        details: { parentUsername, studentUsername }
      });
    }
    return res.json({ ok: true, removed });
  } catch (err) {
    return next(err);
  }
});

// POST /api/batches (OWNER / TEACHER / SUPER_ADMIN)
router.post("/batches", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const name = cleanText(req.body?.name, 120);
    const subject = cleanText(req.body?.subject, 80);
    const scheduleText = cleanText(req.body?.scheduleText, 120) || null;
    if (!name || !subject) return badRequest(res, "Batch name and subject are required");

    let teacherMembershipId = null;
    if (req.session.activeRole === "TEACHER") {
      const tm = await getTeacherMembership(req, instituteId);
      if (!tm) return forbidden(res, "Active teacher membership not found");
      teacherMembershipId = tm.id;
    } else {
      const teacherRef = cleanText(req.body?.teacherMembershipId || req.body?.teacherUsername, 128);
      if (teacherRef) {
        const [[teacher]] = await pool.query(
          `SELECT m.id FROM memberships m
           INNER JOIN users u ON u.id = m.user_id
           WHERE m.institute_id = ? AND m.role = 'TEACHER' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
             AND (m.id = ? OR u.username = ?)
           LIMIT 1`,
          [instituteId, teacherRef, teacherRef]
        );
        if (!teacher) return notFound(res, "Active teacher not found in this institute");
        teacherMembershipId = teacher.id;
      }
    }

    const batchId = generateId("bat");
    await pool.query(
      `INSERT INTO batches (id, institute_id, name, subject, schedule_text, teacher_membership_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [batchId, instituteId, name, subject, scheduleText, teacherMembershipId, req.session.userId]
    );
    return res.status(201).json({ ok: true, batchId, teacherMembershipId });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/batches/:batchId/assign-teacher (OWNER / SUPER_ADMIN)
router.patch("/batches/:batchId/assign-teacher", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const batchId = cleanText(req.params?.batchId, 64);
    const teacherRef = cleanText(req.body?.teacherMembershipId || req.body?.teacherUsername, 128);

    const [[batch]] = await pool.query(`SELECT id FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`, [batchId, instituteId]);
    if (!batch) return notFound(res, "Batch not found in this institute");

    let teacherMembershipId = null;
    if (teacherRef) {
      const [[teacher]] = await pool.query(
        `SELECT m.id FROM memberships m
         INNER JOIN users u ON u.id = m.user_id
         WHERE m.institute_id = ? AND m.role = 'TEACHER' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
           AND (m.id = ? OR u.username = ?)
         LIMIT 1`,
        [instituteId, teacherRef, teacherRef]
      );
      if (!teacher) return notFound(res, "Active teacher not found in this institute");
      teacherMembershipId = teacher.id;
    }

    await pool.query(`UPDATE batches SET teacher_membership_id = ? WHERE id = ? AND institute_id = ?`, [teacherMembershipId, batchId, instituteId]);
    return res.json({ ok: true, batchId, teacherMembershipId });
  } catch (err) {
    return next(err);
  }
});

// POST /api/batches/:batchId/students (OWNER / SUPER_ADMIN) - add student to batch roster (H4)
// Roster changes are owner-only so a teacher cannot pull arbitrary institute students into
// their batch and publish marks for them.
router.post("/batches/:batchId/students", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const batchId = cleanText(req.params?.batchId, 64);
    const studentRef = cleanText(req.body?.studentId || req.body?.studentUsername, 128);

    if (!batchId || !studentRef) return badRequest(res, "batchId and studentUsername are required");

    const [[batch]] = await pool.query(`SELECT id, teacher_membership_id FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`, [batchId, instituteId]);
    if (!batch) return notFound(res, "Batch not found in this institute");
    if (!(await teacherOwnsBatch(req, instituteId, batchId))) {
      return forbidden(res, "Teachers can only add students to their assigned batches");
    }

    const [[student]] = await pool.query(
      `SELECT m.id FROM memberships m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.institute_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
         AND (u.username = ? OR u.id = ? OR m.id = ?)
       LIMIT 1`,
      [instituteId, studentRef, studentRef, studentRef]
    );
    if (!student) return notFound(res, "Active student not found in this institute");

    const linkId = `${batch.id}__${student.id}`;
    let alreadyAssigned = false;
    try {
      const [resInsert] = await pool.query(
        `INSERT INTO batch_students (id, institute_id, batch_id, student_membership_id, created_by) VALUES (?, ?, ?, ?, ?)`,
        [linkId, instituteId, batch.id, student.id, req.session.userId]
      );
      alreadyAssigned = !(resInsert && resInsert.affectedRows > 0);
    } catch (err) {
      if (err && err.code === "ER_DUP_ENTRY") alreadyAssigned = true;
      else throw err;
    }
    if (!alreadyAssigned) {
      await writeAudit(pool, {
        instituteId,
        actorUserId: req.session.userId,
        action: "BATCH_ROSTER_ADD",
        entityType: "batch",
        entityId: batch.id,
        details: { studentMembershipId: student.id }
      });
    }
    return res.status(alreadyAssigned ? 200 : 201).json({ ok: true, batchId: batch.id, studentMembershipId: student.id, alreadyAssigned });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/batches/:batchId/students/:studentMembershipId (OWNER / SUPER_ADMIN) - remove from roster (H4)
router.delete("/batches/:batchId/students/:studentMembershipId", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const batchId = cleanText(req.params?.batchId, 64);
    const studentMembershipId = cleanText(req.params?.studentMembershipId, 128);

    const [[batch]] = await pool.query(`SELECT id FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`, [batchId, instituteId]);
    if (!batch) return notFound(res, "Batch not found in this institute");
    if (!(await teacherOwnsBatch(req, instituteId, batchId))) {
      return forbidden(res, "Teachers can only remove students from their assigned batches");
    }
    const [result] = await pool.query(
      `DELETE FROM batch_students WHERE institute_id = ? AND batch_id = ? AND student_membership_id = ?`,
      [instituteId, batchId, studentMembershipId]
    );
    const removed = Boolean(result && result.affectedRows > 0);
    if (removed) {
      await writeAudit(pool, {
        instituteId,
        actorUserId: req.session.userId,
        action: "BATCH_ROSTER_REMOVE",
        entityType: "batch",
        entityId: batchId,
        details: { studentMembershipId }
      });
    }
    return res.json({ ok: true, removed });
  } catch (err) {
    return next(err);
  }
});

/* ---------------------------------------------------------------- attendance */

// Batch roster joined with the marks already saved for one date.
async function loadAttendanceRoster(instituteId, batchId, date) {
  const [roster] = await pool.query(
    `SELECT bs.student_membership_id, u.username, u.full_name
       FROM batch_students bs
       INNER JOIN memberships m ON m.id = bs.student_membership_id
       INNER JOIN users u ON u.id = m.user_id
      WHERE bs.institute_id = ? AND bs.batch_id = ?
        AND m.status = 'ACTIVE' AND u.status = 'ACTIVE' AND m.role = 'STUDENT'
      ORDER BY u.full_name ASC`,
    [instituteId, batchId]
  );
  const [marks] = await pool.query(
    `SELECT student_membership_id, status, updated_at
       FROM attendance
      WHERE institute_id = ? AND batch_id = ? AND attendance_date = ?`,
    [instituteId, batchId, date]
  );
  const byStudent = new Map(marks.map((m) => [m.student_membership_id, m]));
  return roster.map((s) => {
    const mark = byStudent.get(s.student_membership_id);
    return {
      studentMembershipId: s.student_membership_id,
      username: s.username,
      fullName: s.full_name,
      status: mark ? mark.status : null,
      updatedAt: mark ? mark.updated_at : null
    };
  });
}

// GET /api/batches/:batchId/attendance?date=YYYY-MM-DD (OWNER / TEACHER / SUPER_ADMIN)
router.get("/batches/:batchId/attendance", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const batchId = cleanText(req.params?.batchId, 64);
    if (!batchId) return badRequest(res, "batchId is required");
    const date = isValidIsoDate(req.query?.date) ? req.query.date : todayIsoDate();

    const [[batch]] = await pool.query(
      `SELECT id, name FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`,
      [batchId, instituteId]
    );
    if (!batch) return notFound(res, "Batch not found in this institute");
    if (!(await teacherOwnsBatch(req, instituteId, batchId))) {
      return forbidden(res, "Teachers can only view attendance for their assigned batches");
    }
    const roster = await loadAttendanceRoster(instituteId, batchId, date);
    const summary = summarizeAttendance(roster.map((r) => ({ status: r.status })));
    return res.json({ date, batch: { id: batch.id, name: batch.name }, roster, summary });
  } catch (err) {
    return next(err);
  }
});

// POST /api/batches/:batchId/attendance
// body: { date?: YYYY-MM-DD, records: [{ studentMembershipId, status: P|L|A|PRESENT|LATE|ABSENT }] }
router.post("/batches/:batchId/attendance", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const batchId = cleanText(req.params?.batchId, 64);
    if (!batchId) return badRequest(res, "batchId is required");

    const date = isValidIsoDate(req.body?.date) ? req.body.date : todayIsoDate();
    const rawRecords = Array.isArray(req.body?.records) ? req.body.records : null;
    if (!rawRecords) return badRequest(res, "records array is required");
    if (rawRecords.length === 0) return badRequest(res, "Add attendance for at least one student");
    if (rawRecords.length > 500) return badRequest(res, "At most 500 students can be marked at once");

    const [[batch]] = await pool.query(
      `SELECT id, name FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`,
      [batchId, instituteId]
    );
    if (!batch) return notFound(res, "Batch not found in this institute");
    if (!(await teacherOwnsBatch(req, instituteId, batchId))) {
      return forbidden(res, "Teachers can only mark attendance for their assigned batches");
    }

    // Normalise and de-duplicate marks (last submission for a student wins).
    const marks = new Map();
    for (const item of rawRecords) {
      const studentMembershipId = cleanText(item?.studentMembershipId, 128);
      const status = normalizeAttendanceStatus(item?.status);
      if (!studentMembershipId || !status) {
        return badRequest(res, "Each record needs a valid studentMembershipId and status (P, L or A)");
      }
      marks.set(studentMembershipId, status);
    }

    const roster = await loadAttendanceRoster(instituteId, batchId, date);
    const rosterIds = new Set(roster.map((r) => r.studentMembershipId));
    for (const studentMembershipId of marks.keys()) {
      if (!rosterIds.has(studentMembershipId)) {
        return badRequest(res, "One or more students are not enrolled in this batch");
      }
    }

    const saved = await withTransaction(async (conn) => {
      let count = 0;
      for (const [studentMembershipId, status] of marks.entries()) {
        const id = `att_${batchId}_${date}_${studentMembershipId}`;
        await conn.query(
          `INSERT INTO attendance (id, institute_id, batch_id, student_membership_id, attendance_date, status, marked_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             status = ?,
             marked_by = ?,
             updated_at = NOW()`,
          [id, instituteId, batchId, studentMembershipId, date, status, req.session.userId, status, req.session.userId]
        );
        count += 1;
      }
      const summary = summarizeAttendance([...marks.values()].map((status) => ({ status })));
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "ATTENDANCE_MARK",
        entityType: "attendance",
        entityId: `${batchId}_${date}`,
        details: { batchId, date, count, ...summary }
      });
      return { count, summary };
    });

    const freshRoster = await loadAttendanceRoster(instituteId, batchId, date);
    return res.status(200).json({ ok: true, date, saved: saved.count, summary: saved.summary, roster: freshRoster });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/institutes/:instituteId/settings (OWNER / SUPER_ADMIN) - H3
router.patch("/institutes/:instituteId/settings", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const instituteId = cleanText(req.params?.instituteId, 64);
    if (!instituteId) return badRequest(res, "instituteId is required");
    if (req.session.activeRole !== "SUPER_ADMIN" && instituteId !== String(req.session.activeInstituteId)) {
      return forbidden(res, "Forbidden: invalid institute scope");
    }
    const [[existing]] = await pool.query(`SELECT id FROM institutes WHERE id = ? LIMIT 1`, [instituteId]);
    if (!existing) return notFound(res, "Institute not found");

    const body = req.body || {};
    const sets = [];
    const params = [];
    const changed = {};

    if (Object.prototype.hasOwnProperty.call(body, "name")) {
      const name = cleanText(body.name, 120);
      if (!name) return badRequest(res, "Institute name cannot be empty");
      sets.push("name = ?"); params.push(name); changed.name = name;
    }
    if (Object.prototype.hasOwnProperty.call(body, "upiVpa")) {
      const raw = body.upiVpa === null || body.upiVpa === undefined ? "" : cleanText(body.upiVpa, 120);
      if (raw && !isValidUpiVpa(raw)) return badRequest(res, "Invalid UPI VPA format (example: institute@upi)");
      sets.push("upi_vpa = ?"); params.push(raw || null); changed.upiVpa = raw || null;
    }
    if (Object.prototype.hasOwnProperty.call(body, "timezone")) {
      const tz = cleanText(body.timezone, 64);
      if (!isValidTimeZone(tz)) {
        return badRequest(res, "Invalid timezone (example: Asia/Kolkata)");
      }
      sets.push("timezone = ?"); params.push(tz); changed.timezone = tz;
    }
    if (Object.prototype.hasOwnProperty.call(body, "brandColor")) {
      const raw = body.brandColor === null || body.brandColor === undefined ? "" : cleanText(body.brandColor, 16);
      if (raw && !/^#[0-9a-fA-F]{6}$/.test(raw)) return badRequest(res, "brandColor must be a hex colour like #6558df");
      sets.push("brand_color = ?"); params.push(raw || null); changed.brandColor = raw || null;
    }
    if (!sets.length) return badRequest(res, "No settings provided to update");

    params.push(instituteId);
    await pool.query(`UPDATE institutes SET ${sets.join(", ")}, updated_at = NOW() WHERE id = ?`, params);
    await writeAudit(pool, {
      instituteId,
      actorUserId: req.session.userId,
      action: "INSTITUTE_SETTINGS_UPDATE",
      entityType: "institute",
      entityId: instituteId,
      details: changed
    });
    const [[institute]] = await pool.query(
      `SELECT id, institute_code, name, upi_vpa, timezone, brand_color, status FROM institutes WHERE id = ? LIMIT 1`,
      [instituteId]
    );
    return res.json({ ok: true, institute });
  } catch (err) {
    return next(err);
  }
});

// ---- Fees (D1/D2/D4): PENDING -> PENDING_VERIFICATION -> PAID / REJECTED, plus
// partial payments, waive, void, edit and offline payment recording. ----

function parseScreenshot(val) {
  if (val === undefined || val === null || val === "") return { ok: true, value: null };
  if (typeof val !== "string" || val.length > 200000) return { ok: false, value: null };
  if (!/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(val)) return { ok: false, value: null };
  return { ok: true, value: val };
}

function feeOutstanding(fee) {
  return Math.max(0, round2(Number(fee.amount_due) - Number(fee.amount_paid ?? 0) - Number(fee.amount_waived ?? 0)));
}

// POST /api/fees (OWNER / SUPER_ADMIN) - create a fee demand
router.post("/fees", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const studentRef = cleanText(req.body?.studentId, 128);
    const title = cleanText(req.body?.title, 160);
    const period = optionalText(req.body?.period, 40);
    const dueDateRaw = req.body?.dueDate;
    if (dueDateRaw !== undefined && dueDateRaw !== null && typeof dueDateRaw !== "string") {
      return badRequest(res, "dueDate must be a valid date in YYYY-MM-DD format");
    }
    const dueDate = dueDateRaw === undefined || dueDateRaw === null || dueDateRaw === "" ? null : dueDateRaw.trim();
    const amountParsed = parseMoney(req.body?.amountDue, { min: 1, max: 1000000 });

    if (!studentRef || !title || !amountParsed.ok) {
      return badRequest(res, "Valid studentId, title, and amountDue (1 to 1000000, up to 2 decimals) are required");
    }
    if (dueDate !== null && !isValidIsoDate(dueDate)) {
      return badRequest(res, "dueDate must be a valid date in YYYY-MM-DD format");
    }

    const [[student]] = await pool.query(
      `SELECT m.id FROM memberships m INNER JOIN users u ON u.id = m.user_id
       WHERE m.institute_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
         AND (u.username = ? OR u.id = ? OR m.id = ?)
       LIMIT 1`,
      [instituteId, studentRef, studentRef, studentRef]
    );
    if (!student) return notFound(res, "Active student not found in this institute");

    const feeId = generateId("fee");
    const paymentRef = generatePaymentReference();
    await pool.query(
      `INSERT INTO fees (id, institute_id, student_membership_id, title, period, due_date, amount_due, status, payment_ref, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
      [feeId, instituteId, student.id, title, period || "", dueDate, amountParsed.value, paymentRef, req.session.userId]
    );
    return res.status(201).json({ ok: true, feeId, amountDue: amountParsed.value, paymentRef });
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "A fee with this title and period already exists for this student." });
    }
    return next(err);
  }
});

// GET /api/fees/:feeId/screenshot (OWNER / SUPER_ADMIN, or linked PARENT / owning STUDENT)
// Fetches the UPI payment proof on demand; workspace/data never bulk-exposes base64 screenshots.
router.get("/fees/:feeId/screenshot", requireAuth, requireRoles("OWNER", "SUPER_ADMIN", "PARENT", "STUDENT"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const feeId = cleanText(req.params?.feeId, 64);
    const [[fee]] = await pool.query(
      `SELECT f.id, f.status, f.student_membership_id, f.payment_screenshot, m.user_id AS student_user_id
       FROM fees f
       INNER JOIN memberships m ON m.id = f.student_membership_id
       WHERE f.id = ? AND f.institute_id = ? LIMIT 1`,
      [feeId, scope.instituteId]
    );
    if (!fee) return notFound(res, "Fee record not found");
    const role = req.session.activeRole;
    if (role === "PARENT") {
      const [[link]] = await pool.query(
        `SELECT pcl.id FROM parent_child_links pcl
         INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
         WHERE pcl.institute_id = ? AND pcl.student_membership_id = ? AND pm.user_id = ?
           AND pm.role = 'PARENT' AND pm.status = 'ACTIVE' LIMIT 1`,
        [scope.instituteId, fee.student_membership_id, req.session.userId]
      );
      if (!link) return forbidden(res, "Forbidden: fee does not belong to linked child");
    } else if (role === "STUDENT" && fee.student_user_id !== req.session.userId) {
      return forbidden(res, "Forbidden: fee does not belong to this student");
    }
    if (!fee.payment_screenshot) return notFound(res, "No payment screenshot available");
    return res.json({ ok: true, feeId, status: fee.status, paymentScreenshot: fee.payment_screenshot });
  } catch (err) {
    return next(err);
  }
});

// POST /api/fees/pay-upi (PARENT linked to student, OWNER, SUPER_ADMIN)
// Submits a UPI payment claim for verification. Never marks a fee PAID directly.
router.post("/fees/pay-upi", requireAuth, requireRoles("PARENT", "OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const feeId = cleanText(req.body?.feeId, 64);
    const upiRef = normalizeUpiRef(req.body?.upiRef);
    if (!feeId || !isValidUpiRef(upiRef)) {
      return badRequest(res, "Valid feeId and UPI Ref (4-64 chars: letters, digits, /, -, _) are required");
    }
    const shot = parseScreenshot(req.body?.paymentScreenshot);
    if (!shot.ok) return badRequest(res, "Screenshot must be a PNG, JPG or WEBP image under 150 KB.");
    if (!scope.institute.upi_vpa) {
      return badRequest(res, "This institute has not configured a UPI ID yet. Please contact the institute office.");
    }

    const [[fee]] = await pool.query(
      `SELECT id, institute_id, student_membership_id, status FROM fees WHERE id = ? AND institute_id = ? LIMIT 1`,
      [feeId, instituteId]
    );
    if (!fee) return notFound(res, "Fee record not found");

    if (req.session.activeRole === "PARENT") {
      const [[link]] = await pool.query(
        `SELECT pcl.id FROM parent_child_links pcl
         INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
         WHERE pcl.institute_id = ? AND pcl.student_membership_id = ? AND pm.user_id = ? AND pm.role = 'PARENT' AND pm.status = 'ACTIVE'
         LIMIT 1`,
        [instituteId, fee.student_membership_id, req.session.userId]
      );
      if (!link) return forbidden(res, "Forbidden: fee does not belong to linked child");
    }

    // Check across ALL fees including this one: after a PARTIAL verification the fee keeps
    // its upi_ref, so resubmitting the same UTR on the same fee must conflict (anti-replay).
    const [[dup]] = await pool.query(`SELECT id FROM fees WHERE upi_ref = ? LIMIT 1`, [upiRef]);
    // Also check submitted/rejected/recorded history in audit_logs: a rejected claim clears
    // fees.upi_ref and a later claim overwrites it, so the history is what keeps an already
    // used UTR permanently burned.
    const [[priorClaim]] = await pool.query(
      `SELECT id FROM audit_logs
       WHERE action IN ('FEE_UPI_CLAIM_SUBMIT', 'FEE_PAYMENT_RECORD')
         AND (UPPER(JSON_UNQUOTE(JSON_EXTRACT(details, '$.upiRef'))) = UPPER(?)
           OR UPPER(JSON_UNQUOTE(JSON_EXTRACT(details, '$.reference'))) = UPPER(?))
       LIMIT 1`,
      [upiRef, upiRef]
    );
    if (dup || priorClaim) {
      return res.status(409).json({ error: "This UPI reference has already been used. Please verify the reference." });
    }

    const [updateResult] = await pool.query(
      `UPDATE fees
       SET status = 'PENDING_VERIFICATION',
           upi_ref = ?,
           claimed_amount = ROUND(amount_due - amount_paid - amount_waived, 2),
           paid_by = ?,
           submitted_by = ?,
           submitted_at = NOW(),
           payment_screenshot = ?,
           verification_note = NULL,
           verified_by = NULL,
           verified_at = NULL,
           updated_at = NOW()
       WHERE id = ? AND institute_id = ?
         AND status IN ('PENDING', 'REJECTED', 'PARTIAL')
         AND (amount_due - amount_paid - amount_waived) > 0`,
      [upiRef, req.session.userId, req.session.userId, shot.value, feeId, instituteId]
    );
    if (!updateResult || updateResult.affectedRows === 0) {
      return res.status(409).json({ error: "This fee is not awaiting payment or is already under verification." });
    }
    await writeAudit(pool, {
      instituteId,
      actorUserId: req.session.userId,
      action: "FEE_UPI_CLAIM_SUBMIT",
      entityType: "fee",
      entityId: feeId,
      details: { upiRef }
    });
    return res.status(202).json({ ok: true, feeId, status: "PENDING_VERIFICATION", upiRef });
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "This UPI reference was already used for another fee." });
    }
    return next(err);
  }
});

// POST /api/fees/:feeId/verify-payment (OWNER / SUPER_ADMIN) - PENDING_VERIFICATION -> PAID / PARTIAL
router.post("/fees/:feeId/verify-payment", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const feeId = cleanText(req.params?.feeId, 64);

    const result = await withTransaction(async (conn) => {
      const [[fee]] = await conn.query(
        `SELECT id, amount_due, amount_paid, amount_waived, status, claimed_amount, upi_ref, paid_by
         FROM fees WHERE id = ? AND institute_id = ? FOR UPDATE`,
        [feeId, instituteId]
      );
      if (!fee) { const e = new Error("Fee record not found"); e.status = 404; throw e; }
      if (fee.status !== "PENDING_VERIFICATION") {
        const e = new Error(`Fee is not awaiting verification (current status: ${fee.status})`);
        e.status = 409;
        throw e;
      }
      const due = round2(fee.amount_due);
      const paid = round2(fee.amount_paid ?? 0);
      const waived = round2(fee.amount_waived ?? 0);
      const outstanding = Math.max(0, round2(due - paid - waived));
      const claimed = fee.claimed_amount === null || fee.claimed_amount === undefined ? outstanding : round2(fee.claimed_amount);
      if (!(claimed > 0)) { const e = new Error("No amount is pending for this fee"); e.status = 409; throw e; }
      const newPaid = Math.min(round2(due - waived), round2(paid + claimed));
      const newStatus = round2(newPaid + waived) >= due ? "PAID" : "PARTIAL";
      await conn.query(
        `UPDATE fees
         SET status = ?, amount_paid = ?, paid_at = CASE WHEN ? = 'PAID' THEN NOW() ELSE paid_at END,
             verified_by = ?, verified_at = NOW(), claimed_amount = NULL, updated_at = NOW()
         WHERE id = ? AND status = 'PENDING_VERIFICATION'`,
        [newStatus, newPaid, newStatus, req.session.userId, feeId]
      );
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "FEE_PAYMENT_VERIFY",
        entityType: "fee",
        entityId: feeId,
        details: { claimed, amountPaid: newPaid, status: newStatus, upiRef: fee.upi_ref }
      });
      return { feeId, status: newStatus, amountPaid: newPaid, outstanding: Math.max(0, round2(due - newPaid - waived)) };
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// POST /api/fees/:feeId/reject-payment (OWNER / SUPER_ADMIN) - PENDING_VERIFICATION -> REJECTED
router.post("/fees/:feeId/reject-payment", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const feeId = cleanText(req.params?.feeId, 64);
    const note = optionalText(req.body?.note, 255);

    await withTransaction(async (conn) => {
      const [[fee]] = await conn.query(
        `SELECT id, status, upi_ref FROM fees WHERE id = ? AND institute_id = ? FOR UPDATE`,
        [feeId, instituteId]
      );
      if (!fee) { const e = new Error("Fee record not found"); e.status = 404; throw e; }
      if (fee.status !== "PENDING_VERIFICATION") {
        const e = new Error(`Fee is not awaiting verification (current status: ${fee.status})`);
        e.status = 409;
        throw e;
      }
      await conn.query(
        `UPDATE fees
         SET status = 'REJECTED', upi_ref = NULL, claimed_amount = NULL, payment_screenshot = NULL, paid_by = NULL,
             verified_by = ?, verified_at = NOW(), verification_note = ?, updated_at = NOW()
         WHERE id = ? AND status = 'PENDING_VERIFICATION'`,
        [req.session.userId, note, feeId]
      );
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "FEE_PAYMENT_REJECT",
        entityType: "fee",
        entityId: feeId,
        details: { upiRef: fee.upi_ref, note }
      });
    });
    return res.json({ ok: true, feeId, status: "REJECTED" });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// POST /api/fees/:feeId/record-payment (OWNER / SUPER_ADMIN) - record a cash/offline/verified payment
router.post("/fees/:feeId/record-payment", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const feeId = cleanText(req.params?.feeId, 64);
    const amountParsed = parseMoney(req.body?.amount, { min: 0.01, max: 1000000 });
    if (!amountParsed.ok) return badRequest(res, "Valid payment amount (0.01 to 1000000) is required");
    const referenceRaw = req.body?.reference === undefined || req.body?.reference === null ? "" : normalizeUpiRef(String(req.body.reference));
    if (referenceRaw && !isValidUpiRef(referenceRaw)) {
      return badRequest(res, "Reference must be 4-64 chars (letters, digits, /, -, _)");
    }
    const note = optionalText(req.body?.note, 255);

    const result = await withTransaction(async (conn) => {
      const [[fee]] = await conn.query(
        `SELECT id, amount_due, amount_paid, amount_waived, status, upi_ref FROM fees WHERE id = ? AND institute_id = ? FOR UPDATE`,
        [feeId, instituteId]
      );
      if (!fee) { const e = new Error("Fee record not found"); e.status = 404; throw e; }
      if (fee.status === "PENDING_VERIFICATION") {
        const e = new Error("A UPI payment is awaiting verification. Verify or reject it first."); e.status = 409; throw e;
      }
      if (["PAID", "VOID", "WAIVED"].includes(fee.status)) {
        const e = new Error(`Cannot record a payment on a fee with status ${fee.status}`); e.status = 409; throw e;
      }
      const due = round2(fee.amount_due);
      const paid = round2(fee.amount_paid ?? 0);
      const waived = round2(fee.amount_waived ?? 0);
      const outstanding = Math.max(0, round2(due - paid - waived));
      if (outstanding <= 0) { const e = new Error("This fee has no outstanding balance"); e.status = 409; throw e; }
      if (amountParsed.value > outstanding) {
        const e = new Error(`Payment amount cannot exceed the outstanding balance (${outstanding})`); e.status = 400; throw e;
      }
      if (referenceRaw) {
        // A UPI/cash reference may not be reused at all, including on the same fee
        // (each recorded payment must have a distinct reference for audit integrity).
        const [[dup]] = await conn.query(`SELECT id FROM fees WHERE upi_ref = ? LIMIT 1`, [referenceRaw]);
        const [[priorClaim]] = await conn.query(
          `SELECT id FROM audit_logs
           WHERE action IN ('FEE_UPI_CLAIM_SUBMIT', 'FEE_PAYMENT_RECORD')
             AND (UPPER(JSON_UNQUOTE(JSON_EXTRACT(details, '$.upiRef'))) = UPPER(?)
               OR UPPER(JSON_UNQUOTE(JSON_EXTRACT(details, '$.reference'))) = UPPER(?))
           LIMIT 1`,
          [referenceRaw, referenceRaw]
        );
        if (dup || priorClaim) { const e = new Error("This payment reference was already used."); e.status = 409; throw e; }
      }
      const newPaid = round2(paid + amountParsed.value);
      const newStatus = round2(newPaid + waived) >= due ? "PAID" : "PARTIAL";
      await conn.query(
        `UPDATE fees
         SET status = ?, amount_paid = ?, upi_ref = COALESCE(?, upi_ref), paid_by = ?, verified_by = ?, verified_at = NOW(),
             paid_at = CASE WHEN ? = 'PAID' THEN NOW() ELSE paid_at END,
             verification_note = COALESCE(?, verification_note), updated_at = NOW()
         WHERE id = ?`,
        [newStatus, newPaid, referenceRaw || null, req.session.userId, req.session.userId, newStatus, note, feeId]
      );
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "FEE_PAYMENT_RECORD",
        entityType: "fee",
        entityId: feeId,
        details: { amount: amountParsed.value, reference: referenceRaw || null, status: newStatus }
      });
      return { feeId, status: newStatus, amountPaid: newPaid, outstanding: Math.max(0, round2(due - newPaid - waived)) };
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "This payment reference was already used for another fee." });
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// POST /api/fees/:feeId/waive (OWNER / SUPER_ADMIN) - waive the outstanding balance
router.post("/fees/:feeId/waive", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const feeId = cleanText(req.params?.feeId, 64);
    const note = optionalText(req.body?.note, 255);

    await withTransaction(async (conn) => {
      const [[fee]] = await conn.query(
        `SELECT id, amount_due, amount_paid, amount_waived, status FROM fees WHERE id = ? AND institute_id = ? FOR UPDATE`,
        [feeId, instituteId]
      );
      if (!fee) { const e = new Error("Fee record not found"); e.status = 404; throw e; }
      if (fee.status === "PENDING_VERIFICATION") {
        const e = new Error("Reject the pending UPI claim before waiving this fee."); e.status = 409; throw e;
      }
      if (["PAID", "VOID", "WAIVED"].includes(fee.status)) {
        const e = new Error(`Cannot waive a fee with status ${fee.status}`); e.status = 409; throw e;
      }
      const due = round2(fee.amount_due);
      const paid = round2(fee.amount_paid ?? 0);
      const remaining = Math.max(0, round2(due - paid));
      if (remaining <= 0) { const e = new Error("Nothing left to waive on this fee"); e.status = 409; throw e; }
      await conn.query(
        `UPDATE fees
         SET status = 'WAIVED', amount_waived = ?, waived_at = NOW(), verified_by = ?, verified_at = NOW(),
             upi_ref = NULL, claimed_amount = NULL, payment_screenshot = NULL, verification_note = ?, updated_at = NOW()
         WHERE id = ?`,
        [remaining, req.session.userId, note, feeId]
      );
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "FEE_WAIVE",
        entityType: "fee",
        entityId: feeId,
        details: { waived: remaining, note }
      });
    });
    return res.json({ ok: true, feeId, status: "WAIVED" });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// POST /api/fees/:feeId/void (OWNER / SUPER_ADMIN) - void an unpaid fee demand
router.post("/fees/:feeId/void", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const feeId = cleanText(req.params?.feeId, 64);
    const note = optionalText(req.body?.note, 255);

    await withTransaction(async (conn) => {
      const [[fee]] = await conn.query(
        `SELECT id, status, amount_paid FROM fees WHERE id = ? AND institute_id = ? FOR UPDATE`,
        [feeId, instituteId]
      );
      if (!fee) { const e = new Error("Fee record not found"); e.status = 404; throw e; }
      if (fee.status === "PENDING_VERIFICATION") {
        const e = new Error("Reject the pending UPI claim before voiding this fee."); e.status = 409; throw e;
      }
      if (!["PENDING", "REJECTED"].includes(fee.status) || round2(fee.amount_paid ?? 0) > 0) {
        const e = new Error("Only unpaid fees (PENDING or REJECTED) can be voided"); e.status = 409; throw e;
      }
      await conn.query(
        `UPDATE fees
         SET status = 'VOID', upi_ref = NULL, claimed_amount = NULL, payment_screenshot = NULL,
             verified_by = ?, verified_at = NOW(), verification_note = ?, updated_at = NOW()
         WHERE id = ?`,
        [req.session.userId, note, feeId]
      );
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "FEE_VOID",
        entityType: "fee",
        entityId: feeId,
        details: { note }
      });
    });
    return res.json({ ok: true, feeId, status: "VOID" });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// PATCH /api/fees/:feeId (OWNER / SUPER_ADMIN) - edit an unpaid fee demand
router.patch("/fees/:feeId", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const feeId = cleanText(req.params?.feeId, 64);
    const body = req.body || {};
    const sets = [];
    const params = [];

    const [[fee]] = await pool.query(
      `SELECT id, status, amount_due, amount_paid, amount_waived FROM fees WHERE id = ? AND institute_id = ? LIMIT 1`,
      [feeId, instituteId]
    );
    if (!fee) return notFound(res, "Fee record not found");
    if (!["PENDING", "REJECTED", "PARTIAL"].includes(fee.status)) {
      return res.status(409).json({ error: "Only unpaid or partially paid fees (PENDING, REJECTED or PARTIAL) can be edited." });
    }

    if (Object.prototype.hasOwnProperty.call(body, "title")) {
      const title = cleanText(body.title, 160);
      if (!title) return badRequest(res, "Fee title cannot be empty");
      sets.push("title = ?"); params.push(title);
    }
    if (Object.prototype.hasOwnProperty.call(body, "period")) {
      sets.push("period = ?"); params.push(optionalText(body.period, 40) || "");
    }
    if (Object.prototype.hasOwnProperty.call(body, "dueDate")) {
      const rawVal = body.dueDate;
      if (rawVal !== null && rawVal !== undefined && typeof rawVal !== "string") {
        return badRequest(res, "dueDate must be a valid date in YYYY-MM-DD format");
      }
      const raw = rawVal === null || rawVal === undefined ? "" : rawVal.trim();
      if (raw && !isValidIsoDate(raw)) return badRequest(res, "dueDate must be a valid date in YYYY-MM-DD format");
      sets.push("due_date = ?"); params.push(raw || null);
    }
    if (Object.prototype.hasOwnProperty.call(body, "amountDue")) {
      const parsed = parseMoney(body.amountDue, { min: 1, max: 1000000 });
      if (!parsed.ok) return badRequest(res, "amountDue must be between 1 and 1000000 (up to 2 decimals)");
      if (parsed.value < round2(fee.amount_paid ?? 0) + round2(fee.amount_waived ?? 0)) {
        return badRequest(res, "amountDue cannot be less than the amount already paid or waived");
      }
      sets.push("amount_due = ?"); params.push(parsed.value);
    }
    if (!sets.length) return badRequest(res, "No fee fields provided to update");

    params.push(feeId, instituteId);
    await pool.query(`UPDATE fees SET ${sets.join(", ")}, updated_at = NOW() WHERE id = ? AND institute_id = ?`, params);
    await writeAudit(pool, {
      instituteId,
      actorUserId: req.session.userId,
      action: "FEE_EDIT",
      entityType: "fee",
      entityId: feeId
    });
    return res.json({ ok: true, feeId });
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "A fee with this title and period already exists for this student." });
    }
    return next(err);
  }
});

// ---- Tests & results (C1/C2/C5/C6/C7/C8/C9) ----

async function persistRankings(conn, testId, ranked) {
  const chunkSize = 200;
  for (let start = 0; start < ranked.length; start += chunkSize) {
    const chunk = ranked.slice(start, start + chunkSize);
    const ids = chunk.map((r) => r.id);
    const inPh = ids.map(() => "?").join(",");
    const idCase = chunk.map(() => "WHEN ? THEN ?").join(" ");
    const rankParams = [testId, ...ids];
    await conn.query(
      `UPDATE test_results SET rank_position = CASE id ${idCase} END WHERE test_id = ? AND id IN (${inPh})`,
      [...chunk.flatMap((r) => [r.id, r.rank_position]), ...rankParams]
    );
    await conn.query(
      `UPDATE test_results SET percentile = CASE id ${idCase} END WHERE test_id = ? AND id IN (${inPh})`,
      [...chunk.flatMap((r) => [r.id, r.percentile]), ...rankParams]
    );
    await conn.query(
      `UPDATE test_results SET is_topper = CASE id ${idCase} END WHERE test_id = ? AND id IN (${inPh})`,
      [...chunk.flatMap((r) => [r.id, r.is_topper ? 1 : 0]), ...rankParams]
    );
  }
}

async function recomputeTestRankings(conn, testId) {
  const [rows] = await conn.query(`SELECT id, marks_obtained FROM test_results WHERE test_id = ?`, [testId]);
  const ranked = computeRankings(rows);
  await persistRankings(conn, testId, ranked);
  return ranked.length;
}

async function resolveActiveStudent(conn, instituteId, ref) {
  const [[student]] = await conn.query(
    `SELECT m.id FROM memberships m INNER JOIN users u ON u.id = m.user_id
     WHERE m.institute_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
       AND (u.username = ? OR u.id = ? OR m.id = ?)
     LIMIT 1`,
    [instituteId, ref, ref, ref]
  );
  return student || null;
}

async function teacherCanUseTestBatch(conn, req, instituteId, batchId) {
  if (req.session.activeRole !== "TEACHER") return true;
  if (!batchId) return false;
  const [[tm]] = await conn.query(
    `SELECT id FROM memberships WHERE institute_id = ? AND user_id = ? AND role = 'TEACHER' AND status = 'ACTIVE' LIMIT 1`,
    [instituteId, req.session.userId]
  );
  if (!tm) return false;
  const [[batch]] = await conn.query(
    `SELECT id FROM batches WHERE id = ? AND institute_id = ? AND teacher_membership_id = ? LIMIT 1`,
    [batchId, instituteId, tm.id]
  );
  return Boolean(batch);
}

// POST /api/tests (OWNER / TEACHER / SUPER_ADMIN) - create a first-class test (C1)
router.post("/tests", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const title = cleanText(req.body?.title, 160);
    const testDate = String(req.body?.testDate || "").trim();
    const maxMarksParsed = parseMarks(req.body?.maxMarks, { min: 1, max: 1000 });
    const scopeRaw = cleanText(req.body?.scope, 20).toUpperCase();
    let batchId = cleanText(req.body?.batchId, 64) || null;

    if (!title || !isValidIsoDate(testDate) || !maxMarksParsed.ok) {
      return badRequest(res, "Valid title, testDate (YYYY-MM-DD) and maxMarks (1-1000, up to 2 decimals) are required");
    }
    if (req.session.activeRole === "TEACHER") {
      if (!batchId) return badRequest(res, "Teachers must select one of their assigned batches");
      if (!(await teacherOwnsBatch(req, instituteId, batchId))) {
        return forbidden(res, "Teachers can only create tests for their assigned batches");
      }
    } else if (scopeRaw === "INSTITUTE") {
      batchId = null;
    } else if (!batchId) {
      return badRequest(res, "Select a batch, or pass scope=INSTITUTE for a whole-institute test");
    }

    if (batchId) {
      const [[batch]] = await pool.query(`SELECT id FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`, [batchId, instituteId]);
      if (!batch) return notFound(res, "Batch not found in this institute");
    }

    const testId = generateId("tst");
    try {
      await pool.query(
        `INSERT INTO tests (id, institute_id, batch_id, title, max_marks, test_date, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [testId, instituteId, batchId, title, maxMarksParsed.value, testDate, req.session.userId]
      );
    } catch (err) {
      if (err && err.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ error: "A test with this title already exists for the selected batch/scope and date." });
      }
      throw err;
    }
    await writeAudit(pool, {
      instituteId,
      actorUserId: req.session.userId,
      action: "TEST_CREATE",
      entityType: "test",
      entityId: testId,
      details: { title, testDate, batchId, maxMarks: maxMarksParsed.value }
    });
    return res.status(201).json({ ok: true, testId, title, testDate, batchId, maxMarks: maxMarksParsed.value });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/tests/:testId (OWNER / SUPER_ADMIN) - delete a test and its results (H5)
router.delete("/tests/:testId", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const testId = cleanText(req.params?.testId, 64);
    const [result] = await pool.query(`DELETE FROM tests WHERE id = ? AND institute_id = ?`, [testId, instituteId]);
    if (!result || result.affectedRows === 0) return notFound(res, "Test not found in this institute");
    await writeAudit(pool, {
      instituteId,
      actorUserId: req.session.userId,
      action: "TEST_DELETE",
      entityType: "test",
      entityId: testId
    });
    return res.json({ ok: true, testId, deleted: true });
  } catch (err) {
    return next(err);
  }
});

// POST /api/tests/publish-marks (OWNER / TEACHER / SUPER_ADMIN)
// Publishes/updates one student's result for an existing test (testId), locks the test
// row, recomputes rankings once and returns 201 for a new result / 200 for an update.
router.post("/tests/publish-marks", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const testId = cleanText(req.body?.testId, 64);
    const studentRef = cleanText(req.body?.studentId, 128);
    const marksParsed = parseMarks(req.body?.marksObtained, { min: 0, max: 1000 });
    const remarks = optionalText(req.body?.remarks, 255);
    if (!testId || !studentRef || !marksParsed.ok) {
      return badRequest(res, "Valid testId, studentId and marksObtained (0-1000, up to 2 decimals) are required");
    }
    const marksObtained = marksParsed.value;

    const result = await withTransaction(async (conn) => {
      const [[test]] = await conn.query(
        `SELECT id, batch_id, max_marks FROM tests WHERE id = ? AND institute_id = ? FOR UPDATE`,
        [testId, instituteId]
      );
      if (!test) { const e = new Error("Test not found in this institute"); e.status = 404; throw e; }

      if (req.session.activeRole === "TEACHER") {
        if (!test.batch_id || !(await teacherCanUseTestBatch(conn, req, instituteId, test.batch_id))) {
          const e = new Error("Teachers can only publish marks for tests in their assigned batches"); e.status = 403; throw e;
        }
      }

      const student = await resolveActiveStudent(conn, instituteId, studentRef);
      if (!student) { const e = new Error("Active student not found in this institute"); e.status = 404; throw e; }

      if (test.batch_id) {
        const [[enrolled]] = await conn.query(
          `SELECT id FROM batch_students WHERE institute_id = ? AND batch_id = ? AND student_membership_id = ? LIMIT 1`,
          [instituteId, test.batch_id, student.id]
        );
        if (!enrolled) {
          const e = new Error("Student is not enrolled in this test's batch"); e.status = 400; throw e;
        }
      }

      const maxMarks = round2(test.max_marks);
      if (marksObtained > maxMarks) {
        const e = new Error(`Invalid marks: marksObtained (${marksObtained}) cannot exceed test maxMarks (${maxMarks})`);
        e.status = 400;
        throw e;
      }

      const resultId = `${test.id}_${student.id}`;
      const [[existing]] = await conn.query(`SELECT id FROM test_results WHERE id = ? LIMIT 1`, [resultId]);
      const existed = Boolean(existing);

      await conn.query(
        // Repeat the bound values instead of VALUES(col) or a row alias: this upsert form
        // works on every MySQL 8/9, MariaDB and TiDB version (both alternatives are deprecated
        // or unsupported on some of them).
        `INSERT INTO test_results (id, institute_id, test_id, student_membership_id, marks_obtained, remarks, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
           marks_obtained = ?,
           remarks = ?,
           updated_by = ?,
           updated_at = NOW()`,
        [resultId, instituteId, test.id, student.id, marksObtained, remarks, req.session.userId, marksObtained, remarks, req.session.userId]
      );

      await recomputeTestRankings(conn, test.id);
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: existed ? "RESULT_UPDATE" : "RESULT_PUBLISH",
        entityType: "test_result",
        entityId: resultId,
        details: { testId: test.id, marksObtained, remarks }
      });
      return { testId: test.id, resultId, maxMarks, updated: existed };
    });

    return res.status(result.updated ? 200 : 201).json({ ok: true, ...result, updated: result.updated });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    if (err && err.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "Result could not be published due to a concurrent update. Please retry." });
    return next(err);
  }
});

// PATCH /api/results/:resultId (OWNER / TEACHER owning test / SUPER_ADMIN) - update marks/remarks (C7)
router.patch("/results/:resultId", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const resultId = cleanText(req.params?.resultId, 255);
    const marksParsed = parseMarks(req.body?.marksObtained, { min: 0, max: 1000 });
    const hasRemarks = Object.prototype.hasOwnProperty.call(req.body || {}, "remarks");
    const remarks = optionalText(req.body?.remarks, 255);
    if (!marksParsed.ok) return badRequest(res, "Valid marksObtained (0-1000, up to 2 decimals) is required");

    await withTransaction(async (conn) => {
      const [[existing]] = await conn.query(
        `SELECT id, test_id FROM test_results WHERE id = ? AND institute_id = ? LIMIT 1`,
        [resultId, instituteId]
      );
      if (!existing) { const e = new Error("Result not found"); e.status = 404; throw e; }
      const [[test]] = await conn.query(
        `SELECT id, batch_id, max_marks FROM tests WHERE id = ? AND institute_id = ? FOR UPDATE`,
        [existing.test_id, instituteId]
      );
      if (!test) { const e = new Error("Test not found"); e.status = 404; throw e; }
      if (req.session.activeRole === "TEACHER" && (!test.batch_id || !(await teacherCanUseTestBatch(conn, req, instituteId, test.batch_id)))) {
        const e = new Error("Teachers can only edit results for tests in their assigned batches"); e.status = 403; throw e;
      }
      const maxMarks = round2(test.max_marks);
      if (marksParsed.value > maxMarks) {
        const e = new Error(`Invalid marks: marksObtained (${marksParsed.value}) cannot exceed test maxMarks (${maxMarks})`); e.status = 400; throw e;
      }
      if (hasRemarks) {
        await conn.query(
          `UPDATE test_results SET marks_obtained = ?, remarks = ?, updated_by = ?, updated_at = NOW() WHERE id = ? AND institute_id = ?`,
          [marksParsed.value, remarks, req.session.userId, resultId, instituteId]
        );
      } else {
        await conn.query(
          `UPDATE test_results SET marks_obtained = ?, updated_by = ?, updated_at = NOW() WHERE id = ? AND institute_id = ?`,
          [marksParsed.value, req.session.userId, resultId, instituteId]
        );
      }
      await recomputeTestRankings(conn, test.id);
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "RESULT_UPDATE",
        entityType: "test_result",
        entityId: resultId,
        details: { marksObtained: marksParsed.value, remarks: hasRemarks ? remarks : undefined }
      });
    });
    return res.json({ ok: true, resultId });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// DELETE /api/results/:resultId (OWNER / TEACHER owning test / SUPER_ADMIN) - remove a result (C7)
router.delete("/results/:resultId", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const resultId = cleanText(req.params?.resultId, 255);

    await withTransaction(async (conn) => {
      const [[existing]] = await conn.query(
        `SELECT id, test_id FROM test_results WHERE id = ? AND institute_id = ? LIMIT 1`,
        [resultId, instituteId]
      );
      if (!existing) { const e = new Error("Result not found"); e.status = 404; throw e; }
      const [[test]] = await conn.query(
        `SELECT id, batch_id FROM tests WHERE id = ? AND institute_id = ? FOR UPDATE`,
        [existing.test_id, instituteId]
      );
      if (!test) { const e = new Error("Test not found"); e.status = 404; throw e; }
      if (req.session.activeRole === "TEACHER" && (!test.batch_id || !(await teacherCanUseTestBatch(conn, req, instituteId, test.batch_id)))) {
        const e = new Error("Teachers can only delete results for tests in their assigned batches"); e.status = 403; throw e;
      }
      await conn.query(`DELETE FROM test_results WHERE id = ? AND institute_id = ?`, [resultId, instituteId]);
      await recomputeTestRankings(conn, test.id);
      await writeAudit(conn, {
        instituteId,
        actorUserId: req.session.userId,
        action: "RESULT_DELETE",
        entityType: "test_result",
        entityId: resultId,
        details: { testId: test.id }
      });
    });
    return res.json({ ok: true, resultId, deleted: true });
  } catch (err) {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// GET /api/rank-room
router.get("/rank-room", requireAuth, async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const testId = cleanText(req.query?.testId, 64);
    const sizeRaw = Number(req.query?.pageSize || req.query?.limit || 100);
    const pageSize = Number.isFinite(sizeRaw) ? Math.min(200, Math.max(1, Math.floor(sizeRaw))) : 100;
    const pageRaw = Number(req.query?.page || 1);
    const page = Number.isFinite(pageRaw) ? Math.max(1, Math.floor(pageRaw)) : 1;
    const offset = (page - 1) * pageSize;
    const params = [instituteId];
    let filterSql = "";
    if (testId) {
      filterSql += " AND t.id = ?";
      params.push(testId);
    }

    // B5: students/parents must not see other children's identities/marks.
    if (req.session.activeRole === "STUDENT") {
      filterSql += " AND sm.user_id = ? AND sm.role = 'STUDENT' AND sm.status = 'ACTIVE'";
      params.push(req.session.userId);
    } else if (req.session.activeRole === "PARENT") {
      filterSql += " AND EXISTS (SELECT 1 FROM parent_child_links pcl INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id INNER JOIN memberships sm2 ON sm2.id = pcl.student_membership_id INNER JOIN users su2 ON su2.id = sm2.user_id WHERE pcl.institute_id = tr.institute_id AND pcl.student_membership_id = tr.student_membership_id AND pm.user_id = ? AND pm.role = 'PARENT' AND pm.status = 'ACTIVE' AND sm2.status = 'ACTIVE' AND su2.status = 'ACTIVE')";
      params.push(req.session.userId);
    } else if (req.session.activeRole === "TEACHER") {
      const tm = await getTeacherMembership(req, instituteId);
      if (!tm) return forbidden(res, "Active teacher membership not found");
      filterSql += " AND t.batch_id IS NOT NULL AND EXISTS (SELECT 1 FROM batches b WHERE b.id = t.batch_id AND b.institute_id = t.institute_id AND b.teacher_membership_id = ?)";
      params.push(tm.id);
    }

    const cacheKey = makeCacheKey(req, scope, `page=${page};size=${pageSize}`);
    return res.json(await withCache(req, res, cacheKey, 20, async () => {
      const [[countRow]] = await pool.query(
        `SELECT COUNT(*) AS total
         FROM test_results tr
         INNER JOIN tests t ON t.id = tr.test_id
         INNER JOIN memberships sm ON sm.id = tr.student_membership_id
         INNER JOIN users u ON u.id = sm.user_id
         WHERE tr.institute_id = ?${filterSql}`,
        params
      );
      const total = Number(countRow?.total || 0);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const [entries] = await pool.query(
        `SELECT tr.id AS result_id, tr.rank_position, tr.marks_obtained, tr.percentile, tr.is_topper, tr.remarks,
                t.id AS test_id, t.title AS test_title, t.max_marks, t.test_date, t.batch_id,
                u.full_name, u.username
         FROM test_results tr
         INNER JOIN tests t ON t.id = tr.test_id
         INNER JOIN memberships sm ON sm.id = tr.student_membership_id
         INNER JOIN users u ON u.id = sm.user_id
         WHERE tr.institute_id = ?${filterSql}
         ORDER BY t.test_date DESC, t.id DESC, tr.rank_position ASC, tr.marks_obtained DESC
         LIMIT ? OFFSET ?`,
        [...params, pageSize, offset]
      );
      const safeEntries = entries.map((e) => ({
        result_id: e.result_id,
        rank_position: e.rank_position,
        marks_obtained: Number(e.marks_obtained),
        percentile: e.percentile === null ? null : Number(e.percentile),
        is_topper: Boolean(e.is_topper),
        remarks: e.remarks,
        test_id: e.test_id,
        test_title: e.test_title,
        max_marks: Number(e.max_marks),
        test_date: e.test_date,
        batch_id: e.batch_id,
        full_name: e.full_name,
        username: (req.session.activeRole === "OWNER" || req.session.activeRole === "SUPER_ADMIN" || req.session.activeRole === "TEACHER") ? e.username : undefined
      }));
      return {
        entries: safeEntries,
        page,
        pageSize,
        total,
        totalPages,
        hasMore: page < totalPages
      };
    }));
  } catch (err) {
    return next(err);
  }
});

// POST /api/announcements (OWNER / TEACHER / SUPER_ADMIN)
router.post("/announcements", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const title = cleanText(req.body?.title, 160);
    const message = cleanMultilineText(req.body?.message, 1000);
    const targetRole = cleanText(req.body?.targetRole || "ALL", 20).toUpperCase();

    if (!title || !message || !["ALL", "TEACHER", "PARENT", "STUDENT"].includes(targetRole)) {
      return badRequest(res, "Valid title, message, and targetRole are required");
    }
    if (req.session.activeRole === "TEACHER" && !canTeacherTargetRole(targetRole)) {
      return forbidden(res, "Teachers can only post announcements to ALL or STUDENT");
    }

    const id = generateId("ann");
    await pool.query(
      `INSERT INTO announcements (id, institute_id, target_role, title, message, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, instituteId, targetRole, title, message, req.session.userId]
    );
    return res.status(201).json({ ok: true, id });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/announcements/:id (OWNER / SUPER_ADMIN, or TEACHER own announcements) - H5
router.patch("/announcements/:id", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const id = cleanText(req.params?.id, 64);
    const [[existing]] = await pool.query(
      `SELECT id, created_by, target_role FROM announcements WHERE id = ? AND institute_id = ? LIMIT 1`,
      [id, instituteId]
    );
    if (!existing) return notFound(res, "Announcement not found");
    if (req.session.activeRole === "TEACHER" && existing.created_by !== req.session.userId) {
      return forbidden(res, "Teachers can only edit their own announcements");
    }

    const body = req.body || {};
    const sets = [];
    const params = [];
    if (Object.prototype.hasOwnProperty.call(body, "title")) {
      const title = cleanText(body.title, 160);
      if (!title) return badRequest(res, "Title cannot be empty");
      sets.push("title = ?"); params.push(title);
    }
    if (Object.prototype.hasOwnProperty.call(body, "message")) {
      const message = cleanMultilineText(body.message, 1000);
      if (!message) return badRequest(res, "Message cannot be empty");
      sets.push("message = ?"); params.push(message);
    }
    if (Object.prototype.hasOwnProperty.call(body, "targetRole")) {
      const targetRole = cleanText(body.targetRole, 20).toUpperCase();
      if (!["ALL", "TEACHER", "PARENT", "STUDENT"].includes(targetRole)) return badRequest(res, "Invalid targetRole");
      if (req.session.activeRole === "TEACHER" && !canTeacherTargetRole(targetRole)) {
        return forbidden(res, "Teachers can only post announcements to ALL or STUDENT");
      }
      sets.push("target_role = ?"); params.push(targetRole);
    }
    if (!sets.length) return badRequest(res, "No fields provided to update");
    params.push(id, instituteId);
    await pool.query(`UPDATE announcements SET ${sets.join(", ")}, updated_at = NOW() WHERE id = ? AND institute_id = ?`, params);
    await writeAudit(pool, { instituteId, actorUserId: req.session.userId, action: "ANNOUNCEMENT_UPDATE", entityType: "announcement", entityId: id });
    return res.json({ ok: true, id });
  } catch (err) {
    return next(err);
  }
});

// DELETE /api/announcements/:id (OWNER / SUPER_ADMIN, or TEACHER own announcements) - H5
router.delete("/announcements/:id", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const id = cleanText(req.params?.id, 64);
    const [[existing]] = await pool.query(
      `SELECT id, created_by FROM announcements WHERE id = ? AND institute_id = ? LIMIT 1`,
      [id, instituteId]
    );
    if (!existing) return notFound(res, "Announcement not found");
    if (req.session.activeRole === "TEACHER" && existing.created_by !== req.session.userId) {
      return forbidden(res, "Teachers can only delete their own announcements");
    }
    await pool.query(`DELETE FROM announcements WHERE id = ? AND institute_id = ?`, [id, instituteId]);
    await writeAudit(pool, { instituteId, actorUserId: req.session.userId, action: "ANNOUNCEMENT_DELETE", entityType: "announcement", entityId: id });
    return res.json({ ok: true, id, deleted: true });
  } catch (err) {
    return next(err);
  }
});

// POST /api/enquiries (public endpoint; dedicated rate limiter and dedupe applied)
router.post("/enquiries", async (req, res, next) => {
  try {
    const instituteId = cleanText(req.body?.instituteId, 64);
    const name = cleanText(req.body?.name, 120);
    const digits = String(req.body?.phone ?? "").replace(/\D/g, "");
    const message = cleanMultilineText(req.body?.message, 500) || null;
    const consent = req.body?.consent === true;
    if (!instituteId || !name || digits.length < 7 || digits.length > 15) {
      return badRequest(res, "Valid instituteId, name, and phone number are required");
    }
    const phone = `+${digits}`;
    const [[inst]] = await pool.query(`SELECT id FROM institutes WHERE id = ? AND status = 'ACTIVE' LIMIT 1`, [instituteId]);
    if (!inst) {
      // B7: generic success regardless of institute existence (no institute-ID oracle).
      return res.status(201).json({ ok: true });
    }
    const [[dupe]] = await pool.query(
      `SELECT id FROM enquiries WHERE institute_id = ? AND phone = ? AND created_at > DATE_SUB(NOW(), INTERVAL 10 MINUTE) LIMIT 1`,
      [instituteId, phone]
    );
    if (dupe) return res.status(201).json({ ok: true });

    const id = generateId("enq");
    await pool.query(
      `INSERT INTO enquiries (id, institute_id, name, phone, message, status, consent) VALUES (?, ?, ?, ?, ?, 'NEW', ?)`,
      [id, instituteId, name, phone, message, consent]
    );
    // Retention: purge old handled enquiries opportunistically.
    await pool.query(`DELETE FROM enquiries WHERE status = 'HANDLED' AND created_at < DATE_SUB(NOW(), INTERVAL 180 DAY) LIMIT 100`).catch(() => {});
    return res.status(201).json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/enquiries/:id (OWNER / SUPER_ADMIN) - mark handled / reopen (B7/H8)
router.patch("/enquiries/:id", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = await resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const id = cleanText(req.params?.id, 64);
    const status = cleanText(req.body?.status, 12).toUpperCase();
    if (!["NEW", "HANDLED"].includes(status)) return badRequest(res, "status must be NEW or HANDLED");
    const [result] = await pool.query(
      `UPDATE enquiries
       SET status = ?, handled_at = CASE WHEN ? = 'HANDLED' THEN NOW() ELSE NULL END,
           handled_by = CASE WHEN ? = 'HANDLED' THEN ? ELSE NULL END
       WHERE id = ? AND institute_id = ?`,
      [status, status, status, req.session.userId, id, instituteId]
    );
    if (!result || result.affectedRows === 0) return notFound(res, "Enquiry not found");
    await writeAudit(pool, { instituteId, actorUserId: req.session.userId, action: "ENQUIRY_STATUS", entityType: "enquiry", entityId: id, details: { status } });
    return res.json({ ok: true, id, status });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
