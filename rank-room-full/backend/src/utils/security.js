const crypto = require("crypto");

const SCRYPT_KEYLEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 }; // Node defaults; explicit for clarity
const DUMMY_PASSWORD_HASH = `dummy:${crypto.scryptSync("invalid-password-placeholder", "rankroom-dummy-salt", SCRYPT_KEYLEN).toString("hex")}`;

const COMMON_PASSWORDS = new Set([
  "password", "password1", "password12", "password123", "password1234", "password@123", "pass1234",
  "12345678", "123456789", "1234567890", "12345678910",
  "qwerty123", "qwerty12345", "qwertyuiop", "letmein123", "welcome123", "welcome@123",
  "admin123", "admin1234", "admin@123", "iloveyou", "abc12345", "abc123456",
  "changeme", "changeme123", "rankroom", "rankroom123", "coaching123"
]);
// Reject a common base word padded only with digits/symbols (e.g. "Password@2026", "qwerty!2345").
const COMMON_PASSWORD_BASE_PATTERN = /^(?:password|passw0rd|qwerty|asdfgh|letmein|welcome|admin|iloveyou|abc123|123456|111111|000000)[\d!@#$%^&*._-]*$/i;

function scryptAsync(password, salt, keylen) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, SCRYPT_PARAMS, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function hashPassword(plainPassword) {
  if (typeof plainPassword !== "string") throw new Error("Password must be a string");
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scryptAsync(String(plainPassword), salt, SCRYPT_KEYLEN);
  return `${salt}:${derived.toString("hex")}`;
}

async function verifyPassword(plainPassword, storedHash) {
  if (typeof plainPassword !== "string" || plainPassword.length === 0 || plainPassword.length > 128) return false;
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex || !/^[0-9a-f]+$/i.test(keyHex) || keyHex.length !== SCRYPT_KEYLEN * 2) return false;
  try {
    const expectedBuf = Buffer.from(keyHex, "hex");
    const actualBuf = await scryptAsync(plainPassword, salt, expectedBuf.length);
    if (actualBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

// Used to equalize timing when username is not found (A3).
async function verifyPasswordDummy(plainPassword) {
  try {
    await verifyPassword(typeof plainPassword === "string" ? plainPassword : "x", DUMMY_PASSWORD_HASH);
  } catch {
    // ignore
  }
  return false;
}

function hashSessionToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function generateToken() {
  return crypto.randomBytes(32).toString("hex");
}

function generateId(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

function generatePaymentReference() {
  // Per-fee UPI reference: safe for UPI `tr` field (alphanumeric, <= 35 chars).
  return `RR${crypto.randomBytes(7).toString("hex").toUpperCase()}`;
}

function generateTemporaryPassword() {
  // Avoid ambiguous characters (0/O, 1/l/I).
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(14);
  let out = "";
  for (let i = 0; i < 14; i++) out += alphabet[bytes[i] % alphabet.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}-${out.slice(12, 14)}`;
}

function cleanText(value, maxLen = 255) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const str = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return Array.from(str).slice(0, maxLen).join("");
}

function cleanMultilineText(value, maxLen = 1000) {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const str = String(value)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  return Array.from(str).slice(0, maxLen).join("");
}

// Strict decimal parsing helpers (E5). Accepts finite numbers or canonical decimal strings.
function parseCanonicalDecimal(val, maxDecimals = 2) {
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return null;
    const s = String(val);
    if (/e/i.test(s)) return null;
    const parts = s.split(".");
    if (parts[1] && parts[1].length > maxDecimals) return null;
    return s;
  }
  if (typeof val !== "string") return null;
  const s = val.trim();
  if (!s || !/^\d+(\.\d+)?$/.test(s)) return null;
  const parts = s.split(".");
  if (parts[1] && parts[1].length > maxDecimals) return null;
  return s;
}

function isNonNegativeNumber(val, maxVal = 1000000) {
  const s = parseCanonicalDecimal(val, 2);
  if (s === null) return false;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= maxVal;
}

function isPositiveNumber(val, maxVal = 1000000) {
  const s = parseCanonicalDecimal(val, 2);
  if (s === null) return false;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n <= maxVal;
}

function toMoney(value) {
  const s = parseCanonicalDecimal(value, 2);
  if (s === null) return NaN;
  return Math.round(Number(s) * 100) / 100;
}

function isValidUsername(val) {
  return typeof val === "string" && /^[a-zA-Z0-9._-]{3,64}$/.test(val);
}

// A2: usernames are canonicalised to lowercase before storage/lookup.
function normalizeUsername(val) {
  return typeof val === "string" ? val.trim().toLowerCase() : "";
}

function isValidInstituteCode(val) {
  return typeof val === "string" && /^[A-Z0-9_-]{3,32}$/.test(val);
}

function isValidPassword(val) {
  return typeof val === "string" && val.length >= 10 && val.length <= 128 && val.trim().length >= 10;
}

// A4: stronger policy + common password rejection. Returns { ok, message }.
function validatePasswordStrength(password, username = "") {
  if (typeof password !== "string") return { ok: false, message: "Password must be text." };
  if (password.length > 128) return { ok: false, message: "Password cannot exceed 128 characters." };
  if (password.trim().length < 10) return { ok: false, message: "Password must be at least 10 characters and not only spaces." };
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORD_BASE_PATTERN.test(lower)) {
    return { ok: false, message: "That password is too common. Choose a stronger password." };
  }
  if (username) {
    const rawUser = String(username).toLowerCase();
    const compactUser = rawUser.replace(/[^a-z0-9]/g, "");
    const compactPassword = lower.replace(/[^a-z0-9]/g, "");
    if (lower.includes(rawUser) || (compactUser.length >= 3 && compactPassword.includes(compactUser))) {
      return { ok: false, message: "Password must not contain your username." };
    }
  }
  if (/^(.)\1+$/.test(password)) return { ok: false, message: "Password is too repetitive." };
  return { ok: true, message: "" };
}

function isValidUpiVpa(val) {
  return typeof val === "string" && /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z0-9.\-]{2,64}$/.test(val);
}

function isValidUpiRef(val) {
  return typeof val === "string" && /^[a-zA-Z0-9/_-]{4,64}$/.test(val.trim());
}

function normalizeUpiRef(val) {
  return typeof val === "string" ? val.trim() : "";
}

// E2/F3: normalise a phone number to E.164-like "+digits" (7-15 digits), or null.
function normalizePhoneE164(val) {
  if (typeof val !== "string" && typeof val !== "number") return null;
  const raw = String(val).trim();
  if (!raw) return null;
  const digits = raw.replace(/[^\d]/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  return `+${digits}`;
}

function isValidIsoDate(val) {
  if (typeof val !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const [y, m, d] = val.split("-").map(Number);
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Validate an IANA time zone identifier using the runtime's ICU data (e.g. "Asia/Kolkata").
function isValidTimeZone(val) {
  if (typeof val !== "string" || !val || val.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: val });
    return true;
  } catch {
    return false;
  }
}

// Server-side "today" in UTC as YYYY-MM-DD (pool timezone is Z).
function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function safeDateLabel(val) {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }
  const s = String(val);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return s;
}

module.exports = {
  hashPassword,
  verifyPassword,
  verifyPasswordDummy,
  hashSessionToken,
  generateToken,
  generateId,
  generatePaymentReference,
  generateTemporaryPassword,
  cleanText,
  cleanMultilineText,
  parseCanonicalDecimal,
  isNonNegativeNumber,
  isPositiveNumber,
  toMoney,
  isValidUsername,
  normalizeUsername,
  isValidInstituteCode,
  isValidPassword,
  validatePasswordStrength,
  isValidUpiVpa,
  isValidUpiRef,
  normalizeUpiRef,
  normalizePhoneE164,
  isValidIsoDate,
  isValidTimeZone,
  todayIsoDate,
  safeDateLabel
};
