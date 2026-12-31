/* Automatic rollback: health-gated release watchdog with verified-backup restore.
 * Only activates when AUTO_ROLLBACK=true; default is observe-only (safe for local/QA).
 * Decisions are pure functions so they can be exhaustively unit-tested without touching MySQL. */

const { createAutomaticBackup, listBackups, restoreBackup, verifyBackup, backupDir } = require("./backup");

function evaluateRollback({ readyOk, consecutiveFailures = 0, threshold = 3, autoEnabled = false }) {
  if (!autoEnabled) return { rollback: false, reason: "disabled" };
  if (readyOk) return { rollback: false, reason: "healthy" };
  if (consecutiveFailures < Math.max(1, Number(threshold) || 3)) {
    return { rollback: false, reason: "below-threshold" };
  }
  return { rollback: true, reason: "readiness-failures" };
}

async function findLatestVerifiedBackup(limit = 20) {
  const rows = await listBackups(limit);
  return rows.find((r) => r.status === "OK" && verifyBackup(r)) || null;
}

async function performAutoRollback(options = {}) {
  const backup = await findLatestVerifiedBackup(options.limit);
  if (!backup) return { ok: false, reason: "no-verified-backup" };
  // Take a safety snapshot of the failing state before restoring.
  let safetyBackup = null;
  try { safetyBackup = await createAutomaticBackup({ method: "js", ...options }); }
  catch (err) { console.error("[rollback] safety snapshot failed:", err.message); }
  const restored = await restoreBackup(backup.file_path, options.targetDbName);
  return { ok: true, restoredFrom: backup.id, safetyBackup: safetyBackup && safetyBackup.id, restored };
}

function startRollbackWatchdog(options = {}) {
  if (startRollbackWatchdog._timer) return startRollbackWatchdog._timer;
  if (process.env.AUTO_ROLLBACK !== "true") return null;
  const enabled = process.env.AUTO_ROLLBACK === "true";
  const threshold = Math.max(1, Number(options.threshold || process.env.ROLLBACK_FAILURE_THRESHOLD || 3));
  const probeUrl = options.probeUrl || `http://127.0.0.1:${process.env.PORT || 3000}/api/ready`;
  const token = options.token || process.env.ROLLBACK_PROBE_TOKEN || "";
  let failures = 0;
  let inRollback = false;
  startRollbackWatchdog._timer = setInterval(async () => {
    if (inRollback) return;
    let readyOk = false;
    try {
      const headers = token ? { "x-session-token": token } : {};
      const res = await fetch(probeUrl, { headers, signal: AbortSignal.timeout(3000) });
      readyOk = res.status === 200;
    } catch { readyOk = false; }
    failures = readyOk ? 0 : failures + 1;
    const decision = evaluateRollback({ readyOk, consecutiveFailures: failures, threshold, autoEnabled: enabled });
    if (!decision.rollback) return;
    inRollback = true;
    try {
      const result = await performAutoRollback({ targetDbName: process.env.DB_NAME || "rank_room", dir: backupDir() });
      console.error("[rollback] auto-rollback executed:", JSON.stringify(result));
      failures = 0;
    } catch (err) {
      console.error("[rollback] auto-rollback failed:", err.message);
    } finally {
      inRollback = false;
    }
  }, Math.max(5000, Number(options.intervalMs) || 30000));
  startRollbackWatchdog._timer.unref();
  return startRollbackWatchdog._timer;
}

function stopRollbackWatchdog() {
  if (startRollbackWatchdog._timer) { clearInterval(startRollbackWatchdog._timer); startRollbackWatchdog._timer = null; }
}

module.exports = {
  evaluateRollback,
  findLatestVerifiedBackup,
  performAutoRollback,
  startRollbackWatchdog,
  stopRollbackWatchdog
};
