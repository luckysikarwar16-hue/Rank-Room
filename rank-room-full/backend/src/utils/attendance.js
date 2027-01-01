/* Attendance status helpers shared by the API and tests.
 *
 * The UI marks attendance with three codes:
 *   P = PRESENT, L = LATE, A = ABSENT.
 * A student who is late still attended, so the attendance percentage counts
 * PRESENT + LATE as present-equivalent. ABSENT is excluded.
 */

const ATTENDANCE_STATUSES = ["PRESENT", "LATE", "ABSENT"];

const STATUS_ALIASES = {
  P: "PRESENT",
  PRESENT: "PRESENT",
  L: "LATE",
  LATE: "LATE",
  A: "ABSENT",
  ABSENT: "ABSENT"
};

function normalizeAttendanceStatus(value) {
  if (value === null || value === undefined) return null;
  const key = String(value).trim().toUpperCase();
  return STATUS_ALIASES[key] || null;
}

function emptySummary() {
  return {
    PRESENT: 0,
    LATE: 0,
    ABSENT: 0,
    marked: 0,
    total: 0,
    attended: 0,
    percentage: null
  };
}

// Summarise rows that expose either `.status` (PRESENT/LATE/ABSENT or P/L/A).
function summarizeAttendance(rows) {
  const summary = emptySummary();
  for (const row of Array.isArray(rows) ? rows : []) {
    const status = normalizeAttendanceStatus(row && row.status);
    if (!status) continue;
    summary[status] += 1;
    summary.marked += 1;
  }
  summary.total = summary.marked;
  summary.attended = summary.PRESENT + summary.LATE;
  summary.percentage = summary.marked > 0
    ? Math.round((summary.attended / summary.marked) * 10000) / 100
    : null;
  return summary;
}

module.exports = {
  ATTENDANCE_STATUSES,
  normalizeAttendanceStatus,
  summarizeAttendance,
  emptySummary
};
