const test = require("node:test");
const assert = require("node:assert");
const net = require("node:net");
const { CircuitBreaker, CircuitOpenError } = require("../src/utils/circuitBreaker");
const { MemoryCache, CacheService, RespClient, parseRespFrame } = require("../src/utils/cache");
const { stableStringify, requestFingerprint, scopeFor, idempotencyMiddleware } = require("../src/utils/idempotency");
const { apiTimeout } = require("../src/utils/timeout");
const { evaluateRollback } = require("../src/utils/rollback");
const {
  MemoryRateLimitStore,
  RedisRateLimitStore,
  createRateLimitStore,
  resetRateLimitRegistry
} = require("../src/utils/rateLimitStore");
const {
  getLoginLockRemainingMs,
  recordLoginFailure,
  clearLoginFailures,
  resetLoginLockMemory,
  LOGIN_MAX_FAILURES
} = require("../src/utils/loginLock");
const { pool, buildPoolOptions, getPoolStats } = require("../src/db");
const { resolveWorkerCount } = require("../src/utils/loadBalancer");
const { backoffSeconds } = require("../src/utils/jobQueue");

test("circuit breaker opens after failureThreshold and recovers in half-open", async () => {
  let t = 0;
  const cb = new CircuitBreaker({ name: "dep", failureThreshold: 2, resetTimeoutMs: 1000, now: () => t });
  await assert.rejects(() => cb.execute(async () => { throw new Error("boom"); }), /boom/);
  await assert.rejects(() => cb.execute(async () => { throw new Error("boom"); }), /boom/);
  assert.equal(cb.getState().state, "OPEN");
  await assert.rejects(() => cb.execute(async () => "ok"), (e) => e instanceof CircuitOpenError);
  t = 1500;
  let ok = false;
  await cb.execute(async () => { ok = true; return "recovered"; });
  assert.equal(ok, true);
  assert.equal(cb.getState().state, "CLOSED");
});

test("memory cache stores, refreshes recency, invalidates prefix", () => {
  const c = new MemoryCache(10);
  c.set("a", 1, 60);
  c.set("b", 2, 60);
  assert.equal(c.get("a"), 1);
  assert.equal(c.get("b"), 2);
  assert.equal(c.get("missing"), null);
  c.set("rr:x", 1, 60);
  assert.equal(c.invalidatePrefix("rr:"), 1);
  assert.equal(c.get("rr:x"), null);
});

test("cache service falls back to memory and round-trips JSON", async () => {
  const c = new CacheService({ prefix: "t:" });
  await c.setJson("k", { v: 1 }, 60);
  assert.deepEqual(await c.getJson("k"), { v: 1 });
  assert.equal(await c.get("missing"), null);
  assert.equal(c.stats().backend, "memory");
});

test("idempotency helpers canonicalize fingerprints and scopes", () => {
  assert.equal(stableStringify({ b: 1, a: 2 }), stableStringify({ a: 2, b: 1 }));
  assert.equal(stableStringify({ a: [3, 1] }), stableStringify({ a: [3, 1] }));
  const req = { method: "POST", path: "/x", baseUrl: "", body: { b: 1, a: 2 } };
  const fp = requestFingerprint(req);
  assert.equal(fp.length, 64);
  const scope = scopeFor({ headers: { "x-session-token": "tok" } });
  assert.ok(scope.startsWith("anon") || /^[0-9a-f]{64}$/.test(scope));
});

test("idempotency middleware rejects malformed keys", async () => {
  const req = { method: "POST", path: "/x", headers: { "idempotency-key": "bad key!" } };
  const res = {
    statusCode: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; }
  };
  idempotencyMiddleware(req, res, () => {});
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(res.statusCode, 400);
});

test("idempotency middleware fails open when the DB pool rejects (no unhandled rejection)", async () => {
  // Regression: pool.getConnection() used to be called outside try/catch inside an
  // un-awaited async IIFE. A burst of requests with Idempotency-Key headers could exceed the
  // pool queue limit (POOL_ENQUEUELIMIT) and terminate the process via unhandled rejection.
  const originalGetConnection = pool.getConnection;
  let unhandled = null;
  const onUnhandled = (reason) => { unhandled = reason; };
  process.on("unhandledRejection", onUnhandled);
  const req = {
    method: "POST",
    path: "/x",
    baseUrl: "",
    body: {},
    headers: { "idempotency-key": "pool-down-probe" }
  };
  const res = { headersSent: false, set() { return this; } };
  let nextCalls = 0;
  try {
    pool.getConnection = async () => {
      const err = new Error("Queue limit reached.");
      err.code = "POOL_ENQUEUELIMIT";
      throw err;
    };
    idempotencyMiddleware(req, res, () => { nextCalls += 1; });
    await new Promise((r) => setTimeout(r, 60));
  } finally {
    pool.getConnection = originalGetConnection;
    process.removeListener("unhandledRejection", onUnhandled);
  }
  assert.equal(nextCalls, 1);
  assert.equal(unhandled, null);
  assert.equal(res.statusCode, undefined);
});

test("apiTimeout middleware returns a 504 JSON for hung /api requests", async () => {
  const mw = apiTimeout({ timeoutMs: 1100 });
  const req = { path: "/api/slow" };
  const res = {
    statusCode: null,
    setHeaders: [],
    set(h) { this.setHeaders.push(h); },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; },
    once() {}
  };
  let nextCalled = false;
  mw(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(res.statusCode, 504);
  assert.ok(res.body && res.body.error);
});

test("rollback decision logic is pure", () => {
  assert.equal(evaluateRollback({ readyOk: false, consecutiveFailures: 0, threshold: 3, autoEnabled: true }).rollback, false);
  assert.equal(evaluateRollback({ readyOk: true, consecutiveFailures: 5, threshold: 3, autoEnabled: true }).rollback, false);
  assert.equal(evaluateRollback({ readyOk: false, consecutiveFailures: 5, threshold: 3, autoEnabled: true }).rollback, true);
  assert.equal(evaluateRollback({ readyOk: false, consecutiveFailures: 9, threshold: 3, autoEnabled: false }).rollback, false);
});

test("RESP parser decodes simple array replies", () => {
  const buf = Buffer.from("*1\r\n$5\r\nhello\r\n");
  const frame = parseRespFrame(buf);
  assert.ok(frame);
  assert.deepEqual(frame[0], ["hello"]);
});

test("RESP client authenticates with AUTH before sending commands", async () => {
  const seen = [];
  const server = net.createServer((socket) => {
    let buffered = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      let frame;
      while ((frame = parseRespFrame(buffered))) {
        buffered = buffered.subarray(frame[1]);
        const args = frame[0];
        seen.push(args);
        if (args[0] === "AUTH") {
          const ok = args[1] === "default" && args[2] === "s3cret";
          socket.write(ok ? "+OK\r\n" : "-WRONGPASS invalid username-password pair\r\n");
        } else if (args[0] === "PING") {
          socket.write("+PONG\r\n");
        } else {
          socket.write("+OK\r\n");
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const client = new RespClient(`redis://default:s3cret@127.0.0.1:${port}`, { commandTimeoutMs: 1000, connectTimeoutMs: 1000 });
  const bad = new RespClient(`redis://default:wrong@127.0.0.1:${port}`, { commandTimeoutMs: 1000, connectTimeoutMs: 1000 });
  try {
    assert.equal(await client.ping(), true);
    assert.deepEqual(seen.map((args) => args[0]), ["AUTH", "PING"]);
    await assert.rejects(() => bad.ping(), /WRONGPASS/);
  } finally {
    client.close();
    bad.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("memory rate-limit store increments, decrements, resets and expires", async () => {
  let now = 1000;
  const store = new MemoryRateLimitStore({ windowMs: 1000, now: () => now });
  store.init({ windowMs: 1000 });
  assert.deepEqual(await store.increment("ip"), { totalHits: 1, resetTime: new Date(2000) });
  assert.equal((await store.increment("ip")).totalHits, 2);
  await store.decrement("ip");
  assert.equal((await store.get("ip")).totalHits, 1);
  await store.resetKey("ip");
  assert.equal(await store.get("ip"), undefined);
  await store.increment("ip");
  now = 2500;
  assert.equal((await store.increment("ip")).totalHits, 1);
});

test("Redis rate-limit store falls back to memory and trips its circuit breaker", async () => {
  let now = 0;
  let calls = 0;
  let healthy = false;
  const fakeClient = {
    async send(args) {
      calls += 1;
      if (!healthy) throw new Error("redis down");
      if (args[0] === "EVAL") return [3, 5000];
      if (args[0] === "DEL") return 1;
      if (args[0] === "GET") return "3";
      return null;
    }
  };
  const store = new RedisRateLimitStore({
    name: "test",
    prefix: "rr:test:",
    client: fakeClient,
    windowMs: 10000,
    failureThreshold: 2,
    resetTimeoutMs: 1000,
    now: () => now
  });
  store.init({ windowMs: 10000 });
  assert.equal((await store.increment("127.0.0.1")).totalHits, 1);
  await store.increment("127.0.0.1");
  assert.equal(store.breaker.getState().state, "OPEN");
  const callsWhenOpen = calls;
  const third = await store.increment("127.0.0.1");
  assert.equal(calls, callsWhenOpen, "open breaker should skip Redis");
  assert.equal(third.totalHits, 3);
  assert.equal(store.stats.fallbackHits, 3);
  now = 1500;
  healthy = true;
  const recovered = await store.increment("127.0.0.2");
  assert.equal(recovered.totalHits, 3);
  assert.equal(store.breaker.getState().state, "CLOSED");
  assert.equal(store.stats.redisHits, 1);
  await store.decrement("127.0.0.2");
  await store.resetKey("127.0.0.2");
});

test("createRateLimitStore uses memory without REDIS_URL and registers health", async () => {
  const previous = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  try {
    resetRateLimitRegistry();
    const store = createRateLimitStore("unit", { windowMs: 60000 });
    assert.ok(store instanceof MemoryRateLimitStore);
    assert.equal(store.localKeys, true);
    assert.equal((await store.increment("k")).totalHits, 1);
    const { getRateLimitHealth } = require("../src/utils/rateLimitStore");
    const health = getRateLimitHealth();
    assert.equal(health.redisConfigured, false);
    assert.equal(health.limiters[0].name, "unit");
    assert.equal(health.limiters[0].backend, "memory");
  } finally {
    resetRateLimitRegistry();
    if (previous !== undefined) process.env.REDIS_URL = previous;
    else delete process.env.REDIS_URL;
  }
});

test("login lock falls back to memory when Redis is not configured (per username + IP)", async () => {
  const previous = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  try {
    resetLoginLockMemory();
    assert.equal(await getLoginLockRemainingMs("unit-user", "203.0.113.10"), 0);
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await recordLoginFailure("unit-user", "203.0.113.10");
    const remaining = await getLoginLockRemainingMs("unit-user", "203.0.113.10");
    assert.ok(remaining > 0 && remaining <= 15 * 60 * 1000);
    // An attacker IP must not be able to lock the same username out for other clients.
    assert.equal(await getLoginLockRemainingMs("unit-user", "198.51.100.20"), 0);
    await clearLoginFailures("unit-user", "203.0.113.10");
    assert.equal(await getLoginLockRemainingMs("unit-user", "203.0.113.10"), 0);
  } finally {
    resetLoginLockMemory();
    if (previous !== undefined) process.env.REDIS_URL = previous;
    else delete process.env.REDIS_URL;
  }
});

test("connection pool options honor environment overrides and defaults", () => {
  const defaults = buildPoolOptions({});
  assert.equal(defaults.connectionLimit, 10);
  assert.equal(defaults.queueLimit, 100);
  assert.equal(defaults.connectTimeout, 10000);
  assert.equal(defaults.waitForConnections, true);
  assert.equal(defaults.enableKeepAlive, true);
  assert.equal("maxIdle" in defaults, false);
  const tuned = buildPoolOptions({
    DB_CONNECTION_LIMIT: "24",
    DB_QUEUE_LIMIT: "0",
    DB_CONNECT_TIMEOUT_MS: "2500",
    DB_WAIT_FOR_CONNECTIONS: "false",
    DB_KEEP_ALIVE: "false",
    DB_MAX_IDLE: "3",
    DB_IDLE_TIMEOUT_MS: "15000"
  });
  assert.equal(tuned.connectionLimit, 24);
  assert.equal(tuned.queueLimit, 0);
  assert.equal(tuned.connectTimeout, 2500);
  assert.equal(tuned.waitForConnections, false);
  assert.equal(tuned.enableKeepAlive, false);
  assert.equal(tuned.maxIdle, 3);
  assert.equal(tuned.idleTimeout, 15000);
  const bad = buildPoolOptions({ DB_CONNECTION_LIMIT: "abc", DB_QUEUE_LIMIT: "-5", DB_CONNECT_TIMEOUT_MS: "1" });
  assert.equal(bad.connectionLimit, 10);
  assert.equal(bad.queueLimit, 100);
  assert.equal(bad.connectTimeout, 10000);
  const stats = getPoolStats();
  for (const key of ["totalConnections", "activeConnections", "freeConnections", "queuedRequests", "connectionLimit"]) {
    assert.equal(typeof stats[key], "number");
  }
});

test("cluster worker count accepts numeric values and auto", () => {
  assert.equal(resolveWorkerCount(1), 1);
  assert.equal(resolveWorkerCount("2"), 2);
  assert.equal(resolveWorkerCount("0"), 1);
  assert.equal(resolveWorkerCount("99"), 32);
  const auto = resolveWorkerCount("auto");
  assert.ok(auto >= 1 && auto <= 8);
});

test("job queue exponential backoff is bounded", () => {
  assert.equal(backoffSeconds(1), 5);
  assert.equal(backoffSeconds(2), 10);
  assert.equal(backoffSeconds(3), 20);
  assert.equal(backoffSeconds(10), 300);
});
