/**
 * Rank & percentile computation (C4, C6).
 *
 * Definition used across the API:
 *   rank       = 1 + number of results with a strictly higher score (competition ranking; ties share rank)
 *   percentile = ((number strictly below + 0.5 * number equal) / total) * 100, rounded to 2 dp
 *   single participant => percentile 100 (no peer cohort)
 *   is_topper  = score equals the highest score
 *
 * The implementation is a single O(n log n) sort + linear pass; callers persist the
 * returned rows with a batched update rather than one UPDATE per student.
 */
function computeRankings(results) {
  const rows = (Array.isArray(results) ? results : [])
    .map((r) => ({ id: r.id, score: Number(r.marks_obtained) }))
    .filter((r) => r.id !== undefined && r.id !== null && Number.isFinite(r.score));

  const total = rows.length;
  if (total === 0) return [];

  rows.sort((a, b) => (b.score - a.score) || String(a.id).localeCompare(String(b.id)));
  const topScore = rows[0].score;
  const out = new Array(total);
  let rank = 1;
  let groupStart = 0;

  for (let i = 0; i < total; i++) {
    if (i > 0 && rows[i].score !== rows[i - 1].score) {
      groupStart = i;
      rank = i + 1;
    }
    // We are inside a group of equal scores. Find the group end lazily.
    let groupEnd = i;
    while (groupEnd + 1 < total && rows[groupEnd + 1].score === rows[i].score) groupEnd++;
    if (i === groupStart) {
      const equal = groupEnd - groupStart + 1;
      const below = total - groupEnd - 1;
      const percentile = total === 1
        ? 100
        : Number((((below + 0.5 * equal) / total) * 100).toFixed(2));
      const isTopper = rows[i].score === topScore;
      for (let j = groupStart; j <= groupEnd; j++) {
        out[j] = { id: rows[j].id, rank_position: rank, percentile, is_topper: isTopper };
      }
    }
    i = groupEnd;
  }
  return out;
}

module.exports = { computeRankings };
