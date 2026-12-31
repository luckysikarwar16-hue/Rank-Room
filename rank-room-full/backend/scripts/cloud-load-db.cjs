#!/usr/bin/env node
/* Load the Rank Room schema and/or a data-only SQL file into a cloud MySQL database.
 *
 * Usage (run from the backend/ directory or anywhere):
 *   node backend/scripts/cloud-load-db.cjs schema [path/to/schema.sql]
 *   node backend/scripts/cloud-load-db.cjs data <path/to/data.sql>
 *   node backend/scripts/cloud-load-db.cjs verify
 *
 * Connection is read from MYSQL_URL / DATABASE_URL, or from DB_HOST, DB_PORT,
 * DB_USER, DB_PASSWORD, DB_NAME. When DB_SSL=true, TLS is enabled (same flags as
 * src/db.js: DB_SSL_CA, DB_SSL_REJECT_UNAUTHORIZED).
 */
const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });
const mysql = require("mysql2/promise");
const { sslConfig } = require("../src/utils/ssl");

function connectionOptions(extra = {}) {
  const url = process.env.MYSQL_URL || process.env.DATABASE_URL;
  if (url) {
    const u = new URL(url);
    return {
      host: u.hostname,
      port: Number(u.port || 3306),
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: decodeURIComponent(u.pathname.replace(/^\//, "")) || undefined,
      ssl: sslConfig(),
      allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true",
      ...extra
    };
  }
  return {
    host: process.env.DB_HOST || "localhost",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "rank_room",
    ssl: sslConfig(),
    allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true",
    ...extra
  };
}

function readSql(file) {
  // Several repo SQL files start with a UTF-8 BOM, which MySQL rejects as a syntax error.
  return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
}

function stripDatabaseStatements(sql) {
  return sql
    .replace(/CREATE\s+DATABASE[\s\S]*?;\s*/i, "")
    .replace(/^\s*USE\s+`?rank_room`?\s*;\s*$/im, "");
}

async function main() {
  const [cmd, file] = process.argv.slice(2);
  const repoRoot = path.resolve(__dirname, "..", "..");
  const conn = await mysql.createConnection(connectionOptions({ multipleStatements: true }));
  try {
    if (cmd === "schema") {
      const schemaPath = file || path.join(repoRoot, "database", "01_schema.sql");
      const sql = stripDatabaseStatements(readSql(schemaPath));
      await conn.query(sql);
      console.log("Schema loaded from", schemaPath);
    } else if (cmd === "data") {
      if (!file) throw new Error("data command needs a path to a data-only SQL file");
      const sql = readSql(path.resolve(file));
      await conn.query(sql);
      console.log("Data loaded from", file);
    } else if (cmd === "verify") {
      // report only
    } else {
      throw new Error("Usage: cloud-load-db.cjs <schema|data|verify> [file]");
    }
    const [tables] = await conn.query("SHOW TABLES");
    const names = tables.map((row) => Object.values(row)[0]).sort();
    console.log("Tables (" + names.length + "):", names.join(", "));
    if (cmd === "verify") {
      for (const t of ["institutes", "users", "memberships", "tests", "test_results", "fees", "announcements"]) {
        if (!names.includes(t)) continue;
        const [[row]] = await conn.query("SELECT COUNT(*) AS c FROM `" + t + "`");
        console.log("  " + t + ":", row.c);
      }
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("cloud-load-db failed:", err && err.code ? err.code + " " : "", err && err.message ? err.message : err);
  process.exit(1);
});
