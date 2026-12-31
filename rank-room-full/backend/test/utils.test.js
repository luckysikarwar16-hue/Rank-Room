const test = require("node:test");
const assert = require("node:assert/strict");
const {
  hashPassword,
  verifyPassword,
  validatePasswordStrength,
  parseCanonicalDecimal,
  isNonNegativeNumber,
  isPositiveNumber,
  cleanText,
  isValidUsername,
  normalizeUsername,
  normalizePhoneE164,
  isValidUpiVpa,
  isValidUpiRef,
  isValidIsoDate,
  isValidTimeZone
} = require("../src/utils/security");
const { computeRankings } = require("../src/utils/ranking");
const { buildUpiUri } = require("../src/utils/upi");

test("passwords are salted and verified with scrypt", async () => {
  const hashA = await hashPassword("RankRoom@2026");
  const hashB = await hashPassword("RankRoom@2026");
  assert.notEqual(hashA, hashB, "each hash must use a fresh random salt");
  assert.equal(await verifyPassword("RankRoom@2026", hashA), true);
  assert.equal(await verifyPassword("RankRoom@2026", hashB), true);
  assert.equal(await verifyPassword("WrongPassword1", hashA), false);
  assert.equal(await verifyPassword("RankRoom@2026", "not-a-valid-hash"), false);
});

test("password strength policy enforces length, common passwords and username", () => {
  assert.equal(validatePasswordStrength("short").ok, false);
  assert.equal(validatePasswordStrength("          ").ok, false);
  assert.equal(validatePasswordStrength("password12").ok, false);
  assert.equal(validatePasswordStrength("OwnerDemo@2026", "owner_demo").ok, false);
  assert.equal(validatePasswordStrength("Password@2026").ok, false);
  assert.equal(validatePasswordStrength("RankRoom@2026", "owner_demo").ok, true);
});

test("decimal parsing rejects coercion tricks and enforces exact semantics", () => {
  assert.equal(parseCanonicalDecimal("12.50"), "12.50");
  assert.equal(parseCanonicalDecimal(12.5), "12.5");
  assert.equal(parseCanonicalDecimal("1e3"), null);
  assert.equal(parseCanonicalDecimal("0x10"), null);
  assert.equal(parseCanonicalDecimal("12.345"), null);
  assert.equal(parseCanonicalDecimal(["10"]), null);
  assert.equal(parseCanonicalDecimal(true), null);
  assert.equal(parseCanonicalDecimal(NaN), null);
  assert.equal(isNonNegativeNumber(0), true);
  assert.equal(isPositiveNumber(0), false);
  assert.equal(isPositiveNumber("0.01"), true);
  assert.equal(isPositiveNumber("1000000.01"), false);
});

test("text and identifier helpers normalise safely", () => {
  assert.equal(cleanText("  hello\u0000world  "), "helloworld");
  assert.equal(cleanText(["array"]), "");
  assert.equal(isValidUsername("Owner_Demo"), true);
  assert.equal(isValidUsername("bad name"), false);
  assert.equal(normalizeUsername("  Owner_Demo "), "owner_demo");
  assert.equal(normalizePhoneE164("+91 98765-43210"), "+919876543210");
  assert.equal(normalizePhoneE164("------"), null);
  assert.equal(normalizePhoneE164("123"), null);
  assert.equal(isValidUpiVpa("rankroom@upi"), true);
  assert.equal(isValidUpiVpa("not-a-vpa"), false);
  assert.equal(isValidUpiRef("UTR/12345_6"), true);
  assert.equal(isValidUpiRef("x"), false);
  assert.equal(isValidIsoDate("2024-02-29"), true);
  assert.equal(isValidIsoDate("2025-02-29"), false);
  assert.equal(isValidIsoDate("2026-13-01"), false);
  assert.equal(isValidIsoDate(["2026-04-15"]), false);
});

test("timezone validation accepts only real IANA identifiers", () => {
  assert.equal(isValidTimeZone("Asia/Kolkata"), true);
  assert.equal(isValidTimeZone("UTC"), true);
  assert.equal(isValidTimeZone("America/New_York"), true);
  assert.equal(isValidTimeZone("Moon/Base"), false);
  assert.equal(isValidTimeZone("Not/A_Zone"), false);
  assert.equal(isValidTimeZone(["Asia/Kolkata"]), false);
  assert.equal(isValidTimeZone(""), false);
});

test("computeRankings uses competition ranks, midpoint percentile and topper flag", () => {
  const rows = computeRankings([
    { id: "a", marks_obtained: 100 },
    { id: "b", marks_obtained: 90 },
    { id: "c", marks_obtained: 90 },
    { id: "d", marks_obtained: 80 }
  ]);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId.a.rank_position, 1);
  assert.equal(byId.a.percentile, 87.5);
  assert.equal(byId.a.is_topper, true);
  assert.equal(byId.b.rank_position, 2);
  assert.equal(byId.c.rank_position, 2);
  assert.equal(byId.b.percentile, 50);
  assert.equal(byId.c.percentile, 50);
  assert.equal(byId.b.is_topper, false);
  assert.equal(byId.d.rank_position, 4);
  assert.equal(byId.d.percentile, 12.5);

  const single = computeRankings([{ id: "only", marks_obtained: 61 }]);
  assert.deepEqual(single, [{ id: "only", rank_position: 1, percentile: 100, is_topper: true }]);
  assert.deepEqual(computeRankings([]), []);
});

test("buildUpiUri produces a valid upi:// deep link and rejects bad input", () => {
  const uri = buildUpiUri({
    vpa: "rankroom@upi",
    payeeName: "Rank Room Demo Institute",
    amount: 1500,
    reference: "RRDEMO0000000001",
    note: "Fee December Tuition Fee"
  });
  assert.match(uri, /^upi:\/\/pay\?/);
  assert.match(uri, /pa=rankroom%40upi/);
  assert.match(uri, /am=1500\.00/);
  assert.match(uri, /cu=INR/);
  assert.match(uri, /tr=RRDEMO0000000001/);
  assert.throws(() => buildUpiUri({ vpa: "bad", payeeName: "X", amount: 10, reference: "RR1234" }));
  assert.throws(() => buildUpiUri({ vpa: "rankroom@upi", payeeName: "X", amount: 0.5, reference: "RR1234" }));
  assert.throws(() => buildUpiUri({ vpa: "rankroom@upi", payeeName: "X", amount: 10, reference: "x" }));
});
