/* Rate-limit stores for express-rate-limit.
 *
 * - With REDIS_URL set, each limiter uses its own namespaced Redis store so every API
 *   process / cluster worker enforces one shared limit. Every Redis call is wrapped in a
 *   circuit breaker; when Redis is slow, down or the breaker is OPEN the store fails fast
 *   to an in-process memory store (requests are never rejected because of a Redis outage).
 * - Without REDIS_URL, a lightweight in-process store is used (single-process deployments).
 *
 * Each limiter gets its own store instance because express-rate-limit forbids sharing one
 * store object across limiters.
 */

const { CircuitBreaker, CircuitOpenError } = require("./circuitBreaker");
const { getSharedRedis } = require("./redis");

const INCR_LUA = [
  "local current = redis.call('INCR', KEYS[1])",
  "local ttl = redis.call('PTTL', KEYS[1])",
  "if ttl < 0 then",
  "  redis.call('PEXPIRE', KEYS[1], ARGV[1])",
  "  ttl = tonumber(ARGV[1])",
  "end",
  "return {current, ttl}"
].join("\n");

const DECR_LUA = [
  "local current = tonumber(redis.call('GET', KEYS[1]) or '0')",
  "if current > 0 then",
  "  return redis.call('DECR', KEYS[1])",
  "end",
  "return 0"
].join("\n");

class MemoryRateLimitStore {
  constructor(options = {}) {
    this.localKeys = true;
    this.windowMs = Number(options.windowMs) || 60000;
    this.maxEntries = Math.max(100, Number(options.maxEntries) || 10000);
    this.pruneAt = Math.max(50, Math.floor(this.maxEntries / 2));
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.hits = new Map();
  }

  init(options = {}) {
    if (options.windowMs) this.windowMs = Number(options.windowMs);
  }

  _prune(now) {
    if (this.hits.size < this.pruneAt) return;
    for (const [key, entry] of this.hits) {
      if (entry.resetTime.getTime() <= now) this.hits.delete(key);
    }
    while (this.hits.size >= this.maxEntries) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
  }

  async increment(key) {
    const now = this.now();
    const existing = this.hits.get(key);
    if (!existing || existing.resetTime.getTime() <= now) {
      this._prune(now);
      const entry = { totalHits: 1, resetTime: new Date(now + this.windowMs) };
      this.hits.set(key, entry);
      return { totalHits: entry.totalHits, resetTime: entry.resetTime };
    }
    existing.totalHits += 1;
    return { totalHits: existing.totalHits, resetTime: existing.resetTime };
  }

  async decrement(key) {
    const entry = this.hits.get(key);
    if (entry && entry.totalHits > 0) entry.totalHits -= 1;
  }

  async resetKey(key) {
    this.hits.delete(key);
  }

  async get(key) {
    const entry = this.hits.get(key);
    if (!entry) return undefined;
    if (entry.resetTime.getTime() <= this.now()) {
      this.hits.delete(key);
      return undefined;
    }
    return { totalHits: entry.totalHits, resetTime: entry.resetTime };
  }
}

class RedisRateLimitStore {
  constructor(options = {}) {
    this.localKeys = false;
    this.name = options.name || "redis";
    this.prefix = options.prefix || `rr:rl:${this.name}:`;
    this.windowMs = Number(options.windowMs) || 60000;
    this.fallback = options.fallback || new MemoryRateLimitStore({ windowMs: this.windowMs });
    this.breaker = options.breaker || new CircuitBreaker({
      name: `rate-limit-redis:${this.name}`,
      failureThreshold: Number(options.failureThreshold || 3),
      resetTimeoutMs: Number(options.resetTimeoutMs || 15000),
      now: options.now
    });
    this.client = options.client !== undefined ? options.client : null;
    this._usesSharedClient = options.client === undefined;
    this.stats = { redisHits: 0, fallbackHits: 0, errors: 0, lastError: null };
  }

  init(options = {}) {
    if (options.windowMs) this.windowMs = Number(options.windowMs);
    this.fallback.init(options);
  }

  _getClient() {
    if (!this._usesSharedClient) return this.client;
    return getSharedRedis();
  }

  _noteError(err) {
    this.stats.errors += 1;
    this.stats.lastError = err && err.message ? err.message : String(err);
    if (this.stats.errors === 1 || this.stats.errors % 50 === 0) {
      console.warn(`[rate-limit:${this.name}] Redis unavailable (${this.stats.lastError}); using memory fallback`);
    }
  }

  async increment(key) {
    const client = this._getClient();
    if (!client) {
      this.stats.fallbackHits += 1;
      return this.fallback.increment(key);
    }
    try {
      const reply = await this.breaker.execute(() =>
        client.send(["EVAL", INCR_LUA, "1", this.prefix + key, String(Math.max(1, this.windowMs))])
      );
      const totalHits = Number(Array.isArray(reply) ? reply[0] : reply) || 1;
      const ttlMs = Number(Array.isArray(reply) ? reply[1] : this.windowMs) || this.windowMs;
      this.stats.redisHits += 1;
      // Keep the fallback warm so a Redis outage mid-window continues from this count.
      await this.fallback.increment(key);
      return { totalHits, resetTime: new Date(Date.now() + Math.max(1, ttlMs)) };
    } catch (err) {
      if (!(err instanceof CircuitOpenError)) this._noteError(err);
      this.stats.fallbackHits += 1;
      return this.fallback.increment(key);
    }
  }

  async decrement(key) {
    await this.fallback.decrement(key);
    const client = this._getClient();
    if (!client) return;
    try {
      await this.breaker.execute(() => client.send(["EVAL", DECR_LUA, "1", this.prefix + key]));
    } catch (err) {
      if (!(err instanceof CircuitOpenError)) this._noteError(err);
    }
  }

  async resetKey(key) {
    await this.fallback.resetKey(key);
    const client = this._getClient();
    if (!client) return;
    try {
      await this.breaker.execute(() => client.send(["DEL", this.prefix + key]));
    } catch (err) {
      if (!(err instanceof CircuitOpenError)) this._noteError(err);
    }
  }

  async get(key) {
    const client = this._getClient();
    if (client) {
      try {
        const raw = await this.breaker.execute(() => client.send(["GET", this.prefix + key]));
        if (raw === null || raw === undefined) return undefined;
        return { totalHits: Number(raw) || 0, resetTime: undefined };
      } catch (err) {
        if (!(err instanceof CircuitOpenError)) this._noteError(err);
      }
    }
    return this.fallback.get(key);
  }
}

const registry = new Map();

function createRateLimitStore(name, options = {}) {
  const windowMs = Number(options.windowMs) || Number(process.env.RATE_LIMIT_WINDOW_MS || 60000);
  let store;
  if (process.env.REDIS_URL) {
    store = new RedisRateLimitStore({
      name,
      prefix: `rr:rl:${name}:`,
      windowMs,
      failureThreshold: Number(process.env.RATE_LIMIT_BREAKER_THRESHOLD || 3),
      resetTimeoutMs: Number(process.env.RATE_LIMIT_BREAKER_RESET_MS || 15000)
    });
  } else {
    store = new MemoryRateLimitStore({ windowMs });
  }
  store.init({ windowMs });
  registry.set(name, store);
  return store;
}

function getRateLimitHealth() {
  const limiters = [];
  for (const [name, store] of registry) {
    const isRedis = store instanceof RedisRateLimitStore;
    limiters.push({
      name,
      backend: isRedis ? "redis+memory-fallback" : "memory",
      windowMs: store.windowMs,
      stats: isRedis ? { ...store.stats } : null,
      circuitBreaker: isRedis ? store.breaker.getState() : null
    });
  }
  return { redisConfigured: Boolean(process.env.REDIS_URL), limiters };
}

function resetRateLimitRegistry() {
  registry.clear();
}

module.exports = {
  MemoryRateLimitStore,
  RedisRateLimitStore,
  createRateLimitStore,
  getRateLimitHealth,
  resetRateLimitRegistry,
  INCR_LUA,
  DECR_LUA
};
