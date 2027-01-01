const test = require("node:test");
const assert = require("node:assert");
const {
  normalizeAttendanceStatus,
  summarizeAttendance,
  ATTENDANCE_STATUSES
} = require("../src/utils/attendance");

test("attendance status normalises P/L/A codes and full names", () => {
  assert.equal(normalizeAttendanceStatus("P"), "PRESENT");
  assert.equal(normalizeAttendanceStatus("present"), "PRESENT");
  assert.equal(normalizeAttendanceStatus(" L "), "LATE");
  assert.equal(normalizeAttendanceStatus("late"), "LATE");
  assert.equal(normalizeAttendanceStatus("A"), "ABSENT");
  assert.equal(normalizeAttendanceStatus("ABSENT"), "ABSENT");
  assert.equal(normalizeAttendanceStatus("X"), null);
  assert.equal(normalizeAttendanceStatus(""), null);
  assert.equal(normalizeAttendanceStatus(null), null);
  assert.deepEqual(ATTENDANCE_STATUSES, ["PRESENT", "LATE", "ABSENT"]);
});

test("summarizeAttendance counts marks and percentage (late counts as attended)", () => {
  const summary = summarizeAttendance([
    { status: "PRESENT" },
    { status: "P" },
    { status: "LATE" },
    { status: "A" },
    { status: "weird" }
  ]);
  assert.equal(summary.PRESENT, 2);
  assert.equal(summary.LATE, 1);
  assert.equal(summary.ABSENT, 1);
  assert.equal(summary.marked, 4);
  assert.equal(summary.total, 4);
  assert.equal(summary.attended, 3);
  assert.equal(summary.percentage, 75);
});

test("summarizeAttendance handles empty input", () => {
  const summary = summarizeAttendance([]);
  assert.equal(summary.marked, 0);
  assert.equal(summary.percentage, null);
  assert.deepEqual(summarizeAttendance(null).PRESENT, 0);
});
