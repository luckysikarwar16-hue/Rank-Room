/* Idempotency keys for mutating API requests (POST/PUT/PATCH/DELETE).
 * Header: Idempotency-Key: <3..128 chars [A-Za-z0-9._:-]>
 * - Same key + same payload + same session/route -> exact cached status & body replayed
 *   with header "Idempotent-Replay: true" (no handler re-execution).
 * - Same key + different payload -> 409.
 * State is persisted in MySQL so replays work across cluster workers and restarts. */

const crypto = require("crypto");
const { pool } = require("../db");
const { hashSessionToken } = require("./security");

const IDEM_TTL_HOURS = 24;
const METHOD_MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function stableStringify(value) {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  if (typeof value === "object") {
    return "{" + Object.keys(value).sort()
      .map((k) => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function requestFingerprint(req) {
  const raw = `${req.method}|${req.baseUrl || ""}${req.path}|${stableStringify(req.body ?? {})}`;
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function scopeFor(req) {
  const token = req.headers["x-session-token"];
  return token ? hashSessionToken(String(token)).slice(0, 64) : "anon";
}

function routeFor(req) {
  return `${req.method} ${req.baseUrl || ""}${req.route?.path || req.path || ""}`.slice(0, 255);
}

async function cleanupExpired() {
  await pool.query(`DELETE FROM idempotency_keys WHERE expires_at < NOW() LIMIT 500`).catch(() => {});
}

function idempotencyMiddleware(req, res, next) {
  if (!METHOD_MUTATING.has(req.method)) return next();
  const keyRaw = req.headers["idempotency-key"];
  if (keyRaw === undefined || keyRaw === null || String(keyRaw).trim() === "") return next();
  const key = String(keyRaw).trim();
  if (!/^[A-Za-z0-9._:-]{3,128}$/.test(key)) {
    return res.status(400).json({ error: "Invalid Idempotency-Key header (3-128 chars: letters, digits, . _ : -)" });
  }
  if (String(keyRaw).length > 128) {
    return res.status(400).json({ error: "Invalid Idempotency-Key header" });
  }

  const scope = scopeFor(req);
  const route = routeFor(req);
  const hash = requestFingerprint(req);

  // Every awaited DB call below lives inside the try/catch, including pool.getConnection().
  // A pool rejection (for example POOL_ENQUEUELIMIT under a burst) must degrade to "fail open",
  // never become an unhandled rejection that terminates the Node process.
  (async () => {
    let conn = null;
    try {
      conn = await pool.getConnection();
      await conn.beginTransaction();
      await conn.query(
        `INSERT IGNORE INTO idempotency_keys (scope, route, idem_key, request_hash, expires_at)
         VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR))`,
        [scope, route, key, hash, IDEM_TTL_HOURS]
      );
      const [[row]] = await conn.query(
        `SELECT request_hash, status_code, response_json
         FROM idempotency_keys WHERE scope = ? AND route = ? AND idem_key = ? FOR UPDATE`,
        [scope, route, key]
      );
      await conn.commit();
      if (!row) throw new Error("Idempotency row disappeared");
      if (row.request_hash !== hash) {
        return res.status(409).json({ error: "Idempotency key was already used for a different request" });
      }
      if (row.status_code !== null && row.response_json !== null) {
        let body;
        try { body = JSON.parse(row.response_json); }
        catch { body = { error: "Stored idempotent response could not be decoded" }; }
        res.set("Idempotent-Replay", "true");
        return res.status(Number(row.status_code)).json(body);
      }

      // First execution: wrap res.json so the exact response is persisted before the client
      // receives it, making an immediate retry deterministic.
      const originalJson = res.json.bind(res);
      let saved = false;
      res.json = function (body) {
        saved = true;
        const status = this.statusCode;
        let serialized;
        try { serialized = JSON.stringify(body === undefined ? {} : body); }
        catch { serialized = null; }
        const send = () => {
          try { originalJson(body); }
          catch (err) { console.error("[idempotency] response send failed:", err && err.message ? err.message : err); }
        };
        if (serialized === null) {
          // Unserializable response: still deliver it, just skip caching.
          send();
          return this;
        }
        pool.query(
          `UPDATE idempotency_keys
           SET status_code = ?, response_json = ?, expires_at = DATE_ADD(NOW(), INTERVAL ? HOUR)
           WHERE scope = ? AND route = ? AND idem_key = ? AND request_hash = ?`,
          [status, serialized.slice(0, 3000000), IDEM_TTL_HOURS, scope, route, key, hash]
        ).catch((err) => console.error("[idempotency] failed to save response:", err && err.message ? err.message : err))
          .finally(send);
        return this;
      };
      res.once("close", () => {
        if (!saved && !res.writableEnded) {
          pool.query(`DELETE FROM idempotency_keys WHERE scope = ? AND route = ? AND idem_key = ? AND status_code IS NULL`,
            [scope, route, key]).catch(() => {});
        }
      });
      if (Math.random() < 0.01) cleanupExpired();
      return next();
    } catch (err) {
      if (conn) { try { await conn.rollback(); } catch { /* ignore */ } }
      console.error("[idempotency] error:", err && err.message ? err.message : err);
      if (!res.headersSent) return next(); // fail open: never block legitimate traffic
      return undefined;
    } finally {
      if (conn) conn.release();
    }
  })().catch((err) => {
    // Last-resort guard: the middleware must never produce an unhandled rejection.
    console.error("[idempotency] unexpected error:", err && err.message ? err.message : err);
    if (!res.headersSent) next();
  });
}

module.exports = { idempotencyMiddleware, stableStringify, requestFingerprint, scopeFor, routeFor, cleanupExpired };
