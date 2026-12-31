/* PM2 ecosystem for Rank Room (load balanced cluster + automatic recovery).
 * Usage: pm2 start deploy/pm2.config.cjs && pm2 save
 * Enable Redis-backed cache store via REDIS_URL and regular backups via
 * BACKUP_SCHEDULER_ENABLED=true, BACKUP_INTERVAL_MS=21600000. */
module.exports = {
  apps: [
    {
      name: "rank-room",
      script: "backend/src/cluster.js",
      cwd: ".",
      instances: 2,
      exec_mode: "cluster",
      max_memory_restart: "350M",
      autorestart: true,
      restart_delay: 1000,
      env: {
        NODE_ENV: "production",
        CLUSTER_WORKERS: "2",
        API_TIMEOUT_MS: "30000",
        JOB_WORKER_ENABLED: "true",
        BACKUP_SCHEDULER_ENABLED: "true",
        AUTO_ROLLBACK: "false"
      }
    }
  ]
};
