/* Outbound password-reset webhook delivery protected by a circuit breaker and timeout.
 * When the delivery endpoint is failing, the breaker opens and requests fail fast without
 * blocking the login/forgot-password request path or hammering the broken dependency. */

const crypto = require("crypto");
const { CircuitBreaker, CircuitOpenError } = require("./circuitBreaker");

const deliveryBreaker = new CircuitBreaker({
  name: "password-reset-delivery",
  failureThreshold: Number(process.env.DELIVERY_BREAKER_THRESHOLD || 3),
  resetTimeoutMs: Number(process.env.DELIVERY_BREAKER_RESET_MS || 15000),
  successThreshold: 1
});

async function deliverPasswordReset(payload, options = {}) {
  const url = options.url || process.env.PASSWORD_RESET_DELIVERY_URL;
  if (!url) return { delivered: false, reason: "no-webhook-configured" };
  const timeoutMs = Number(options.timeoutMs || 8000);
  const secret = options.secret || process.env.PASSWORD_RESET_DELIVERY_SECRET || "";
  return deliveryBreaker.execute(async () => {
    const body = JSON.stringify(payload);
    const headers = { "Content-Type": "application/json" };
    if (secret) {
      headers.Authorization = `Bearer ${secret}`;
      headers["X-RankRoom-Signature"] = "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
    }
    const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`Delivery webhook returned HTTP ${res.status}`);
    return { delivered: true, status: res.status };
  });
}

module.exports = { deliveryBreaker, deliverPasswordReset, CircuitOpenError };
