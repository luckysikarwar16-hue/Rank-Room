/* Automatic database backups with checksum verification and retention pruning.
 * Default method is a self-contained pure-JS logical dump (no external binary needed);
 * if BACKUP_METHOD=mysqldump and MYSQLDUMP_PATH is available, mysqldump is used instead.
 * Dumps are restorable via the provided restoreBackup() or the mysql CLI. */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const mysql = require("mysql2/promise");
const { pool } = require("../db");
const { sslConfig } = require("./ssl");

function backupDir() {
  return path.resolve(process.env.BACKUP_DIR || path.join(__dirname, "..", "..", "backups"));
}

function sqlValue(v) {
  if (v === null || v === undefined) return "NULL";
  if (v instanceof Date) return mysql.escape(v.toISOString().slice(0, 19).replace("T", " "));
  if (Buffer.isBuffer(v)) return "0x" + v.toString("hex");
  if (typeof v === "object") return mysql.escape(JSON.stringify(v));
  return mysql.escape(v);
}

async function buildSqlDump(executor = pool, dbName = process.env.DB_NAME || "rank_room") {
  const escapedDb = mysql.escapeId(dbName);
  const [tables] = await executor.query(`SHOW TABLES FROM ${escapedDb}`);
  const tableNames = tables.map((row) => Object.values(row)[0]);
  const lines = [
    "-- Rank Room automatic logical backup",
    `-- Generated: ${new Date().toISOString()}`,
    `-- Database: ${dbName}`,
    "SET NAMES utf8mb4;",
    "SET FOREIGN_KEY_CHECKS=0;",
    ""
  ];
  for (const table of tableNames) {
    const id = mysql.escapeId(table);
    const [ddl] = await executor.query(`SHOW CREATE TABLE ${escapedDb}.${id}`);
    const createSql = Object.values(ddl[0] || {})[1];
    lines.push(`DROP TABLE IF EXISTS ${id};`);
    lines.push(`${createSql};`);
    const [rows] = await executor.query(`SELECT * FROM ${escapedDb}.${id}`);
    if (rows.length) {
      const cols = Object.keys(rows[0]).map((c) => mysql.escapeId(c)).join(", ");
      const chunks = [];
      for (const row of rows) {
        chunks.push("  (" + Object.values(row).map(sqlValue).join(", ") + ")");
      }
      lines.push(`INSERT INTO ${id} (${cols}) VALUES`);
      lines.push(chunks.join(",\n") + ";");
    }
    lines.push("");
  }
  lines.push("SET FOREIGN_KEY_CHECKS=1;");
  return { sql: lines.join("\n"), tableNames };
}

function runMysqldump(options) {
  const bin = options.mysqldumpPath || process.env.MYSQLDUMP_PATH || "mysqldump";
  const args = [
    `--host=${process.env.DB_HOST || "localhost"}`,
    `--port=${Number(process.env.DB_PORT || 3306)}`,
    `--user=${process.env.DB_USER || "root"}`,
    `--password=${process.env.DB_PASSWORD || ""}`,
    "--single-transaction",
    "--skip-triggers",
    "--no-tablespaces",
    "--default-character-set=utf8mb4",
    options.dbName
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    const chunks = [];
    let stderr = "";
    child.stdout.on("data", (d) => chunks.push(d));
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(chunks).toString("utf8"));
      else reject(new Error(`mysqldump failed (code ${code}): ${stderr.slice(0, 300)}`));
    });
  });
}

async function pruneBackups({ keep = 5, dir = backupDir() } = {}) {
  const [rows] = await pool.query(`SELECT id, file_path FROM backups ORDER BY created_at DESC, id DESC`);
  const stale = rows.slice(Math.max(0, Number(keep) || 5));
  let removed = 0;
  for (const row of stale) {
    await pool.query(`DELETE FROM backups WHERE id = ?`, [row.id]);
    try {
      const resolved = path.resolve(dir, path.basename(row.file_path));
      if (resolved.startsWith(path.resolve(dir)) && fs.existsSync(resolved)) fs.unlinkSync(resolved);
      removed += 1;
    } catch { /* file may already be gone */ }
  }
  return removed;
}

async function createAutomaticBackup(options = {}) {
  const dbName = options.dbName || process.env.DB_NAME || "rank_room";
  const dir = options.dir || backupDir();
  fs.mkdirSync(dir, { recursive: true });
  const method = options.method || process.env.BACKUP_METHOD || "js";
  let sql;
  let tableNames = [];
  if (method === "mysqldump") {
    sql = await runMysqldump(options);
  } else {
    const dump = await buildSqlDump(pool, dbName);
    sql = dump.sql;
    tableNames = dump.tableNames;
  }
  if (!sql || !/CREATE TABLE/i.test(sql)) throw new Error("Backup verification failed: empty or invalid SQL dump");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `rank_room_${dbName}_${stamp}.sql`;
  const filePath = path.join(dir, fileName);
  const tmpPath = filePath + ".tmp";
  fs.writeFileSync(tmpPath, sql, "utf8");
  fs.renameSync(tmpPath, filePath);
  const bytes = fs.readFileSync(filePath);
  const checksum = crypto.createHash("sha256").update(bytes).digest("hex");
  const id = "bak_" + crypto.randomBytes(8).toString("hex");
  await pool.query(
    `INSERT INTO backups (id, db_name, file_name, file_path, size_bytes, checksum, method, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'OK')`,
    [id, dbName, fileName, filePath, bytes.length, checksum, method]
  );
  await pruneBackups({ keep: options.keep, dir });
  return { id, dbName, fileName, filePath, sizeBytes: bytes.length, checksum, method, tables: tableNames.length };
}

async function listBackups(limit = 20) {
  const [rows] = await pool.query(
    `SELECT id, db_name, file_name, file_path, size_bytes, checksum, method, status, created_at
     FROM backups ORDER BY created_at DESC LIMIT ?`,
    [Math.min(100, Math.max(1, Number(limit) || 20))]
  );
  return rows;
}

function verifyBackup(entry) {
  if (!entry || !entry.file_path || !fs.existsSync(entry.file_path)) return false;
  const checksum = crypto.createHash("sha256").update(fs.readFileSync(entry.file_path)).digest("hex");
  return checksum === entry.checksum;
}

// Restore an internal SQL dump. Intended for operator-triggered auto-rollback, never public API.
async function restoreBackup(filePath, targetDbName = process.env.DB_NAME || "rank_room") {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(path.resolve(backupDir())) || !fs.existsSync(resolved)) {
    throw new Error("Backup file not found outside backup directory");
  }
  const sql = fs.readFileSync(resolved, "utf8");
  if (!/CREATE TABLE/i.test(sql)) throw new Error("Backup file is not a valid SQL dump");
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: targetDbName,
    ssl: sslConfig(),
    multipleStatements: true,
    allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true"
  });
  try {
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    await conn.query(sql);
    await conn.query("SET FOREIGN_KEY_CHECKS = 1");
    return { restored: true, targetDbName, bytes: Buffer.byteLength(sql) };
  } finally {
    await conn.end();
  }
}

function startBackupScheduler(options = {}) {
  if (startBackupScheduler._timer) return startBackupScheduler._timer;
  const intervalMs = Math.max(60000, Number(options.intervalMs || process.env.BACKUP_INTERVAL_MS || 6 * 60 * 60 * 1000));
  startBackupScheduler._timer = setInterval(() => {
    createAutomaticBackup(options)
      .then((b) => console.log(`[backup] created ${b.fileName} (${b.sizeBytes} bytes, sha256 ${b.checksum.slice(0, 12)})`))
      .catch((err) => console.error("[backup] failed:", err.message));
  }, intervalMs);
  startBackupScheduler._timer.unref();
  return startBackupScheduler._timer;
}

function stopBackupScheduler() {
  if (startBackupScheduler._timer) { clearInterval(startBackupScheduler._timer); startBackupScheduler._timer = null; }
}

module.exports = {
  backupDir,
  sqlValue,
  buildSqlDump,
  createAutomaticBackup,
  listBackups,
  verifyBackup,
  restoreBackup,
  pruneBackups,
  startBackupScheduler,
  stopBackupScheduler
};
