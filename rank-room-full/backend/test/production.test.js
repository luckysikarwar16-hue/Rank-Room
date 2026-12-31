const test = require("node:test");
const assert = require("node:assert");
const { CircuitBreaker, CircuitOpenError } = require("../src/utils/circuitBreaker");
const { MemoryCache, CacheService, parseRespFrame } = require("../src/utils/cache");
const { stableStringify, requestFingerprint, scopeFor, idempotencyMiddleware } = require("../src/utils/idempotency");
const { apiTimeout } = require("../src/utils/timeout");
const { evaluateRollback } = require("../src/utils/rollback");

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
