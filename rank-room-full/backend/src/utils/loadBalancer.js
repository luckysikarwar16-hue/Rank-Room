/* Multi-worker load balancing via Node's built-in cluster module.
 *
 * Enable with CLUSTER_WORKERS=2 (or "auto" to size to the available CPU count, capped at 8).
 * The primary forks workers (round-robin connection distribution on Linux), restarts
 * crashed workers with a crash-loop throttle, and forwards graceful shutdown on
 * SIGINT/SIGTERM. Each worker runs the normal Express app from src/server.js.
 *
 * An upstream reverse proxy (see deploy/nginx.conf) can distribute traffic across worker
 * ports or multiple hosts using /api/health (liveness) and /api/ready (readiness).
 * Sessions, idempotency keys and the job queue live in MySQL, and rate limits/login locks/
 * cache share Redis when REDIS_URL is set, so no sticky sessions are required.
 */

const cluster = require("cluster");
const os = require("os");

function resolveWorkerCount(raw = process.env.CLUSTER_WORKERS || 1) {
  const text = String(raw ?? "1").trim().toLowerCase();
  if (text === "auto") {
    const cpus = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
    return Math.max(1, Math.min(8, Number(cpus) || 1));
  }
  return Math.max(1, Math.min(32, Number(text) || 1));
}

function startCluster(options = {}) {
  const workers = resolveWorkerCount(options.workers ?? process.env.CLUSTER_WORKERS ?? 1);
  const entry = options.entry || require.main?.filename;

  // Single-process mode or cluster worker process: load the app and start it.
  if (workers <= 1 || !cluster.isPrimary) {
    const mod = entry ? require(entry) : null;
    if (mod && typeof mod.start === "function") mod.start();
    return { mode: workers <= 1 ? "single" : "worker", workers: 1 };
  }

  let shuttingDown = false;
  let recentRestarts = [];
  const forkWorker = () => {
    const worker = cluster.fork();
    return worker;
  };

  for (let i = 0; i < workers; i++) forkWorker();
  console.log(`[cluster] primary pid ${process.pid} started ${workers} worker(s)`);

  cluster.on("exit", (worker, code, signal) => {
    if (shuttingDown) {
      const alive = Object.values(cluster.workers || {}).filter((w) => w && !w.isDead());
      if (alive.length === 0) process.exit(0);
      return;
    }
    const now = Date.now();
    recentRestarts = recentRestarts.filter((at) => now - at < 10000);
    recentRestarts.push(now);
    console.warn(`[cluster] worker ${worker.process.pid} exited (code=${code}, signal=${signal})`);
    if (recentRestarts.length > 5) {
      console.error("[cluster] worker crash loop detected; waiting 30s before restarting");
      setTimeout(() => { if (!shuttingDown) forkWorker(); }, 30000).unref();
      return;
    }
    setTimeout(() => { if (!shuttingDown) forkWorker(); }, 250).unref();
  });

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[cluster] ${signal} received, stopping workers...`);
    const force = setTimeout(() => process.exit(1), 12000);
    force.unref();
    for (const worker of Object.values(cluster.workers)) {
      try { worker.process.kill("SIGTERM"); } catch { /* ignore */ }
    }
    const alive = Object.values(cluster.workers || {}).filter((w) => w && !w.isDead());
    if (alive.length === 0) process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  return { mode: "cluster", workers };
}

module.exports = { startCluster, resolveWorkerCount };
