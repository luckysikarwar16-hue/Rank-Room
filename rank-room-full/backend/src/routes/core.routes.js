const express = require("express");
const { pool } = require("../db");
const { requireAuth, requireRoles } = require("../middleware/auth");
const { hashPassword, generateId, cleanText, isPositiveNumber, isValidUsername, isValidInstituteCode, isValidPassword, isValidUpiVpa, isValidUpiRef } = require("../utils/security");

const router = express.Router();

// Helper: enforce tenant isolation strictly against session
// Returns { instituteId, errorStatus, errorMessage }
function resolveScopedInstitute(req) {
  if (req.session.activeRole === "SUPER_ADMIN") {
    const q = cleanText(req.query?.instituteId || req.body?.instituteId, 64);
    const id = (q && q !== "null") ? q : req.session.activeInstituteId;
    if (!id) {
      return { instituteId: null, errorStatus: 400, errorMessage: "instituteId is required for platform admin scope" };
    }
    return { instituteId: id };
  }
  if (!req.session.activeInstituteId) {
    return { instituteId: null, errorStatus: 403, errorMessage: "Forbidden: no active institute scope" };
  }
  const requested = cleanText(req.query?.instituteId || req.body?.instituteId, 64);
  if (requested && requested !== "null" && requested !== req.session.activeInstituteId) {
    return { instituteId: null, errorStatus: 403, errorMessage: "Forbidden: invalid institute scope" }; // Reject cross-tenant IDOR attempt
  }
  return { instituteId: req.session.activeInstituteId };
}

// GET /api/admin/overview (SUPER_ADMIN only)
router.get("/admin/overview", requireAuth, requireRoles("SUPER_ADMIN"), async (_req, res, next) => {
  try {
    const [institutes] = await pool.query(
      `SELECT id, institute_code, name, upi_vpa, status, created_at FROM institutes ORDER BY created_at DESC`
    );
    const [[userCount]] = await pool.query(`SELECT COUNT(*) AS total FROM users WHERE status = 'ACTIVE'`);
    const [[studentCount]] = await pool.query(`SELECT COUNT(*) AS total FROM memberships WHERE role = 'STUDENT' AND status = 'ACTIVE'`);
    return res.json({
      institutes,
      stats: {
        institutes: institutes.length,
        users: userCount.total,
        students: studentCount.total
      }
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/admin/institutes (SUPER_ADMIN only)
router.post("/admin/institutes", requireAuth, requireRoles("SUPER_ADMIN"), async (req, res, next) => {
  const name = cleanText(req.body?.name, 120);
  const instituteCode = cleanText(req.body?.instituteCode, 32).toUpperCase();
  const upiVpa = cleanText(req.body?.upiVpa, 120) || null;
  const ownerUsername = cleanText(req.body?.ownerUsername, 64);
  const ownerName = cleanText(req.body?.ownerName, 120);
  const ownerPassword = typeof req.body?.ownerPassword === "string" ? req.body.ownerPassword : "";

  if (!name || !ownerName) {
    return res.status(400).json({ error: "Institute name and owner full name are required" });
  }
  if (!isValidInstituteCode(instituteCode)) {
    return res.status(400).json({ error: "Institute code must be 3-32 chars (A-Z, 0-9, _ or -)" });
  }
  if (!isValidUsername(ownerUsername)) {
    return res.status(400).json({ error: "Owner username must be 3-64 chars (letters, digits, ., _, -)" });
  }
  if (!isValidPassword(ownerPassword)) {
    return res.status(400).json({ error: "Owner password must be 6-128 non-whitespace characters" });
  }
  if (upiVpa && !isValidUpiVpa(upiVpa)) {
    return res.status(400).json({ error: "Invalid UPI VPA format (example: institute@upi)" });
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
      `INSERT INTO users (id, username, password_hash, full_name, is_super_admin, status) VALUES (?, ?, ?, ?, FALSE, 'ACTIVE')`,
      [ownerId, ownerUsername, hashPassword(ownerPassword), ownerName]
    );
    await conn.query(
      `INSERT INTO memberships (id, institute_id, user_id, role, status) VALUES (?, ?, ?, 'OWNER', 'ACTIVE')`,
      [memId, instId, ownerId]
    );
    await conn.commit();
    inTx = false;

    return res.status(201).json({ ok: true, instituteId: instId, ownerId });
  } catch (err) {
    if (inTx) await conn.rollback().catch(() => {});
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "Institute code or owner username already exists" });
    }
    return next(err);
  } finally {
    conn.release();
  }
});

// GET /api/workspace/data
router.get("/workspace/data", requireAuth, async (req, res, next) => {
  try {
    const scope = resolveScopedInstitute(req);
    if (!scope.instituteId) {
      return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    }
    const instituteId = scope.instituteId;

    const role = req.session.activeRole;
    const userId = req.session.userId;

    const [announcements] = await pool.query(
      `SELECT id, target_role, title, message, created_at
       FROM announcements
       WHERE institute_id = ? AND (target_role = 'ALL' OR target_role = ? OR ? IN ('OWNER', 'SUPER_ADMIN'))
       ORDER BY created_at DESC LIMIT 50`,
      [instituteId, role, role]
    );

    if (role === "OWNER" || role === "SUPER_ADMIN") {
      const [members] = await pool.query(
        `SELECT m.id AS membership_id, m.role, m.status, u.id AS user_id, u.username, u.full_name, u.student_code,
                GROUP_CONCAT(DISTINCT b.name ORDER BY b.name SEPARATOR ', ') AS batch_names
         FROM memberships m
         INNER JOIN users u ON u.id = m.user_id
         LEFT JOIN batch_students bs ON bs.student_membership_id = m.id AND bs.institute_id = m.institute_id
         LEFT JOIN batches b ON b.id = bs.batch_id
         WHERE m.institute_id = ?
         GROUP BY m.id, m.role, m.status, u.id, u.username, u.full_name, u.student_code, m.created_at
         ORDER BY m.created_at DESC`,
        [instituteId]
      );
      const [batches] = await pool.query(
        `SELECT b.id, b.name, b.subject, b.schedule_text, b.teacher_membership_id,
                tu.full_name AS teacher_name, tu.username AS teacher_username,
                (SELECT COUNT(*) FROM batch_students bs WHERE bs.batch_id = b.id) AS student_count
         FROM batches b
         LEFT JOIN memberships tm ON tm.id = b.teacher_membership_id
         LEFT JOIN users tu ON tu.id = tm.user_id
         WHERE b.institute_id = ?
         ORDER BY b.created_at DESC`,
        [instituteId]
      );
      const [fees] = await pool.query(
        `SELECT f.id, f.title, f.amount_due, f.status, f.upi_ref, f.paid_at, u.username, u.full_name, i.upi_vpa AS institute_upi_vpa
         FROM fees f
         INNER JOIN institutes i ON i.id = f.institute_id
         INNER JOIN memberships m ON m.id = f.student_membership_id
         INNER JOIN users u ON u.id = m.user_id
         WHERE f.institute_id = ? ORDER BY f.created_at DESC`,
        [instituteId]
      );
      return res.json({ members, batches, fees, announcements });
    }

    if (role === "TEACHER") {
      const [batches] = await pool.query(
        `SELECT b.id, b.name, b.subject, b.schedule_text, b.teacher_membership_id,
                tu.full_name AS teacher_name, tu.username AS teacher_username,
                CASE WHEN tm.user_id = ? THEN 1 ELSE 0 END AS is_assigned
         FROM batches b
         LEFT JOIN memberships tm ON tm.id = b.teacher_membership_id
         LEFT JOIN users tu ON tu.id = tm.user_id
         WHERE b.institute_id = ?
         ORDER BY is_assigned DESC, b.created_at DESC`,
        [userId, instituteId]
      );
      const [students] = await pool.query(
        `SELECT u.username, u.full_name
         FROM memberships m
         INNER JOIN users u ON u.id = m.user_id
         WHERE m.institute_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
         ORDER BY u.full_name ASC`,
        [instituteId]
      );
      return res.json({ batches, students, announcements });
    }

    if (role === "STUDENT") {
      const [results] = await pool.query(
        `SELECT tr.marks_obtained, tr.rank_position, tr.percentile, tr.is_topper,
                t.id AS test_id, t.title AS test_title, t.max_marks, t.test_date
         FROM test_results tr
         INNER JOIN tests t ON t.id = tr.test_id
         INNER JOIN memberships m ON m.id = tr.student_membership_id
         WHERE tr.institute_id = ? AND m.user_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE'
         ORDER BY t.test_date DESC, t.id DESC, tr.rank_position ASC`,
        [instituteId, userId]
      );
      const [fees] = await pool.query(
        `SELECT f.id, f.title, f.amount_due, f.status, f.upi_ref, f.paid_at, i.upi_vpa AS institute_upi_vpa
         FROM fees f
         INNER JOIN institutes i ON i.id = f.institute_id
         INNER JOIN memberships m ON m.id = f.student_membership_id
         WHERE f.institute_id = ? AND m.user_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE'
         ORDER BY f.created_at DESC`,
        [instituteId, userId]
      );
      return res.json({ results, fees, announcements });
    }

    if (role === "PARENT") {
      const [results] = await pool.query(
        `SELECT tr.marks_obtained, tr.rank_position, tr.percentile, tr.is_topper,
                t.id AS test_id, t.title AS test_title, t.max_marks, t.test_date, su.full_name AS student_name
         FROM parent_child_links pcl
         INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
         INNER JOIN test_results tr ON tr.student_membership_id = pcl.student_membership_id AND tr.institute_id = pcl.institute_id
         INNER JOIN tests t ON t.id = tr.test_id
         INNER JOIN memberships sm ON sm.id = tr.student_membership_id
         INNER JOIN users su ON su.id = sm.user_id
         WHERE pcl.institute_id = ? AND pm.user_id = ? AND pm.role = 'PARENT' AND pm.status = 'ACTIVE'
         ORDER BY t.test_date DESC, t.id DESC, tr.rank_position ASC`,
        [instituteId, userId]
      );
      const [fees] = await pool.query(
        `SELECT f.id, f.title, f.amount_due, f.status, f.upi_ref, f.paid_at, su.full_name AS student_name, i.upi_vpa AS institute_upi_vpa
         FROM parent_child_links pcl
         INNER JOIN institutes i ON i.id = pcl.institute_id
         INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
         INNER JOIN fees f ON f.student_membership_id = pcl.student_membership_id AND f.institute_id = pcl.institute_id
         INNER JOIN memberships sm ON sm.id = f.student_membership_id
         INNER JOIN users su ON su.id = sm.user_id
         WHERE pcl.institute_id = ? AND pm.user_id = ? AND pm.role = 'PARENT' AND pm.status = 'ACTIVE'
         ORDER BY f.created_at DESC`,
        [instituteId, userId]
      );
      return res.json({ results, fees, announcements });
    }

    return res.status(403).json({ error: "Unsupported role" });
  } catch (err) {
    return next(err);
  }
});

// POST /api/members (OWNER / SUPER_ADMIN)
router.post("/members", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  const scope = resolveScopedInstitute(req);
  if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
  const instituteId = scope.instituteId;

  const fullName = cleanText(req.body?.fullName, 120);
  const username = cleanText(req.body?.username, 64);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const role = cleanText(req.body?.role, 20).toUpperCase();
  const batchId = cleanText(req.body?.batchId, 64);

  if (!fullName || !["TEACHER", "PARENT", "STUDENT"].includes(role)) {
    return res.status(400).json({ error: "Valid full name and role (TEACHER, PARENT, STUDENT) are required" });
  }
  if (!isValidUsername(username)) {
    return res.status(400).json({ error: "Username must be 3-64 chars (letters, digits, ., _, -)" });
  }
  if (!isValidPassword(password)) {
    return res.status(400).json({ error: "Password must be 6-128 non-whitespace characters" });
  }

  if (role === "STUDENT") {
    const [[batchCountRow]] = await pool.query(
      `SELECT COUNT(*) AS total FROM batches WHERE institute_id = ?`,
      [instituteId]
    );
    if (!batchCountRow || Number(batchCountRow.total) === 0) {
      return res.status(400).json({ error: "Please create at least one batch before adding a student." });
    }
    if (!batchId) {
      return res.status(400).json({ error: "Please select an existing batch for this student." });
    }
  }

  const conn = await pool.getConnection();
  let inTx = false;
  try {
    const userId = generateId("usr");
    const memId = `${instituteId}_${userId}_${role}`;

    await conn.beginTransaction();
    inTx = true;

    if (role === "STUDENT") {
      const [[batch]] = await conn.query(
        `SELECT id FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`,
        [batchId, instituteId]
      );
      if (!batch) {
        await conn.rollback();
        inTx = false;
        return res.status(404).json({ error: "Selected batch not found in this institute" });
      }
    }

    await conn.query(
      `INSERT INTO users (id, username, password_hash, full_name, is_super_admin, status) VALUES (?, ?, ?, ?, FALSE, 'ACTIVE')`,
      [userId, username, hashPassword(password), fullName]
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
    await conn.commit();
    inTx = false;

    return res.status(201).json({ ok: true, userId, membershipId: memId, batchId: role === "STUDENT" ? batchId : null });
  } catch (err) {
    if (inTx) await conn.rollback().catch(() => {});
    if (err.code === "ER_DUP_ENTRY") return res.status(409).json({ error: "Username already exists" });
    return next(err);
  } finally {
    conn.release();
  }
});

// POST /api/parents/link-child (OWNER / SUPER_ADMIN)
router.post("/parents/link-child", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const parentUsername = cleanText(req.body?.parentUsername, 64);
    const studentUsername = cleanText(req.body?.studentUsername, 64);
    if (!parentUsername || !studentUsername) {
      return res.status(400).json({ error: "parentUsername and studentUsername are required" });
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

    if (!parent || !student) {
      return res.status(404).json({ error: "Active parent or student not found in this institute" });
    }

    const linkId = `${parent.id}__${student.id}`;
    const [linkRes] = await pool.query(
      `INSERT IGNORE INTO parent_child_links (id, institute_id, parent_membership_id, student_membership_id) VALUES (?, ?, ?, ?)`,
      [linkId, instituteId, parent.id, student.id]
    );
    const alreadyLinked = linkRes && linkRes.affectedRows === 0;
    return res.status(alreadyLinked ? 200 : 201).json({ ok: true, linkId, alreadyLinked });
  } catch (err) {
    return next(err);
  }
});

// POST /api/batches (OWNER / TEACHER / SUPER_ADMIN)
router.post("/batches", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const name = cleanText(req.body?.name, 120);
    const subject = cleanText(req.body?.subject, 80);
    const scheduleText = cleanText(req.body?.scheduleText, 120) || null;
    if (!name || !subject) {
      return res.status(400).json({ error: "Batch name and subject are required" });
    }

    let teacherMembershipId = null;
    if (req.session.activeRole === "TEACHER") {
      const [[selfTeacher]] = await pool.query(
        `SELECT id FROM memberships
         WHERE institute_id = ? AND user_id = ? AND role = 'TEACHER' AND status = 'ACTIVE'
         LIMIT 1`,
        [instituteId, req.session.userId]
      );
      if (!selfTeacher) {
        return res.status(403).json({ error: "Active teacher membership not found" });
      }
      teacherMembershipId = selfTeacher.id;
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
        if (!teacher) {
          return res.status(404).json({ error: "Active teacher not found in this institute" });
        }
        teacherMembershipId = teacher.id;
      }
    }

    const batchId = generateId("bat");
    await pool.query(
      `INSERT INTO batches (id, institute_id, name, subject, schedule_text, teacher_membership_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [batchId, instituteId, name, subject, scheduleText, teacherMembershipId]
    );
    return res.status(201).json({ ok: true, batchId, teacherMembershipId });
  } catch (err) {
    return next(err);
  }
});

// PATCH /api/batches/:batchId/assign-teacher (OWNER / SUPER_ADMIN)
router.patch("/batches/:batchId/assign-teacher", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const batchId = cleanText(req.params?.batchId, 64);
    const teacherRef = cleanText(req.body?.teacherMembershipId || req.body?.teacherUsername, 128);

    const [[batch]] = await pool.query(
      `SELECT id FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`,
      [batchId, instituteId]
    );
    if (!batch) {
      return res.status(404).json({ error: "Batch not found in this institute" });
    }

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
      if (!teacher) {
        return res.status(404).json({ error: "Active teacher not found in this institute" });
      }
      teacherMembershipId = teacher.id;
    }

    await pool.query(
      `UPDATE batches SET teacher_membership_id = ? WHERE id = ? AND institute_id = ?`,
      [teacherMembershipId, batchId, instituteId]
    );
    return res.json({ ok: true, batchId, teacherMembershipId });
  } catch (err) {
    return next(err);
  }
});

// POST /api/batches/:batchId/students (OWNER / TEACHER / SUPER_ADMIN)
router.post("/batches/:batchId/students", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;
    const batchId = cleanText(req.params?.batchId, 64);
    const studentRef = cleanText(req.body?.studentId || req.body?.studentUsername, 64);

    if (!batchId || !studentRef) {
      return res.status(400).json({ error: "batchId and studentUsername are required" });
    }

    const [[batch]] = await pool.query(
      `SELECT id FROM batches WHERE id = ? AND institute_id = ? LIMIT 1`,
      [batchId, instituteId]
    );
    if (!batch) return res.status(404).json({ error: "Batch not found in this institute" });

    const [[student]] = await pool.query(
      `SELECT m.id FROM memberships m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.institute_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
         AND (u.username = ? OR u.id = ? OR m.id = ?)
       LIMIT 1`,
      [instituteId, studentRef, studentRef, studentRef]
    );
    if (!student) return res.status(404).json({ error: "Active student not found in this institute" });

    const linkId = `${batch.id}__${student.id}`;
    const [resInsert] = await pool.query(
      `INSERT IGNORE INTO batch_students (id, institute_id, batch_id, student_membership_id) VALUES (?, ?, ?, ?)`,
      [linkId, instituteId, batch.id, student.id]
    );
    const alreadyAssigned = resInsert && resInsert.affectedRows === 0;
    return res.status(alreadyAssigned ? 200 : 201).json({ ok: true, batchId: batch.id, studentMembershipId: student.id, alreadyAssigned });
  } catch (err) {
    return next(err);
  }
});

// POST /api/fees (OWNER / SUPER_ADMIN)
router.post("/fees", requireAuth, requireRoles("OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const studentRef = cleanText(req.body?.studentId, 64);
    const title = cleanText(req.body?.title, 160);
    const rawAmount = req.body?.amountDue;
    const amountDue = Number(rawAmount);

    if (!studentRef || !title || !isPositiveNumber(rawAmount, 1000000) || amountDue <= 0) {
      return res.status(400).json({ error: "Valid studentId, title, and positive amountDue are required" });
    }

    const [[student]] = await pool.query(
      `SELECT m.id FROM memberships m INNER JOIN users u ON u.id = m.user_id
       WHERE m.institute_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
         AND (u.username = ? OR u.id = ? OR m.id = ?)
       LIMIT 1`,
      [instituteId, studentRef, studentRef, studentRef]
    );
    if (!student) return res.status(404).json({ error: "Active student not found in this institute" });

    const feeId = generateId("fee");
    await pool.query(
      `INSERT INTO fees (id, institute_id, student_membership_id, title, amount_due, status) VALUES (?, ?, ?, ?, ?, 'PENDING')`,
      [feeId, instituteId, student.id, title, Number(amountDue.toFixed(2))]
    );
    return res.status(201).json({ ok: true, feeId });
  } catch (err) {
    return next(err);
  }
});

// POST /api/fees/pay-upi (PARENT linked to student, OWNER, SUPER_ADMIN)
router.post("/fees/pay-upi", requireAuth, requireRoles("PARENT", "OWNER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const feeId = cleanText(req.body?.feeId, 64);
    const upiRef = cleanText(req.body?.upiRef, 120);
    if (!feeId || !isValidUpiRef(upiRef)) {
      return res.status(400).json({ error: "Valid feeId and UPI Ref (4-64 chars: letters, digits, /, -, _) are required" });
    }

    const [[fee]] = await pool.query(
      `SELECT id, institute_id, student_membership_id, status FROM fees WHERE id = ? LIMIT 1`,
      [feeId]
    );
    if (!fee) return res.status(404).json({ error: "Fee record not found" });

    if (req.session.activeRole === "PARENT") {
      if (fee.institute_id !== req.session.activeInstituteId) {
        return res.status(403).json({ error: "Forbidden" });
      }
      const [[link]] = await pool.query(
        `SELECT pcl.id FROM parent_child_links pcl
         INNER JOIN memberships pm ON pm.id = pcl.parent_membership_id
         WHERE pcl.institute_id = ? AND pcl.student_membership_id = ? AND pm.user_id = ? AND pm.role = 'PARENT' AND pm.status = 'ACTIVE'
         LIMIT 1`,
        [fee.institute_id, fee.student_membership_id, req.session.userId]
      );
      if (!link) return res.status(403).json({ error: "Forbidden: fee does not belong to linked child" });
    } else if (req.session.activeRole === "OWNER" && fee.institute_id !== req.session.activeInstituteId) {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (fee.status === "PAID") {
      return res.status(409).json({ error: "Fee already marked PAID" });
    }

    const [updateResult] = await pool.query(
      `UPDATE fees SET status = 'PAID', upi_ref = ?, paid_at = NOW() WHERE id = ? AND status = 'PENDING'`,
      [upiRef, feeId]
    );
    if (!updateResult || updateResult.affectedRows === 0) {
      return res.status(409).json({ error: "Fee already marked PAID" });
    }
    return res.json({ ok: true, feeId, status: "PAID" });
  } catch (err) {
    return next(err);
  }
});

// POST /api/tests/publish-marks (OWNER / TEACHER / SUPER_ADMIN)
router.post("/tests/publish-marks", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  const scope = resolveScopedInstitute(req);
  if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
  const instituteId = scope.instituteId;

  const title = cleanText(req.body?.title, 160);
  const rawMax = req.body?.maxMarks;
  const maxMarksInput = Number(rawMax);
  const studentRef = cleanText(req.body?.studentId, 64);
  const rawMarks = req.body?.marksObtained;
  const marksObtained = Number(rawMarks);

  if (!title || !studentRef || !isPositiveNumber(rawMax, 1000) || maxMarksInput <= 0 || !isPositiveNumber(rawMarks, 1000)) {
    return res.status(400).json({ error: "Valid title, studentId, maxMarks (>0), and marksObtained (>=0) are required" });
  }

  const conn = await pool.getConnection();
  let inTx = false;
  try {
    await conn.beginTransaction();
    inTx = true;

    const [[student]] = await conn.query(
      `SELECT m.id FROM memberships m INNER JOIN users u ON u.id = m.user_id
       WHERE m.institute_id = ? AND m.role = 'STUDENT' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE'
         AND (u.username = ? OR u.id = ? OR m.id = ?)
       LIMIT 1`,
      [instituteId, studentRef, studentRef, studentRef]
    );
    if (!student) {
      await conn.rollback();
      inTx = false;
      return res.status(404).json({ error: "Active student not found in this institute" });
    }

    let [[test]] = await conn.query(
      `SELECT id, max_marks FROM tests WHERE institute_id = ? AND title = ? LIMIT 1`,
      [instituteId, title]
    );
    if (test && Number(test.max_marks) !== maxMarksInput) {
      await conn.rollback();
      inTx = false;
      return res.status(400).json({
        error: `Test "${title}" already exists with maxMarks ${Number(test.max_marks)}. Please enter maxMarks as ${Number(test.max_marks)}.`
      });
    }
    const effectiveMaxMarks = test ? Number(test.max_marks) : maxMarksInput;
    if (marksObtained > effectiveMaxMarks) {
      await conn.rollback();
      inTx = false;
      return res.status(400).json({
        error: `Invalid marks: marksObtained (${marksObtained}) cannot exceed test maxMarks (${effectiveMaxMarks})`
      });
    }

    if (!test) {
      const testId = generateId("tst");
      await conn.query(
        `INSERT INTO tests (id, institute_id, title, max_marks, test_date) VALUES (?, ?, ?, ?, CURDATE())`,
        [testId, instituteId, title, Number(maxMarksInput.toFixed(2))]
      );
      test = { id: testId, max_marks: maxMarksInput };
    }

    const resultId = `${test.id}_${student.id}`;
    await conn.query(
      `INSERT INTO test_results (id, institute_id, test_id, student_membership_id, marks_obtained)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE marks_obtained = VALUES(marks_obtained)`,
      [resultId, instituteId, test.id, student.id, Number(marksObtained.toFixed(2))]
    );

    // Recompute competition ranks (1, 1, 3), topper flags, and percentiles for all students in the test
    const [allResults] = await conn.query(
      `SELECT id, marks_obtained FROM test_results WHERE test_id = ? ORDER BY marks_obtained DESC`,
      [test.id]
    );
    const total = allResults.length;
    const scores = allResults.map(r => Number(r.marks_obtained));
    const topScore = total > 0 ? scores[0] : 0;

    let currentRank = 1;
    for (let i = 0; i < total; i++) {
      const score = scores[i];
      if (i > 0 && score < scores[i - 1]) {
        currentRank = i + 1;
      }
      const strictlyBelow = scores.filter(s => s < score).length;
      const percentile = total <= 1 ? 100 : Number(((strictlyBelow / (total - 1)) * 100).toFixed(2));
      const isTopper = score === topScore;
      await conn.query(
        `UPDATE test_results SET rank_position = ?, percentile = ?, is_topper = ? WHERE id = ?`,
        [currentRank, percentile, isTopper, allResults[i].id]
      );
    }
    await conn.commit();
    inTx = false;

    return res.status(201).json({ ok: true, testId: test.id, maxMarks: effectiveMaxMarks });
  } catch (err) {
    if (inTx) await conn.rollback().catch(() => {});
    return next(err);
  } finally {
    conn.release();
  }
});

// GET /api/rank-room
router.get("/rank-room", requireAuth, async (req, res, next) => {
  try {
    const scope = resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const testId = cleanText(req.query?.testId, 64);
    const params = [instituteId];
    let filterSql = "";
    if (testId) {
      filterSql = " AND t.id = ?";
      params.push(testId);
    }

    const [entries] = await pool.query(
      `SELECT tr.rank_position, tr.marks_obtained, tr.percentile, tr.is_topper,
              t.id AS test_id, t.title AS test_title, t.max_marks, t.test_date,
              u.full_name, u.username
       FROM test_results tr
       INNER JOIN tests t ON t.id = tr.test_id
       INNER JOIN memberships m ON m.id = tr.student_membership_id
       INNER JOIN users u ON u.id = m.user_id
       WHERE tr.institute_id = ?${filterSql}
       ORDER BY t.test_date DESC, t.id DESC, tr.rank_position ASC, tr.marks_obtained DESC
       LIMIT 100`,
      params
    );
    return res.json({ entries });
  } catch (err) {
    return next(err);
  }
});

// POST /api/announcements (OWNER / TEACHER / SUPER_ADMIN)
router.post("/announcements", requireAuth, requireRoles("OWNER", "TEACHER", "SUPER_ADMIN"), async (req, res, next) => {
  try {
    const scope = resolveScopedInstitute(req);
    if (!scope.instituteId) return res.status(scope.errorStatus).json({ error: scope.errorMessage });
    const instituteId = scope.instituteId;

    const title = cleanText(req.body?.title, 160);
    const message = cleanText(req.body?.message, 1000);
    const targetRole = cleanText(req.body?.targetRole || "ALL", 20).toUpperCase();

    if (!title || !message || !["ALL", "TEACHER", "PARENT", "STUDENT"].includes(targetRole)) {
      return res.status(400).json({ error: "Valid title, message, and targetRole are required" });
    }

    const id = generateId("ann");
    await pool.query(
      `INSERT INTO announcements (id, institute_id, target_role, title, message) VALUES (?, ?, ?, ?, ?)`,
      [id, instituteId, targetRole, title, message]
    );
    return res.status(201).json({ ok: true, id });
  } catch (err) {
    return next(err);
  }
});

// POST /api/enquiries (public endpoint, rate limited)
router.post("/enquiries", async (req, res, next) => {
  try {
    const instituteId = cleanText(req.body?.instituteId, 64);
    const name = cleanText(req.body?.name, 120);
    const phone = cleanText(req.body?.phone, 20);
    const message = cleanText(req.body?.message, 500) || null;
    if (!instituteId || !name || !phone || !/^[+\d\s\-()]{7,20}$/.test(phone)) {
      return res.status(400).json({ error: "Valid instituteId, name, and phone number are required" });
    }
    const [[inst]] = await pool.query(
      `SELECT id FROM institutes WHERE id = ? AND status = 'ACTIVE' LIMIT 1`,
      [instituteId]
    );
    if (!inst) {
      return res.status(404).json({ error: "Active institute not found" });
    }
    const id = generateId("enq");
    await pool.query(
      `INSERT INTO enquiries (id, institute_id, name, phone, message) VALUES (?, ?, ?, ?, ?)`,
      [id, instituteId, name, phone, message]
    );
    return res.status(201).json({ ok: true, id });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
