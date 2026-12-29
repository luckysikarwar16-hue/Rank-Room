require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { checkDb } = require("./db");
const authRoutes = require("./routes/auth.routes");
const coreRoutes = require("./routes/core.routes");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === "production";

app.disable("x-powered-by");

// Security headers (CSP, X-Content-Type-Options, Frameguard, HSTS in prod)
app.use(helmet());

// Strict CORS allow-list (no wildcard *)
const allowedOrigins = (process.env.CORS_ORIGINS || "http://localhost:5500,http://127.0.0.1:5500")
  .split(",")
  .map(o => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true); // curl / server-to-server
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error("CORS blocked: origin not allowed"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "x-session-token"],
    credentials: false
  })
);

// Global JSON body limit (prevents oversized payload DoS)
app.use(express.json({ limit: "256kb" }));

// Rate limiters
const globalLimiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60000),
  max: Number(process.env.RATE_LIMIT_MAX || 120),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please try again later." }
});

const authLimiter = rateLimit({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60000),
  max: Number(process.env.AUTH_RATE_LIMIT_MAX || 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many login attempts. Please wait a minute and try again." }
});

app.use("/api", globalLimiter);
app.use("/api/auth/login", authLimiter);

// Health check
app.get("/api/health", async (_req, res) => {
  const dbOk = await checkDb();
  res.status(dbOk ? 200 : 503).json({ status: dbOk ? "ok" : "error", db: dbOk });
});

app.use("/api/auth", authRoutes);
app.use("/api", coreRoutes);

// Friendly JSON 404
app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});

// Safe global error handler (debug mode off in production)
app.use((err, _req, res, _next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON payload" });
  }
  if (err && err.message && err.message.startsWith("CORS blocked")) {
    return res.status(403).json({ error: "Origin not permitted by CORS policy" });
  }
  if (!isProd) {
    console.error("[RankRoom Error]", err);
  }
  return res.status(err.status || 500).json({
    error: isProd ? "Internal server error" : (err.message || "Internal server error")
  });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Rank Room API listening on http://localhost:${PORT}`);
  });
}

module.exports = app;
