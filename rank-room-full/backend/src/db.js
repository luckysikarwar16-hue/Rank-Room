const mysql = require("mysql2/promise");
const { sslConfig } = require("./utils/ssl");

function intFromEnv(env, name, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER, allowZero = false } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return fallback;
  if (value < 0) return fallback;
  if (!allowZero && value < min) return fallback;
  return Math.max(min, Math.min(max, value));
}

// Connection-pool tuning via environment variables. Defaults match the original pool
// (10 connections, 100 queued requests, 10s connect timeout) so existing deployments keep
// working without setting anything.
function buildPoolOptions(env = process.env) {
  const options = {
    waitForConnections: env.DB_WAIT_FOR_CONNECTIONS !== "false",
    connectionLimit: intFromEnv(env, "DB_CONNECTION_LIMIT", 10, { min: 1, max: 100 }),
    queueLimit: intFromEnv(env, "DB_QUEUE_LIMIT", 100, { min: 0, max: 100000, allowZero: true }),
    connectTimeout: intFromEnv(env, "DB_CONNECT_TIMEOUT_MS", 10000, { min: 500, max: 120000 }),
    enableKeepAlive: env.DB_KEEP_ALIVE !== "false",
    keepAliveInitialDelay: 10000,
    dateStrings: ["DATE", "DATETIME", "TIMESTAMP"],
    timezone: "Z",
    allowPublicKeyRetrieval: env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true"
  };
  // Free cloud tiers (e.g. Railway Free) stop a service after a few minutes without
  // outbound traffic. Setting DB_MAX_IDLE (and optionally DB_IDLE_TIMEOUT_MS) closes idle
  // pool connections so the app and database can sleep; the next request simply opens a
  // fresh connection. Opt-in because mysql2's idle reaper timer keeps plain Node processes
  // (tests, helper scripts) alive after the pool is no longer needed.
  if (env.DB_MAX_IDLE !== undefined || env.DB_IDLE_TIMEOUT_MS !== undefined) {
    options.maxIdle = Number(env.DB_MAX_IDLE ?? 2);
    options.idleTimeout = Number(env.DB_IDLE_TIMEOUT_MS ?? 30000);
  }
  return options;
}

const pool = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "rank_room",
  ssl: sslConfig(),
  ...buildPoolOptions(process.env)
});

pool.on("error", (err) => {
  console.error("[db] pool error:", err && err.code ? err.code : err);
});

function getPoolStats() {
  try {
    const core = pool.pool || pool;
    const config = core.config || {};
    const all = Array.isArray(core._allConnections) ? core._allConnections.length : 0;
    const free = Array.isArray(core._freeConnections) ? core._freeConnections.length : 0;
    const queued = Array.isArray(core._connectionQueue) ? core._connectionQueue.length : 0;
    const defaults = buildPoolOptions(process.env);
    return {
      totalConnections: all,
      activeConnections: Math.max(0, all - free),
      freeConnections: free,
      queuedRequests: queued,
      connectionLimit: Number(config.connectionLimit) || defaults.connectionLimit,
      queueLimit: config.queueLimit !== undefined ? Number(config.queueLimit) : defaults.queueLimit,
      waitForConnections: config.waitForConnections !== undefined ? Boolean(config.waitForConnections) : defaults.waitForConnections,
      connectTimeoutMs: Number(config.connectTimeout) || defaults.connectTimeout
    };
  } catch {
    return { totalConnections: 0, activeConnections: 0, freeConnections: 0, queuedRequests: 0 };
  }
}

async function checkDb() {
  try {
    const [rows] = await pool.query("SELECT 1 AS ok");
    return rows.length > 0;
  } catch {
    return false;
  }
}

async function closePool() {
  try {
    await pool.end();
  } catch {
    // ignore shutdown errors
  }
}

module.exports = { pool, checkDb, closePool, sslConfig, buildPoolOptions, getPoolStats };
