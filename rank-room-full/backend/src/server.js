require("dotenv").config();
const path = require("path");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { checkDb, closePool } = require("./db");
const { requireAuth } = require("./middleware/auth");
const authRoutes = require("./routes/auth.routes");
const coreRoutes = require("./routes/core.routes");
const opsRoutes = require("./routes/ops.routes");
const { apiTimeout } = require("./utils/timeout");
const { idempotencyMiddleware } = require("./utils/idempotency");
const { invalidateOnMutation } = require("./middleware/cache");
const { cache } = require("./utils/cache");
const { createRateLimitStore } = require("./utils/rateLimitStore");
const queue = require("./utils/jobQueue");
const backup = require("./utils/backup");
const rollback = require("./utils/rollback");
const { deliverPasswordReset } = require("./utils/delivery");

const app = express();
const isProd = process.env.NODE_ENV === "production";
const rawPort = process.env.PORT || "3000";
const PORT = Number(rawPort);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`[config] Invalid PORT: ${rawPort}`);
  process.exit(1);
}

const trustProxy = process.env.TRUST_PROXY;
if (trustProxy !== undefined && trustProxy !== "") {
  const asNum = Number(trustProxy);
  app.set("trust proxy", Number.isFinite(asNum) && String(asNum) === String(trustProxy).trim() ? asNum : trustProxy);
}

app.disable("x-powered-by");

// Security headers for API JSON *and* the static frontend served from the same origin (I2).
// script-src is strictly 'self' (no inline handlers or inline <script> blocks anywhere).
const cspDirectives = {
  "default-src": ["'self'"],
  "base-uri": ["'self'"],
  "script-src": ["'self'"],
  "script-src-attr": ["'none'"],
  "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdnjs.cloudflare.com"],
  "font-src": ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com", "data:"],
  "img-src": ["'self'", "data:"],
  "connect-src": ["'self'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
  "object-src": ["'none'"]
};
if (isProd) cspDirectives["upgrade-insecure-requests"] = [];

app.use(
  helmet({
    contentSecurityPolicy: { useDefaults: false, directives: cspDirectives },
    frameguard: { action: "deny" },
    crossOriginEmbedderPolicy: false,
    hsts: isProd ? { maxAge: 15552000, includeSubDomains: true } : false
  })
);

// Strict CORS allow-list (no wildcard *). Same-origin deployments need no CORS at all,
// but browsers DO send an Origin header on same-origin POST/PUT/PATCH/DELETE requests, so the
// request's own host must always be accepted even when CORS_ORIGINS lists only other origins.
const configuredOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((o) => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);
const defaultDevOrigins = ["http://localhost:5500", "http://127.0.0.1:5500", "http://localhost:3000", "http://127.0.0.1:3000"];
const allowedOrigins = configuredOrigins.length ? configuredOrigins : (isProd ? [] : defaultDevOrigins);

function corsOptionsFor(req) {
  const requestHost = String(req.headers.host || "").toLowerCase();
  return {
    origin(origin, callback) {
      if (!origin) return callback(null, true); // same-origin GET, curl, server-to-server
      if (allowedOrigins.includes(origin)) return callback(null, true);
      try {
        if (requestHost && new URL(origin).host.toLowerCase() === requestHost) {
          return callback(null, true); // same-origin browser request
        }
      } catch {
        // "null" or malformed Origin: fall through to rejection
      }
      return callback(new Error("CORS blocked: origin not allowed"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "x-session-token", "Idempotency-Key"],
    credentials: false
  };
}
app.use((req, res, next) => cors(corsOptionsFor(req))(req, res, next));

// B8/A10: reject cross-site state-changing requests. The session token travels in a custom
// header (not a cookie), so this is defence in depth. Non-browser clients that send neither
// Origin nor Referer (curl, health probes, server-to-server) are unaffected.
app.use((req, res, next) => {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (!origin && !referer) return next();
  const host = req.headers.host;
  let originHost = null;
  if (origin) {
    try { originHost = new URL(origin).host; } catch { originHost = null; if (origin !== "null") return res.status(403).json({ error: "Invalid Origin header" }); }
  }
  let refererHost = null;
  if (!origin && referer) {
    try { refererHost = new URL(referer).host; } catch { refererHost = null; }
  }
  const sameHost = (origin && originHost && originHost === host) || (!origin && refererHost && refererHost === host);
  const allowListed = Boolean(origin && allowedOrigins.includes(origin));
  if (sameHost || allowListed) return next();
  return res.status(403).json({ error: "Cross-site request blocked" });
});

// JSON body limit. 512kb accommodates an optional compressed UPI screenshot (max 200k chars)
// while still bounding request size; oversized bodies return 413.
app.use(express.json({ limit: "512kb" }));

// Inbound API request timeout (504 JSON) + idempotency for mutating requests
app.use(apiTimeout());

// Rate limiters. Each limiter gets its own store: Redis-backed when REDIS_URL is set so
// cluster workers / multiple replicas share counters, otherwise an in-process store.
// Redis failures fall back to memory through a circuit breaker (see utils/rateLimitStore.js).
const RATE_LIMIT_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS || 60000);
const RESET_WINDOW_MS = 15 * 60 * 1000;
const ENQUIRY_WINDOW_MS = 10 * 60 * 1000;

const globalLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: Number(process.env.RATE_LIMIT_MAX || 120),
  standardHeaders: true,
  legacyHeaders: false,
  store: createRateLimitStore("global", { windowMs: RATE_LIMIT_WINDOW_MS }),
  message: { error: "Too many requests, please try again later." }
});

const authLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: Number(process.env.AUTH_RATE_LIMIT_MAX || 10),
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  store: createRateLimitStore("auth", { windowMs: RATE_LIMIT_WINDOW_MS }),
  message: { error: "Too many login attempts. Please wait a minute and try again." }
});

// Forgot-password requests and reset-token redemptions each have their own limiter bucket,
// so a burst of forgot requests cannot block a legitimate token redemption (and vice versa).
const makeResetLimiter = (name) => rateLimit({
  windowMs: RESET_WINDOW_MS,
  max: Number(process.env.RESET_RATE_LIMIT_MAX || 5),
  standardHeaders: true,
  legacyHeaders: false,
  store: createRateLimitStore(name, { windowMs: RESET_WINDOW_MS }),
  message: { error: "Too many password reset requests. Please wait and try again." }
});
const forgotLimiter = makeResetLimiter("forgot");
const resetLimiter = makeResetLimiter("reset");

const enquiryLimiter = rateLimit({
  windowMs: ENQUIRY_WINDOW_MS,
  max: Number(process.env.ENQUIRY_RATE_LIMIT_MAX || 5),
  standardHeaders: true,
  legacyHeaders: false,
  store: createRateLimitStore("enquiry", { windowMs: ENQUIRY_WINDOW_MS }),
  message: { error: "Too many enquiries submitted. Please wait and try again." }
});

// Liveness: static, no DB access (E9). Mounted before the global limiter so
// load balancers / uptime probes are never throttled by API traffic.
app.get("/api/health", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ status: "ok" });
});

// Readiness (authenticated, cached DB probe for 5s) also bypasses the global limiter
// so a busy API cannot cause false-negative LB health checks or auto-rollbacks.
let readyCache = { at: 0, ok: false };
app.get("/api/ready", requireAuth, async (_req, res) => {
  const now = Date.now();
  if (now - readyCache.at > 5000) {
    const ok = await checkDb();
    readyCache = { at: now, ok };
  }
  res.status(readyCache.ok ? 200 : 503).json({
    status: readyCache.ok ? "ready" : "degraded",
    db: readyCache.ok ? "ok" : "unavailable"
  });
});

app.use("/api", globalLimiter);
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/forgot-password", forgotLimiter);
app.use("/api/auth/reset-password", resetLimiter);
app.use("/api/enquiries", enquiryLimiter);

// No-store for all API responses (auth/workspace data is sensitive)
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

app.use("/api", idempotencyMiddleware);
app.use("/api", invalidateOnMutation);

app.use("/api/auth", authRoutes);
app.use("/api", opsRoutes);
app.use("/api", coreRoutes);

// Static frontend served from the same origin with the hardened headers above (I1/I2).
const frontendDir = path.join(__dirname, "..", "..", "frontend");
app.use(
  express.static(frontendDir, {
    index: "index.html",
    dotfiles: "ignore",
    setHeaders(res, filePath) {
      if (filePath.toLowerCase().endsWith(".html")) {
        res.setHeader("Cache-Control", "no-cache");
      } else {
        res.setHeader("Cache-Control", "public, max-age=3600");
      }
    }
  })
);

// Friendly JSON 404 for unknown API routes
app.use((req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Route not found" });
  return res.status(404).send("Not found");
});

// Safe global error handler (no stack traces in production)
app.use((err, _req, res, _next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON payload" });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "Payload too large" });
  }
  if (err && err.code === "POOL_ENQUEUELIMIT") {
    res.set("Retry-After", "1");
    return res.status(503).json({ error: "Server is busy. Please try again shortly." });
  }
  if (err && err.message && err.message.startsWith("CORS blocked")) {
    return res.status(403).json({ error: "Origin not permitted by CORS policy" });
  }
  if (err && err.code === "ER_NO_REFERENCED_ROW_2") {
    return res.status(400).json({ error: "Referenced record does not exist" });
  }
  if (err && err.code === "ER_ROW_IS_REFERENCED_2") {
    return res.status(409).json({ error: "Record is still referenced by other data" });
  }
  if (err && err.code === "ER_DATA_TOO_LONG") {
    return res.status(400).json({ error: "One or more fields are too long" });
  }
  console.error("[RankRoom Error]", err && err.code ? err.code : (err && err.message ? err.message : err));
  return res.status(err.status || 500).json({
    error: isProd ? "Internal server error" : (err.message || "Internal server error")
  });
});

const JOB_HANDLERS = {
  PASSWORD_RESET_DELIVERY: async (payload) => deliverPasswordReset(payload),
  AUTO_BACKUP: async (payload) => backup.createAutomaticBackup({ method: payload?.method || "js", dir: backup.backupDir() })
};

let server;
let signalsRegistered = false;
let shuttingDown = false;

function registerSignalHandlers() {
  if (signalsRegistered) return;
  signalsRegistered = true;
  process.on("SIGINT", () => { shutdown("SIGINT").catch(() => process.exit(1)); });
  process.on("SIGTERM", () => { shutdown("SIGTERM").catch(() => process.exit(1)); });
  // Last-resort guard: log stray rejected promises instead of letting Node terminate the
  // worker on them. Route/middleware bugs should still be fixed at the source.
  process.on("unhandledRejection", (reason) => {
    console.error("[RankRoom] unhandledRejection:", reason && reason.code ? reason.code : (reason && reason.message ? reason.message : reason));
  });
}

function start() {
  // Some shared hosts (e.g. alwaysdata) require binding to the provided HOST/IP
  // as well as PORT; cloud PaaS platforms (Render, Railway, Fly) leave HOST unset.
  const HOST = process.env.HOST || process.env.IP || undefined;
  registerSignalHandlers();
  server = app.listen(PORT, HOST, () => {
    console.log(`Rank Room listening on ${HOST || "0.0.0.0"}:${PORT} (pid ${process.pid})`);
  });
  // Bound inbound request/header lifetime (API timeout middleware sends clean 504 JSON).
  const timeoutMs = Number(process.env.API_TIMEOUT_MS || 30000);
  server.requestTimeout = timeoutMs + 5000;
  server.headersTimeout = Math.min(20000, timeoutMs + 5000);
  server.keepAliveTimeout = 10000;
  server.on("error", (err) => {
    console.error("[server] listen error:", err && err.code ? err.code : err.message);
    process.exit(1);
  });
  if (process.env.JOB_WORKER_ENABLED !== "false") {
    queue.startWorker(JOB_HANDLERS, { intervalMs: Number(process.env.JOB_WORKER_INTERVAL_MS || 1000) });
  }
  if (process.env.BACKUP_SCHEDULER_ENABLED === "true") {
    backup.startBackupScheduler();
  }
  rollback.startRollbackWatchdog();
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received, shutting down...`);
  const force = setTimeout(() => process.exit(1), 10000);
  force.unref();
  queue.stopWorker();
  backup.stopBackupScheduler();
  rollback.stopRollbackWatchdog();
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await cache.close();
  await closePool();
  process.exit(0);
}

module.exports = app;
module.exports.start = start;
module.exports.shutdown = shutdown;

if (require.main === module) {
  const requestedWorkers = String(process.env.CLUSTER_WORKERS || "1").trim().toLowerCase();
  const wantsCluster = requestedWorkers !== "" && requestedWorkers !== "1" && requestedWorkers !== "single";
  if (wantsCluster) {
    // `CLUSTER_WORKERS=2` (or "auto") works with either `node src/server.js` or `node src/cluster.js`.
    require("./utils/loadBalancer").startCluster({ entry: __filename });
  } else {
    start();
  }
}
