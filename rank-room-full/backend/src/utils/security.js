const crypto = require("crypto");

function hashPassword(plainPassword) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(plainPassword), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(plainPassword, storedHash) {
  if (typeof plainPassword !== "string" || !plainPassword || plainPassword.length > 128) return false;
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex || !/^[0-9a-f]+$/i.test(keyHex) || keyHex.length !== 128) return false;
  try {
    const expectedBuf = Buffer.from(keyHex, "hex");
    const actualBuf = crypto.scryptSync(plainPassword, salt, expectedBuf.length);
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

function generateId(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

function cleanText(value, maxLen = 255) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, maxLen);
}

function isPositiveNumber(val, maxVal = 1000000) {
  if (val === undefined || val === null || typeof val === "boolean") return false;
  if (typeof val === "string" && val.trim() === "") return false;
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 && num <= maxVal;
}

function isValidUsername(val) {
  return typeof val === "string" && /^[a-zA-Z0-9._-]{3,64}$/.test(val);
}

function isValidInstituteCode(val) {
  return typeof val === "string" && /^[A-Z0-9_-]{3,32}$/.test(val);
}

function isValidPassword(val) {
  return typeof val === "string" && val.trim().length >= 6 && val.length <= 128;
}

function isValidUpiVpa(val) {
  return typeof val === "string" && /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z0-9.\-]{2,64}$/.test(val);
}

function isValidUpiRef(val) {
  return typeof val === "string" && /^[a-zA-Z0-9/_-]{4,64}$/.test(val);
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateToken,
  generateId,
  cleanText,
  isPositiveNumber,
  isValidUsername,
  isValidInstituteCode,
  isValidPassword,
  isValidUpiVpa,
  isValidUpiRef
};
