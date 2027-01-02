/* SUPER_ADMIN-only operational endpoints for observability and reliability controls.
 * Never exposed to institute-scoped roles. */

const express = require("express");
const { requireAuth, requireRoles } = require("../middleware/auth");
const { cache } = require("../utils/cache");
const { getPoolStats } = require("../db");
const queue = require("../utils/jobQueue");
const backup = require("../utils/backup");
const rollback = require("../utils/rollback");
const { deliveryBreaker } = require("../utils/delivery");
const { getRateLimitHealth } = require("../utils/rateLimitStore");
const { getLoginLockHealth } = require("../utils/loginLock");
const { resolveWorkerCount } = require("../utils/loadBalancer");

const router = express.Router();

router.get("/ops/infrastructure", requireAuth, requireRoles("SUPER_ADMIN"), async (_req, res, next) => {
  try {
    res.json({
      ok: true,
      process: { pid: process.pid, uptimeSeconds: Math.round(process.uptime()), nodeVersion: process.version },
      cache: cache.stats(),
      dbPool: getPoolStats(),
      rateLimits: getRateLimitHealth(),
      loginLock: getLoginLockHealth(),
      queue: await queue.getQueueStats(),
      circuitBreakers: { passwordResetDelivery: deliveryBreaker.getState() },
      backups: (await backup.listBackups(5)).map((b) => ({
        id: b.id, db_name: b.db_name, size_bytes: b.size_bytes, method: b.method,
        status: b.status, created_at: b.created_at, verified: backup.verifyBackup(b)
      })),
      config: {
        apiTimeoutMs: Number(process.env.API_TIMEOUT_MS || 30000),
        clusterWorkers: resolveWorkerCount(process.env.CLUSTER_WORKERS || 1),
        autoRollbackEnabled: process.env.AUTO_ROLLBACK === "true",
        redisConfigured: Boolean(process.env.REDIS_URL),
        jobWorkerEnabled: process.env.JOB_WORKER_ENABLED !== "false"
      }
    });
  } catch (err) { return next(err); }
});

router.get("/ops/queue/:jobId", requireAuth, requireRoles("SUPER_ADMIN"), async (req, res, next) => {
  try {
    const job = await queue.getJob(String(req.params.jobId || "").slice(0, 64));
    if (!job) return res.status(404).json({ error: "Job not found" });
    return res.json({ ok: true, job });
  } catch (err) { return next(err); }
});

router.post("/ops/backup", requireAuth, requireRoles("SUPER_ADMIN"), async (req, res, next) => {
  try {
    const mode = req.body?.mode === "async" ? "async" : "sync";
    if (mode === "async") {
      const jobId = await queue.enqueue("AUTO_BACKUP", { method: process.env.BACKUP_METHOD || "js" });
      return res.status(202).json({ ok: true, jobId, mode });
    }
    const result = await backup.createAutomaticBackup({ dir: backup.backupDir() });
    return res.status(201).json({ ok: true, backup: result });
  } catch (err) { return next(err); }
});

router.post("/ops/rollback", requireAuth, requireRoles("SUPER_ADMIN"), async (_req, res, next) => {
  try {
    if (process.env.AUTO_ROLLBACK !== "true" && process.env.ENABLE_OPS_ROLLBACK !== "true") {
      return res.status(403).json({ error: "Rollback is disabled (enable AUTO_ROLLBACK or ENABLE_OPS_ROLLBACK)" });
    }
    const result = await rollback.performAutoRollback({ targetDbName: process.env.DB_NAME || "rank_room" });
    if (!result.ok) return res.status(409).json({ ok: false, ...result });
    return res.json({ ok: true, ...result });
  } catch (err) { return next(err); }
});

module.exports = router;
