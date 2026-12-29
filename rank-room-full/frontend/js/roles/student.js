let currentSession = null;
let activeTab = "ranks";
let wsData = { results: [], fees: [], announcements: [], rankRoom: [] };

const TABS = [
  { id: "ranks", label: "Rank Room", icon: "fa-trophy" },
  { id: "marks", label: "My Marks", icon: "fa-square-poll-vertical" },
  { id: "fees", label: "My Fees", icon: "fa-receipt" },
  { id: "notices", label: "Notices", icon: "fa-bullhorn" }
];

async function refreshCurrentView(silent = false) {
  const q = currentSession.activeInstituteId ? `?instituteId=${encodeURIComponent(currentSession.activeInstituteId)}` : "";
  try {
    const [data, ranks] = await Promise.all([
      apiFetch(`/workspace/data${q}`),
      apiFetch(`/rank-room${q}`)
    ]);
    wsData = { ...data, rankRoom: ranks.entries || ranks.leaderboard || [] };
    if (!silent) clearErrorBanner("bannerBox");
  } catch (err) {
    if (!silent) showBanner("bannerBox", err.message, "err");
  }
  renderTab();
}

function renderTab() {
  const headings = { ranks: "Rank Room", marks: "My Marks", fees: "My Fees", notices: "Notices" };
  document.getElementById("pageHeading").textContent = headings[activeTab] || "Rank Room";

  const ranks = wsData.rankRoom || [];
  const results = wsData.results || [];
  const fees = wsData.fees || [];
  const notices = wsData.announcements || [];
  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>Leaderboard Entries</span><strong>${ranks.length}</strong></div>
    <div class="stat-card"><span>My Tests</span><strong>${results.length}</strong></div>
    <div class="stat-card"><span>Pending Fees</span><strong>${fees.filter(f => f.status !== "PAID").length}</strong></div>
    <div class="stat-card"><span>Notices</span><strong>${notices.length}</strong></div>
  `;

  if (activeTab === "ranks") {
    const rows = ranks.map((r, idx) => `
      <tr>
        <td>#${escapeHtml(r.rank_position ?? idx + 1)}${r.is_topper ? ' <span class="badge paid">Topper</span>' : ""}</td>
        <td><strong>${escapeHtml(r.full_name || r.student_name || "Student")}</strong></td>
        <td>${escapeHtml(r.test_title || "-")}</td>
        <td>${escapeHtml(formatDate(r.test_date))}</td>
        <td>${escapeHtml(r.marks_obtained ?? "-")} / ${escapeHtml(r.max_marks ?? "-")}</td>
        <td>${escapeHtml(r.percentile ?? "-")}%</td>
      </tr>
    `).join("") || `<tr><td colspan="6">No rank records yet.</td></tr>`;
    document.getElementById("roleContent").innerHTML = `<div class="table-panel"><div class="table-heading"><h3>Rank Room Leaderboard</h3></div><div class="table-scroll"><table><thead><tr><th>Rank</th><th>Student</th><th>Test</th><th>Date</th><th>Marks</th><th>Percentile</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  } else if (activeTab === "marks") {
    const rows = results.map(r => `
      <tr>
        <td>${escapeHtml(r.test_title || r.title || "Test")}</td>
        <td>${escapeHtml(formatDate(r.test_date))}</td>
        <td>${escapeHtml(r.marks_obtained)} / ${escapeHtml(r.max_marks ?? "-")}</td>
        <td>#${escapeHtml(r.rank_position ?? "-")}</td>
        <td>${escapeHtml(r.percentile ?? "-")}%</td>
      </tr>
    `).join("") || `<tr><td colspan="5">No marks published yet.</td></tr>`;
    document.getElementById("roleContent").innerHTML = `<div class="table-panel"><div class="table-heading"><h3>My Test Scores</h3></div><div class="table-scroll"><table><thead><tr><th>Test</th><th>Date</th><th>Marks</th><th>Rank</th><th>Percentile</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  } else if (activeTab === "fees") {
    const rows = fees.map(f => `
      <tr>
        <td>${escapeHtml(f.title)}</td>
        <td>₹${escapeHtml(f.amount_due)}</td>
        <td><span class="badge ${f.status === "PAID" ? "paid" : "pending"}">${escapeHtml(f.status)}</span></td>
        <td>${escapeHtml(f.upi_ref || "-")}</td>
      </tr>
    `).join("") || `<tr><td colspan="4">No fee records.</td></tr>`;
    document.getElementById("roleContent").innerHTML = `<div class="table-panel"><div class="table-heading"><h3>Fee Status</h3></div><div class="table-scroll"><table><thead><tr><th>Title</th><th>Amount</th><th>Status</th><th>UPI Ref</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  } else {
    const rows = notices.map(a => `
      <tr>
        <td><strong>${escapeHtml(a.title)}</strong></td>
        <td>${escapeHtml(a.message)}</td>
      </tr>
    `).join("") || `<tr><td colspan="2">No notices yet.</td></tr>`;
    document.getElementById("roleContent").innerHTML = `<div class="table-panel"><div class="table-heading"><h3>Institute Notices</h3></div><div class="table-scroll"><table><thead><tr><th>Title</th><th>Message</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["STUDENT"]);
  if (!currentSession) return;
  const onSelect = (tab) => { activeTab = tab; renderWorkspaceShell(currentSession, activeTab, TABS, onSelect); renderTab(); };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000, () => false);
});
