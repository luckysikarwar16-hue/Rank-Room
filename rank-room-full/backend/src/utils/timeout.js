/* Inbound API request timeout (defence in depth alongside frontend apiFetch AbortController).
 * Requests exceeding API_TIMEOUT_MS receive a clean JSON 504 with Retry-After instead of
 * hanging worker slots indefinitely. */

function apiTimeout(options = {}) {
  const timeoutMs = Math.max(1000, Number(options.timeoutMs || process.env.API_TIMEOUT_MS || 30000));
  return function apiTimeoutMiddleware(req, res, next) {
    if (!req.path.startsWith("/api/")) return next();
    let completed = false;
    const timer = setTimeout(() => {
      if (completed || res.headersSent || res.writableEnded) return;
      completed = true;
      res.set("Retry-After", "1");
      res.status(504).json({ error: "Request timed out. Please try again." });
    }, timeoutMs);
    timer.unref();
    const done = () => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
    };
    res.once("finish", done);
    res.once("close", done);
    next();
  };
}

module.exports = { apiTimeout };
