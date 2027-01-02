/* Per-username + client-IP login failure backoff with a temporary lock.
 *
 * Keying the lock by BOTH the normalised username and the client IP means a failed-login
 * burst from one IP can only lock that IP out for that username; another network can still
 * sign in, so an attacker cannot globally lock a known account (e.g. admin_super) out of
 * the service. The per-IP auth limiter in server.js still bounds distributed guessing.
 *
 * With REDIS_URL configured, failure counters and locks live in Redis so every API process
 * or cluster worker sees the same lock (protected by a circuit breaker). Without Redis, or
 * while Redis is unavailable, an in-process map is used as a fail-open/fallback store.
 */

const crypto = require("crypto");
const { CircuitBreaker, CircuitOpenError } = require("./circuitBreaker");
const { getSharedRedis } = require("./redis");

const LOGIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const KEY_PREFIX = "rr:login:";

const RECORD_LUA = [
  "local count = redis.call('INCR', KEYS[1])",
  "local ttl = redis.call('PTTL', KEYS[1])",
  "if ttl < 0 then",
  "  redis.call('PEXPIRE', KEYS[1], ARGV[1])",
  "end",
  "if count >= tonumber(ARGV[2]) then",
  "  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])",
  "end",
  "return count"
].join("\n");

const memory = new Map();
const breaker = new CircuitBreaker({
  name: "login-lock-redis",
  failureThreshold: Number(process.env.LOGIN_LOCK_BREAKER_THRESHOLD || 3),
  resetTimeoutMs: Number(process.env.LOGIN_LOCK_BREAKER_RESET_MS || 15000)
});
const stats = { redisHits: 0, fallbackHits: 0, errors: 0, lastError: null };

function memoryKey(username, ip) {
  return `${String(username)}\u0000${String(ip || "unknown")}`;
}

function failKey(username, ip) {
  const hash = crypto.createHash("sha256").update(memoryKey(username, ip)).digest("hex").slice(0, 32);
  return { fail: `${KEY_PREFIX}fail:${hash}`, lock: `${KEY_PREFIX}lock:${hash}` };
}

function noteError(err) {
  stats.errors += 1;
  stats.lastError = err && err.message ? err.message : String(err);
  if (stats.errors === 1 || stats.errors % 50 === 0) {
    console.warn(`[login-lock] Redis unavailable (${stats.lastError}); using memory fallback`);
  }
}

function getMemoryRemainingMs(username, ip = "", now = Date.now()) {
  const key = memoryKey(username, ip);
  const entry = memory.get(key);
  if (!entry) return 0;
  if (entry.lockedUntil && entry.lockedUntil > now) return entry.lockedUntil - now;
  if (entry.lockedUntil || now - entry.firstAt > LOGIN_FAIL_WINDOW_MS) {
    memory.delete(key);
  }
  return 0;
}

function recordMemoryFailure(username, ip = "", now = Date.now()) {
  const key = memoryKey(username, ip);
  let entry = memory.get(key);
  if (!entry || now - entry.firstAt > LOGIN_FAIL_WINDOW_MS) {
    entry = { count: 0, firstAt: now, lockedUntil: 0 };
  }
  entry.count += 1;
  if (entry.count >= LOGIN_MAX_FAILURES) entry.lockedUntil = now + LOGIN_LOCK_MS;
  memory.set(key, entry);
  if (memory.size > 5000) {
    for (const [memKey, val] of memory) {
      if (now - val.firstAt > LOGIN_FAIL_WINDOW_MS && (!val.lockedUntil || val.lockedUntil <= now)) {
        memory.delete(memKey);
      }
    }
  }
}

function clearMemoryFailures(username, ip = "") {
  memory.delete(memoryKey(username, ip));
}

async function getLoginLockRemainingMs(username, ip = "") {
  const client = getSharedRedis();
  if (client) {
    try {
      const pttl = await breaker.execute(() => client.send(["PTTL", failKey(username, ip).lock]));
      stats.redisHits += 1;
      return Number(pttl) > 0 ? Number(pttl) : 0;
    } catch (err) {
      if (!(err instanceof CircuitOpenError)) noteError(err);
    }
  }
  stats.fallbackHits += 1;
  return getMemoryRemainingMs(username, ip);
}

async function recordLoginFailure(username, ip = "") {
  const now = Date.now();
  const keys = failKey(username, ip);
  const client = getSharedRedis();
  let storedInRedis = false;
  if (client) {
    try {
      await breaker.execute(() =>
        client.send([
          "EVAL", RECORD_LUA, "2", keys.fail, keys.lock,
          String(LOGIN_FAIL_WINDOW_MS), String(LOGIN_MAX_FAILURES), String(LOGIN_LOCK_MS)
        ])
      );
      stats.redisHits += 1;
      storedInRedis = true;
    } catch (err) {
      if (!(err instanceof CircuitOpenError)) noteError(err);
    }
  }
  if (!storedInRedis) stats.fallbackHits += 1;
  // Always mirror in memory so a later Redis outage keeps counting from these failures.
  recordMemoryFailure(username, ip, now);
  return storedInRedis;
}

async function clearLoginFailures(username, ip = "") {
  clearMemoryFailures(username, ip);
  const keys = failKey(username, ip);
  const client = getSharedRedis();
  if (!client) return;
  try {
    await breaker.execute(() => client.send(["DEL", keys.fail, keys.lock]));
  } catch (err) {
    if (!(err instanceof CircuitOpenError)) noteError(err);
  }
}

function getLoginLockHealth() {
  return {
    backend: process.env.REDIS_URL ? "redis+memory-fallback" : "memory",
    redisConfigured: Boolean(process.env.REDIS_URL),
    stats: { ...stats },
    circuitBreaker: breaker.getState(),
    memoryEntries: memory.size,
    policy: { scope: "username+client-ip", maxFailures: LOGIN_MAX_FAILURES, windowMs: LOGIN_FAIL_WINDOW_MS, lockMs: LOGIN_LOCK_MS }
  };
}

function resetLoginLockMemory() {
  memory.clear();
}

module.exports = {
  getLoginLockRemainingMs,
  recordLoginFailure,
  clearLoginFailures,
  getLoginLockHealth,
  resetLoginLockMemory,
  getMemoryRemainingMs,
  LOGIN_FAIL_WINDOW_MS,
  LOGIN_MAX_FAILURES,
  LOGIN_LOCK_MS
};
