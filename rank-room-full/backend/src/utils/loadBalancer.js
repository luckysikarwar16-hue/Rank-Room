/* Multi-worker load balancing via Node's built-in cluster module.
 * Enable with CLUSTER_WORKERS=2 (or more). The primary forks workers, restarts crashed
 * workers with a throttle, and performs graceful shutdown on SIGINT/SIGTERM.
 * An upstream reverse proxy (see deploy/nginx.conf) distributes traffic across workers
 * or multiple hosts using /api/health (liveness) and /api/ready (readiness). */

const cluster = require("cluster");

function startCluster(options = {}) {
  const workers = Math.max(1, Math.min(32, Number(options.workers || process.env.CLUSTER_WORKERS || 1)));
  const entry = options.entry || require.main?.filename;

  if (workers <= 1 || !cluster.isPrimary) {
    if (entry) require(entry);
    return { mode: "single", workers: 1 };
  }

  let shuttingDown = false;
  const restarts = new Map();
  const forkWorker = () => {
    const worker = cluster.fork();
    restarts.set(worker.id, { at: Date.now(), count: (restarts.get(worker.id)?.count || 0) + 1 });
    return worker;
  };

  for (let i = 0; i < workers; i++) forkWorker();

  cluster.on("exit", (worker, code, signal) => {
    if (shuttingDown) return;
    const info = restarts.get(worker.id) || { at: 0, count: 0 };
    const recent = Date.now() - info.at < 10000;
    const count = recent ? info.count : 0;
    console.warn(`[cluster] worker ${worker.process.pid} exited (code=${code}, signal=${signal})`);
    if (count >= 5) {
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
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  return { mode: "cluster", workers };
}

module.exports = { startCluster };
