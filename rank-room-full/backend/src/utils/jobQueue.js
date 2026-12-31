/* Durable MySQL-backed background job queue ("kaam ka queue").
 * Enqueue from request handlers; a single worker loop claims due jobs atomically, runs
 * registered handlers, retries transient failures with exponential backoff and records results.
 * Survives process restarts because all state lives in the background_jobs table. */

const crypto = require("crypto");
const { pool } = require("../db");

const INSTANCE_ID = `${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
const DEFAULT_MAX_ATTEMPTS = 3;

function makeId() { return "job_" + crypto.randomBytes(10).toString("hex"); }

function backoffSeconds(attempt, base = 5) {
  return Math.min(300, base * Math.pow(2, Math.max(0, attempt - 1)));
}

async function enqueue(jobType, payload = {}, options = {}) {
  const id = options.id || makeId();
  const maxAttempts = Math.max(1, Math.min(10, Number(options.maxAttempts) || DEFAULT_MAX_ATTEMPTS));
  const delaySec = Math.max(0, Number(options.delaySec) || 0);
  await pool.query(
    `INSERT INTO background_jobs (id, job_type, payload_json, status, max_attempts, run_after)
     VALUES (?, ?, ?, 'QUEUED', ?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
    [id, String(jobType), JSON.stringify(payload ?? {}), maxAttempts, delaySec]
  );
  return id;
}

// Claim one due job atomically. FOR UPDATE SKIP LOCKED lets multiple cluster workers
// claim different jobs without duplication (MySQL 8+).
async function claimNext() {
  const conn = await pool.getConnection();
  let inTx = false;
  try {
    await conn.beginTransaction();
    inTx = true;
    const [[job]] = await conn.query(
      `SELECT id, job_type, payload_json, attempts, max_attempts
       FROM background_jobs
       WHERE status = 'QUEUED' AND run_after <= NOW()
       ORDER BY run_after ASC, created_at ASC
       LIMIT 1 FOR UPDATE SKIP LOCKED`
    );
    if (!job) {
      await conn.commit();
      inTx = false;
      return null;
    }
    await conn.query(
      `UPDATE background_jobs
       SET status = 'RUNNING', attempts = attempts + 1, locked_by = ?, locked_at = NOW()
       WHERE id = ?`,
      [INSTANCE_ID, job.id]
    );
    await conn.commit();
    inTx = false;
    let payload = {};
    try { payload = typeof job.payload_json === "string" ? JSON.parse(job.payload_json) : (job.payload_json || {}); }
    catch { payload = {}; }
    return {
      id: job.id,
      type: job.job_type,
      payload,
      attempts: job.attempts + 1,
      maxAttempts: job.max_attempts
    };
  } catch (err) {
    if (inTx) await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

async function completeJob(id, result) {
  await pool.query(
    `UPDATE background_jobs
     SET status = 'DONE', result_json = ?, last_error = NULL, locked_by = NULL, locked_at = NULL
     WHERE id = ?`,
    [JSON.stringify(result === undefined ? { ok: true } : result).slice(0, 60000), id]
  );
}

async function failJob(job, err) {
  const message = err && err.message ? String(err.message).slice(0, 2000) : String(err);
  if (job.attempts < job.maxAttempts) {
    const delay = backoffSeconds(job.attempts);
    await pool.query(
      `UPDATE background_jobs
       SET status = 'QUEUED', run_after = DATE_ADD(NOW(), INTERVAL ? SECOND), last_error = ?,
           locked_by = NULL, locked_at = NULL
       WHERE id = ?`,
      [delay, message, job.id]
    );
  } else {
    await pool.query(
      `UPDATE background_jobs
       SET status = 'FAILED', last_error = ?, locked_by = NULL, locked_at = NULL
       WHERE id = ?`,
      [message, job.id]
    );
  }
}

// Process up to maxJobs due jobs; returns { processed, succeeded, failed }.
async function drainOnce(handlers, { maxJobs = 10 } = {}) {
  const stats = { processed: 0, succeeded: 0, failed: 0 };
  for (let i = 0; i < maxJobs; i++) {
    let job;
    try { job = await claimNext(); }
    catch (err) {
      if (err && (err.code === "ER_LOCK_WAIT_TIMEOUT" || err.code === "ER_LOCK_DEADLOCK")) break;
      throw err;
    }
    if (!job) break;
    stats.processed += 1;
    const handler = handlers[job.type];
    try {
      if (typeof handler !== "function") throw new Error(`No handler registered for job type: ${job.type}`);
      const result = await handler(job.payload, job);
      await completeJob(job.id, result);
      stats.succeeded += 1;
    } catch (err) {
      await failJob(job, err).catch(() => {});
      stats.failed += 1;
    }
  }
  return stats;
}

async function recoverStaleJobs(staleMinutes = 10) {
  const [res] = await pool.query(
    `UPDATE background_jobs
     SET status = 'QUEUED', run_after = NOW(), locked_by = NULL, locked_at = NULL,
         last_error = 'Worker restarted before completing job'
     WHERE status = 'RUNNING' AND locked_at < DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
    [Math.max(1, Number(staleMinutes) || 10)]
  );
  return res.affectedRows || 0;
}

async function getJob(id) {
  const [[job]] = await pool.query(
    `SELECT id, job_type, status, attempts, max_attempts, run_after, last_error, created_at, updated_at
     FROM background_jobs WHERE id = ? LIMIT 1`,
    [id]
  );
  return job || null;
}

async function getQueueStats() {
  const [rows] = await pool.query(
    `SELECT status, COUNT(*) AS count FROM background_jobs GROUP BY status`
  );
  const stats = { QUEUED: 0, RUNNING: 0, DONE: 0, FAILED: 0 };
  for (const r of rows) stats[r.status] = Number(r.count);
  return stats;
}

function startWorker(handlers, { intervalMs = 1000, maxJobs = 10, staleMinutes = 10 } = {}) {
  if (startWorker._timer) return startWorker._timer;
  let busy = false;
  recoverStaleJobs(staleMinutes).catch(() => {});
  startWorker._timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await drainOnce(handlers, { maxJobs }); }
    catch (err) { console.error("[queue] worker error:", err.message); }
    finally { busy = false; }
  }, Math.max(100, Number(intervalMs) || 1000));
  startWorker._timer.unref();
  return startWorker._timer;
}

function stopWorker() {
  if (startWorker._timer) { clearInterval(startWorker._timer); startWorker._timer = null; }
}

module.exports = {
  INSTANCE_ID,
  enqueue,
  claimNext,
  completeJob,
  failJob,
  drainOnce,
  recoverStaleJobs,
  getJob,
  getQueueStats,
  startWorker,
  stopWorker,
  backoffSeconds
};
