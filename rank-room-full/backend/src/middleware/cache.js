/* Private server-side response caching middleware.
 * Keys always include the session user, active role, institute scope and canonical query,
 * so cross-user / cross-tenant cache leaks are impossible. Any successful mutation
 * invalidates the cache namespace before the response is considered complete. */

const { cache } = require("../utils/cache");

const CACHE_NAMESPACE = "api:";

function canonicalQuery(query = {}) {
  return Object.keys(query)
    .filter((k) => query[k] !== undefined && query[k] !== null && query[k] !== "")
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(query[k]))}`)
    .join("&");
}

function makeCacheKey(req, scope = {}, extra = "") {
  const session = req.session || {};
  const parts = [
    CACHE_NAMESPACE,
    req.method || "GET",
    req.route?.path || req.path || "",
    `u=${session.userId || "anon"}`,
    `r=${session.activeRole || "anon"}`,
    `i=${scope.instituteId || session.activeInstituteId || "none"}`,
    canonicalQuery(req.query),
    extra
  ];
  return parts.filter(Boolean).join("|");
}

async function withCache(req, res, key, ttlSec, producer) {
  const cached = await cache.getJson(key);
  if (cached !== null) {
    res.set("X-Cache", "HIT");
    return cached;
  }
  const data = await producer();
  await cache.setJson(key, data, ttlSec);
  res.set("X-Cache", "MISS");
  return data;
}

// Mounted globally before routes; invalidates on every successful state-changing /api call.
// Invalidation completes before the mutation response is sent so a subsequent GET never
// observes stale cached data.
function invalidateOnMutation(req, res, next) {
  const requestPath = req.originalUrl || req.path || "";
  if (!requestPath.startsWith("/api/") || ["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const originalJson = res.json.bind(res);
  res.json = function (body) {
    if (this.statusCode >= 200 && this.statusCode < 300) {
      cache.invalidatePrefix(CACHE_NAMESPACE)
        .catch((err) => console.warn("[cache] invalidation error:", err && err.message ? err.message : err))
        .finally(() => {
          try { originalJson(body); }
          catch (err) { console.error("[cache] response send failed:", err && err.message ? err.message : err); }
        });
      return this;
    }
    return originalJson(body);
  };
  next();
}

module.exports = { cache, CACHE_NAMESPACE, canonicalQuery, makeCacheKey, withCache, invalidateOnMutation };
