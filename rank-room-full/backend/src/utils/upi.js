const { isValidUpiVpa } = require("./security");

/**
 * Build an RFC-compliant UPI deep link (D2).
 * Format: upi://pay?pa=<vpa>&pn=<payee name>&am=<amount>&cu=INR&tr=<reference>&tn=<note>
 * All values are URL-encoded; amount is fixed to 2 decimals and must be >= 1.
 */
function buildUpiUri({ vpa, payeeName, amount, reference, note = "" }) {
  if (!isValidUpiVpa(vpa)) throw new Error("Invalid UPI VPA");
  if (typeof reference !== "string" || !/^[a-zA-Z0-9._-]{4,35}$/.test(reference)) {
    throw new Error("Invalid UPI reference");
  }
  const amt = Math.round(Number(amount) * 100) / 100;
  if (!Number.isFinite(amt) || amt < 1) throw new Error("Invalid UPI amount");
  const pn = String(payeeName || "Institute").trim().slice(0, 50);
  const tn = String(note || "Fee payment").replace(/[^\w .,#\-/]/g, "").trim().slice(0, 50) || "Fee payment";
  const params = [
    `pa=${encodeURIComponent(vpa)}`,
    `pn=${encodeURIComponent(pn)}`,
    `am=${amt.toFixed(2)}`,
    "cu=INR",
    `tr=${encodeURIComponent(reference)}`,
    `tn=${encodeURIComponent(tn)}`
  ];
  return `upi://pay?${params.join("&")}`;
}

module.exports = { buildUpiUri };
