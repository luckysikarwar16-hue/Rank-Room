/* Server-side caching: real Redis (RESP over TCP, zero external deps) with an automatic
 * in-memory LRU fallback when Redis is not configured or unreachable.
 * All cached payloads are private and keyed by session/role/institute; API responses still
 * carry Cache-Control: no-store so browsers and proxies never persist sensitive data. */

const net = require("net");

const CRLF = "\r\n";

function encodeResp(args) {
  const parts = [Buffer.from(`*${args.length}${CRLF}`, "utf8")];
  for (const arg of args) {
    const s = Buffer.isBuffer(arg) ? arg : Buffer.from(String(arg), "utf8");
    parts.push(Buffer.from(`$${s.length}${CRLF}`, "utf8"));
    parts.push(s, Buffer.from(CRLF, "utf8"));
  }
  return Buffer.concat(parts);
}

// Returns [value, consumedBytes] or null when the buffer holds an incomplete frame.
function parseRespFrame(buf, offset = 0) {
  if (offset >= buf.length) return null;
  const type = String.fromCharCode(buf[offset]);
  const lineEnd = buf.indexOf(CRLF, offset + 1);
  if (lineEnd === -1) return null;
  const line = buf.toString("utf8", offset + 1, lineEnd);
  const next = lineEnd + 2;

  if (type === "+" || type === "-") {
    const value = type === "-" ? new Error(line) : line;
    return [value, next - offset];
  }
  if (type === ":") return [Number(line), next - offset];
  if (type === "$") {
    const len = Number(line);
    if (len < 0) return [null, next - offset];
    const end = next + len + 2;
    if (buf.length < end) return null;
    return [buf.toString("utf8", next, next + len), end - offset];
  }
  if (type === "*") {
    const count = Number(line);
    if (count < 0) return [null, next - offset];
    const values = [];
    let cursor = next;
    for (let i = 0; i < count; i++) {
      const frame = parseRespFrame(buf, cursor);
      if (!frame) return null;
      values.push(frame[0]);
      cursor += frame[1];
    }
    return [values, cursor - offset];
  }
  throw new Error(`Unsupported RESP type: ${type}`);
}

class RespClient {
  constructor(url, options = {}) {
    const parsed = new URL(url);
    if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
      throw new Error(`Unsupported Redis URL protocol: ${parsed.protocol}`);
    }
    this.host = parsed.hostname || "127.0.0.1";
    this.port = Number(parsed.port || 6379);
    this.username = decodeURIComponent(parsed.username || "");
    this.password = decodeURIComponent(parsed.password || "");
    this.db = Number((parsed.pathname || "/").replace(/^\//, "")) || 0;
    this.commandTimeoutMs = Number(options.commandTimeoutMs) || 1500;
    this.connectTimeoutMs = Number(options.connectTimeoutMs) || 1200;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.queue = [];
    this.ready = false;
    this.closed = false;
    this.lastError = null;
    this._connecting = null;
  }

  _failPending(err) {
    const pending = this.queue.splice(0);
    for (const item of pending) {
      clearTimeout(item.timer);
      item.reject(err);
    }
  }

  connect() {
    if (this.ready && this.socket && !this.socket.destroyed) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error("Redis client is closed"));
    if (this._connecting) return this._connecting;
    this._connecting = new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      this.socket = socket;
      this.ready = false;
      let settled = false;
      const connectTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(new Error("Redis connection timed out"));
        }
      }, this.connectTimeoutMs);

      socket.once("connect", async () => {
        try {
          if (this.password) {
            const authArgs = this.username ? ["AUTH", this.username, this.password] : ["AUTH", this.password];
            await this._writeAndWait(authArgs);
          }
          if (this.db) await this._writeAndWait(["SELECT", String(this.db)]);
          clearTimeout(connectTimer);
          this.ready = true;
          this.lastError = null;
          settled = true;
          this._flushQueue();
          resolve();
        } catch (err) {
          clearTimeout(connectTimer);
          this.lastError = err.message;
          socket.destroy();
          if (!settled) { settled = true; reject(err); }
        }
      });

      socket.on("data", (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (this.queue.length) {
          let frame;
          try { frame = parseRespFrame(this.buffer); }
          catch (err) { this.lastError = err.message; this._failPending(err); socket.destroy(); return; }
          if (!frame) break;
          this.buffer = this.buffer.subarray(frame[1]);
          const item = this.queue.shift();
          clearTimeout(item.timer);
          if (frame[0] instanceof Error) item.reject(frame[0]);
          else item.resolve(frame[0]);
        }
      });

      socket.on("error", (err) => {
        this.lastError = err.message;
        if (!settled) {
          clearTimeout(connectTimer);
          settled = true;
          reject(err);
        }
        this.ready = false;
        this._failPending(err);
      });

      socket.on("close", () => {
        this.ready = false;
        this.socket = null;
        this.buffer = Buffer.alloc(0);
        this._failPending(new Error("Redis connection closed"));
      });
    }).finally(() => {
      this._connecting = null;
    });
    return this._connecting;
  }

  _flushQueue() {
    // AUTH/SELECT are written while the client is still connecting (ready=false), so gate
    // only on the socket being usable, not on this.ready.
    if (!this.socket || this.socket.destroyed) return;
    while (this.queue.length) {
      const item = this.queue[0];
      if (item.sent) break;
      item.sent = true;
      try { this.socket.write(encodeResp(item.args)); }
      catch (err) { this.queue.shift(); clearTimeout(item.timer); item.reject(err); }
    }
  }

  _writeAndWait(args) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.queue.findIndex((q) => q.resolve === resolve);
        if (idx === -1) return;
        this.queue.splice(idx, 1);
        const err = new Error("Redis command timed out");
        this.lastError = err.message;
        reject(err);
        // A timed-out command may still be in flight on the socket; close it so a late
        // reply cannot be matched to the next queued command.
        this.ready = false;
        if (this.socket) this.socket.destroy();
        this._failPending(err);
      }, this.commandTimeoutMs);
      this.queue.push({ args, resolve, reject, timer, sent: false });
      this._flushQueue();
    });
  }

  async send(args) {
    if (this.closed) throw new Error("Redis client is closed");
    if (!this.ready) await this.connect();
    return this._writeAndWait(args);
  }

  async get(key) {
    const v = await this.send(["GET", key]);
    return v === null || v === undefined ? null : String(v);
  }

  async set(key, value, ttlSec) {
    const args = ttlSec > 0 ? ["SET", key, value, "EX", String(Math.ceil(ttlSec))] : ["SET", key, value];
    const res = await this.send(args);
    return res === "OK" || res === true;
  }

  async del(key) {
    return Number(await this.send(["DEL", key])) > 0;
  }

  async ping() {
    return (await this.send(["PING"])) === "PONG";
  }

  async scanKeys(pattern) {
    const keys = new Set();
    let cursor = "0";
    for (let i = 0; i < 64; i++) {
      const [next, batch] = await this.send(["SCAN", cursor, "MATCH", pattern, "COUNT", "200"]);
      for (const k of batch || []) keys.add(String(k));
      cursor = String(next);
      if (cursor === "0") break;
    }
    return [...keys];
  }

  close() {
    this.closed = true;
    this._failPending(new Error("Redis client closed"));
    if (this.socket) { this.socket.destroy(); this.socket = null; }
    this.ready = false;
  }
}

class MemoryCache {
  constructor(maxEntries = 500) {
    this.maxEntries = Math.max(10, Number(maxEntries) || 500);
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) { this.misses += 1; return null; }
    if (entry.expiresAt && Date.now() > entry.expiresAt) {
      this.map.delete(key);
      this.misses += 1;
      return null;
    }
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key, value, ttlSec) {
    if (this.map.size >= this.maxEntries && !this.map.has(key)) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.delete(key);
    this.map.set(key, {
      value,
      expiresAt: ttlSec > 0 ? Date.now() + ttlSec * 1000 : 0
    });
    return true;
  }

  del(key) { return this.map.delete(key); }

  invalidatePrefix(prefix) {
    let removed = 0;
    for (const key of [...this.map.keys()]) {
      if (key.startsWith(prefix)) { this.map.delete(key); removed += 1; }
    }
    return removed;
  }

  get size() { return this.map.size; }
}

class CacheService {
  constructor(options = {}) {
    this.prefix = options.prefix || "rr:";
    this.defaultTtlSec = Number(options.defaultTtlSec) || 30;
    this.redisUrl = options.redisUrl !== undefined ? options.redisUrl : process.env.REDIS_URL;
    this.redis = null;
    this.memory = new MemoryCache(options.maxEntries);
    this.statsData = { hits: 0, misses: 0, sets: 0, invalidations: 0, redisErrors: 0 };
    this.lastBackend = "memory";
    if (this.redisUrl) {
      try {
        this.redis = new RespClient(this.redisUrl, {
          commandTimeoutMs: 1500,
          connectTimeoutMs: 3000,
          ...options
        });
      }
      catch (err) { console.error("[cache] invalid REDIS_URL:", err.message); this.redis = null; }
    }
  }

  _key(key) { return this.prefix + String(key); }

  async get(key) {
    const full = this._key(key);
    if (this.redis) {
      try {
        const raw = await this.redis.get(full);
        this.lastBackend = "redis";
        if (raw !== null) { this.statsData.hits += 1; return raw; }
        // Redis healthy but miss: do not fall back to stale memory data.
        this.statsData.misses += 1;
        return null;
      } catch (err) {
        this.statsData.redisErrors += 1;
        console.warn("[cache] Redis unavailable, using memory cache:", err.message);
      }
    }
    const val = this.memory.get(full);
    if (val !== null) this.statsData.hits += 1;
    else this.statsData.misses += 1;
    this.lastBackend = "memory";
    return val;
  }

  async set(key, value, ttlSec = this.defaultTtlSec) {
    const full = this._key(key);
    const ttl = Math.max(1, Math.min(3600, Number(ttlSec) || this.defaultTtlSec));
    const raw = typeof value === "string" ? value : JSON.stringify(value);
    this.memory.set(full, raw, ttl);
    this.statsData.sets += 1;
    if (this.redis) {
      try { await this.redis.set(full, raw, ttl); this.lastBackend = "redis"; return true; }
      catch (err) {
        this.statsData.redisErrors += 1;
        console.warn("[cache] Redis set failed, memory only:", err.message);
      }
    }
    this.lastBackend = "memory";
    return true;
  }

  async getJson(key) {
    const raw = await this.get(key);
    if (raw === null) return null;
    try { return JSON.parse(raw); }
    catch { return null; }
  }

  async setJson(key, value, ttlSec) { return this.set(key, value, ttlSec); }

  async del(key) {
    const full = this._key(key);
    this.memory.del(full);
    this.statsData.invalidations += 1;
    if (this.redis) {
      try { await this.redis.del(full); } catch { this.statsData.redisErrors += 1; }
    }
    return true;
  }

  async invalidatePrefix(prefix = "") {
    const full = this._key(prefix);
    const removed = this.memory.invalidatePrefix(full);
    this.statsData.invalidations += 1;
    if (this.redis) {
      try {
        const keys = await this.redis.scanKeys(full + "*");
        if (keys.length) await this.redis.send(["DEL", ...keys]);
      } catch (err) {
        this.statsData.redisErrors += 1;
        console.warn("[cache] Redis invalidation failed:", err.message);
      }
    }
    return removed;
  }

  async pingRedis() {
    if (!this.redis) return false;
    try { return await this.redis.ping(); }
    catch { return false; }
  }

  stats() {
    return {
      backend: this.redis && this.lastBackend === "redis" ? "redis" : "memory",
      redisConfigured: Boolean(this.redis),
      hits: this.statsData.hits,
      misses: this.statsData.misses,
      sets: this.statsData.sets,
      invalidations: this.statsData.invalidations,
      redisErrors: this.statsData.redisErrors,
      memoryEntries: this.memory.size
    };
  }

  async close() {
    if (this.redis) this.redis.close();
  }
}

const cache = new CacheService();

module.exports = { CacheService, RespClient, MemoryCache, encodeResp, parseRespFrame, cache };
