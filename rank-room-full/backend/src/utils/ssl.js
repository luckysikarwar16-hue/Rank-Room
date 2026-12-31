const fs = require("fs");

// Managed MySQL-compatible providers (TiDB Cloud, Aiven, Railway public proxy, etc.)
// may require or prefer TLS. Enable with DB_SSL=true. Optionally point DB_SSL_CA at a
// PEM file; set DB_SSL_REJECT_UNAUTHORIZED=false only when the provider uses a private
// CA you cannot supply (traffic is still encrypted, but the server is not verified).
// Kept in a side-effect-free module so helper scripts can reuse it without opening a pool.
function sslConfig() {
  if (String(process.env.DB_SSL || "").toLowerCase() !== "true") return undefined;
  const ssl = { minVersion: "TLSv1.2" };
  if (process.env.DB_SSL_CA) {
    ssl.ca = fs.readFileSync(process.env.DB_SSL_CA);
  }
  if (String(process.env.DB_SSL_REJECT_UNAUTHORIZED || "").toLowerCase() === "false") {
    ssl.rejectUnauthorized = false;
  }
  return ssl;
}

module.exports = { sslConfig };
