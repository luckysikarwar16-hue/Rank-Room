/* Shared lazy Redis connection for infrastructure helpers (rate-limit store, login lock).
 * The cache service keeps its own client so cache traffic and limiter traffic do not
 * head-of-line block each other. Returns null when REDIS_URL is not configured. */

const { RespClient } = require("./cache");

let client = null;
let clientUrl = null;

function timeoutFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function getSharedRedis(options = {}) {
  const url = process.env.REDIS_URL;
  if (!url) return null;
  if (!client || clientUrl !== url) {
    if (client) client.close();
    try {
      client = new RespClient(url, {
        commandTimeoutMs: Number(options.commandTimeoutMs || timeoutFromEnv("REDIS_COMMAND_TIMEOUT_MS", 1500)),
        connectTimeoutMs: Number(options.connectTimeoutMs || timeoutFromEnv("REDIS_CONNECT_TIMEOUT_MS", 3000))
      });
      clientUrl = url;
    } catch (err) {
      console.error("[redis] invalid REDIS_URL:", err.message);
      client = null;
      clientUrl = null;
    }
  }
  return client;
}

function resetSharedRedis() {
  if (client) client.close();
  client = null;
  clientUrl = null;
}

module.exports = { getSharedRedis, resetSharedRedis };
