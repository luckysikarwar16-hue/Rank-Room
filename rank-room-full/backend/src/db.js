const mysql = require("mysql2/promise");
const { sslConfig } = require("./utils/ssl");

// Free cloud tiers (e.g. Railway Free) stop a service after a few minutes without
// outbound traffic. Setting DB_MAX_IDLE (and optionally DB_IDLE_TIMEOUT_MS) closes idle
// pool connections so the app and database can sleep; the next request simply opens a
// fresh connection. Opt-in because mysql2's idle reaper timer keeps plain Node processes
// (tests, helper scripts) alive after the pool is no longer needed.
const idlePoolOptions = {};
if (process.env.DB_MAX_IDLE !== undefined || process.env.DB_IDLE_TIMEOUT_MS !== undefined) {
  idlePoolOptions.maxIdle = Number(process.env.DB_MAX_IDLE ?? 2);
  idlePoolOptions.idleTimeout = Number(process.env.DB_IDLE_TIMEOUT_MS ?? 30000);
}

const pool = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "rank_room",
  ssl: sslConfig(),
  waitForConnections: true,
  connectionLimit: 10,
  ...idlePoolOptions,
  queueLimit: 100,
  connectTimeout: 10000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  dateStrings: ["DATE", "DATETIME", "TIMESTAMP"],
  timezone: "Z",
  allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true"
});

pool.on("error", (err) => {
  console.error("[db] pool error:", err && err.code ? err.code : err);
});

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

module.exports = { pool, checkDb, closePool, sslConfig };
