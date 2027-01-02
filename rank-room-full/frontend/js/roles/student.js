let currentSession = null;
let activeTab = "ranks";
let wsData = { results: [], fees: [], announcements: [], rankRoom: [] };
let rankPage = 1;
let rankMeta = { page: 1, pageSize: 25, total: 0, totalPages: 1, hasMore: false };
let studentViewLoaded = false;

const TABS = [
  { id: "ranks", label: "Rank Room", icon: "fa-trophy" },
  { id: "marks", label: "My Marks", icon: "fa-square-poll-vertical" },
  { id: "attendance", label: "Attendance", icon: "fa-calendar-check" },
  { id: "fees", label: "My Fees", icon: "fa-receipt" },
  { id: "notices", label: "Notices", icon: "fa-bullhorn" }
];

async function refreshCurrentView(silent = false) {
  const q = currentSession.activeInstituteId ? `instituteId=${encodeURIComponent(currentSession.activeInstituteId)}` : "";
  if (!studentViewLoaded) {
    const content = document.getElementById("roleContent");
    if (content) content.innerHTML = renderSkeleton(4);
  }
  try {
    const [data, ranks] = await Promise.all([
      apiFetch(`/workspace/data${q ? "?" + q : ""}`),
      apiFetch(`/rank-room?${[q, `page=${rankPage}`, "pageSize=25"].filter(Boolean).join("&")}`)
    ]);
    wsData = { ...data, rankRoom: ranks.entries || [] };
    rankMeta = {
      page: Number(ranks.page) || rankPage,
      pageSize: Number(ranks.pageSize) || 25,
      total: Number(ranks.total) || 0,
      totalPages: Number(ranks.totalPages) || 1,
      hasMore: Boolean(ranks.hasMore)
    };
    studentViewLoaded = true;
    if (!silent) clearErrorBanner("bannerBox");
  } catch (err) {
    if (!silent) showBanner("bannerBox", err.message, "err");
  }
  renderTab();
}

function renderTab() {
  const headings = { ranks: "Rank Room", marks: "My Marks", attendance: "My Attendance", fees: "My Fees", notices: "Notices" };
  document.getElementById("pageHeading").textContent = headings[activeTab] || "Rank Room";

  const ranks = wsData.rankRoom || [];
  const results = wsData.results || [];
  const fees = wsData.fees || [];
  const notices = wsData.announcements || [];
  const outstanding = fees.reduce((sum, f) => sum + toAmount(f.outstanding), 0);
  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>My Leaderboard Rows</span><strong>${ranks.length}</strong></div>
    <div class="stat-card"><span>My Tests</span><strong>${results.length}</strong></div>
    <div class="stat-card"><span>Outstanding Fees</span><strong>${escapeHtml(money(outstanding))}</strong></div>
    <div class="stat-card"><span>Notices</span><strong>${notices.length}</strong></div>
  `;

  const container = document.getElementById("roleContent");
  if (activeTab === "ranks") {
    const rows = ranks.map((r, idx) => `
      <tr>
        <td>#${escapeHtml(r.rank_position ?? idx + 1)}${r.is_topper ? ' <span class="badge paid">Topper</span>' : ""}</td>
        <td><strong>${escapeHtml(r.test_title || "-")}</strong></td>
        <td>${escapeHtml(formatDate(r.test_date))}</td>
        <td>${escapeHtml(r.marks_obtained ?? "-")} / ${escapeHtml(r.max_marks ?? "-")}</td>
        <td>${escapeHtml(r.percentile ?? "-")}%</td>
      </tr>
    `).join("");
    container.innerHTML = `<div class="table-panel"><div class="table-heading"><h3>My Rank Room Entries</h3></div>${rows ? `<div class="table-scroll"><table><thead><tr><th>Rank</th><th>Test</th><th>Date</th><th>Marks</th><th>Percentile</th></tr></thead><tbody>${rows}</tbody></table></div>` : renderEmptyState({ title: "No rank records yet", message: "Your leaderboard entries appear here once marks are published.", icon: "🏆" })}${renderPagination(rankMeta)}</div>`;
  } else if (activeTab === "marks") {
    const rows = results.map(r => `
      <tr>
        <td><strong>${escapeHtml(r.test_title || r.title || "Test")}</strong></td>
        <td>${escapeHtml(formatDate(r.test_date))}</td>
        <td>${escapeHtml(r.marks_obtained)} / ${escapeHtml(r.max_marks ?? "-")}</td>
        <td>#${escapeHtml(r.rank_position ?? "-")}${r.is_topper ? ' <span class="badge paid">Topper</span>' : ""}</td>
        <td>${escapeHtml(r.percentile ?? "-")}%</td>
        <td>${escapeHtml(r.remarks || "-")}</td>
      </tr>
    `).join("");
    const emptyRows = results.length === 0;
    container.innerHTML = `<div class="table-panel"><div class="table-heading"><h3>My Test Scores</h3></div>${emptyRows ? renderEmptyState({ title: "No marks published yet", message: "Test scores appear here once results are published.", icon: "📝" }) : `<div class="table-scroll"><table><thead><tr><th>Test</th><th>Date</th><th>Marks</th><th>Rank</th><th>Percentile</th><th>Remarks</th></tr></thead><tbody>${rows}</tbody></table></div>`}</div>`;
  } else if (activeTab === "attendance") {
    const attRows = wsData.attendance || [];
    const attSummary = wsData.attendanceSummary || summarizeAttendance(attRows);
    const pct = (attSummary.percentage === null || attSummary.percentage === undefined) ? "—" : `${attSummary.percentage}%`;
    const attCards = `
      <div class="att-stat present"><span>Present (P)</span><strong>${attSummary.PRESENT || 0}</strong></div>
      <div class="att-stat late"><span>Late (L)</span><strong>${attSummary.LATE || 0}</strong></div>
      <div class="att-stat absent"><span>Absent (A)</span><strong>${attSummary.ABSENT || 0}</strong></div>
      <div class="att-stat percent"><span>Attendance %</span><strong>${pct}</strong></div>`;
    const attTableRows = attRows.map(a => `
      <tr>
        <td>${escapeHtml(formatDate(a.date))}</td>
        <td>${escapeHtml(a.batch_name || "Batch")}</td>
        <td>${attendanceBadge(a.status)}</td>
      </tr>`).join("");
    container.innerHTML = `
      <div class="att-summary-grid">${attCards}</div>
      <div class="table-panel">
        <div class="table-heading"><h3>My Attendance Record</h3>
          <span class="cell-note">P = Present · L = Late · A = Absent (late counts as attended)</span>
        </div>
        ${attRows.length
          ? `<div class="table-scroll"><table><thead><tr><th>Date</th><th>Batch</th><th>Status</th></tr></thead><tbody>${attTableRows}</tbody></table></div>`
          : renderEmptyState({ title: "No attendance marked yet", message: "Your teacher's daily attendance will appear here.", icon: "🗓️" })}
      </div>`;
  } else if (activeTab === "fees") {
    const rows = fees.map(f => {
      let action = "-";
      if (f.upi_uri && f.payable) {
        action = `<button type="button" class="small-btn js-upi-details" data-fee-id="${escapeHtml(f.id)}">UPI details</button>`;
      } else if (f.status === "PENDING_VERIFICATION") {
        action = `<span class="cell-note">Awaiting verification</span>`;
      }
      const refs = [
        f.payment_ref ? `<div class="cell-note">Ref: <code>${escapeHtml(f.payment_ref)}</code></div>` : "",
        f.upi_ref ? `<div class="cell-note">UTR: ${escapeHtml(f.upi_ref)}</div>` : ""
      ].join("");
      const note = f.verification_note ? `<div class="cell-note">Note: ${escapeHtml(f.verification_note)}</div>` : "";
      return `
      <tr>
        <td><strong>${escapeHtml(f.title)}</strong>${f.period ? `<div class="cell-note">${escapeHtml(f.period)}</div>` : ""}${f.due_date ? `<div class="cell-note">Due ${escapeHtml(formatDate(f.due_date))}</div>` : ""}</td>
        <td>${escapeHtml(money(f.amount_due))}</td>
        <td>${escapeHtml(money(f.amount_paid))}</td>
        <td><strong>${escapeHtml(money(f.outstanding))}</strong></td>
        <td>${statusBadge(f.status)}${note}</td>
        <td>${refs || "-"}</td>
        <td>${action}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="7">No fee records.</td></tr>`;
    const vpa = wsData.institute?.upi_vpa;
    container.innerHTML = `
      <p class="helper-text">UPI payments are submitted by your linked parent or guardian. ${vpa ? `Institute UPI ID: <strong>${escapeHtml(vpa)}</strong>.` : "The institute has not configured a UPI ID yet."}</p>
      <div class="table-panel"><div class="table-heading"><h3>Fee Status</h3></div><div class="table-scroll"><table><thead><tr><th>Fee</th><th>Amount Due</th><th>Paid</th><th>Outstanding</th><th>Status</th><th>References</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
    container.querySelectorAll(".js-upi-details").forEach(btn => {
      btn.addEventListener("click", () => {
        const f = fees.find(x => x.id === btn.dataset.feeId);
        if (f && isSafeUpiUri(f.upi_uri)) {
          openUpiDialog({
            uri: f.upi_uri,
            vpa: wsData.institute?.upi_vpa || f.institute_upi_vpa,
            ref: f.payment_ref,
            amount: f.outstanding,
            note: `Fee ${f.title}`
          });
        }
      });
    });
  } else {
    const rows = notices.map(a => `
      <tr>
        <td><strong>${escapeHtml(a.title)}</strong></td>
        <td class="prose-cell">${escapeHtml(a.message)}</td>
        <td>${escapeHtml(formatDate(a.created_at))}</td>
      </tr>
    `).join("");
    const emptyRows = notices.length === 0;
    container.innerHTML = `<div class="table-panel"><div class="table-heading"><h3>Institute Notices</h3></div>${emptyRows ? renderEmptyState({ title: "No notices yet", message: "Notices posted to the institute appear here.", icon: "📢" }) : `<div class="table-scroll"><table><thead><tr><th>Title</th><th>Message</th><th>Date</th></tr></thead><tbody>${rows}</tbody></table></div>`}</div>`;
  }
  if (container && container.innerHTML) applyLazyImages(container);
}

document.addEventListener("click", async (e) => {
  const pager = e.target.closest(".pagination button[data-page]");
  if (!pager || pager.disabled) return;
  const next = Number(pager.dataset.page);
  if (!Number.isFinite(next) || next === rankPage) return;
  rankPage = Math.max(1, next);
  await refreshCurrentView();
});

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["STUDENT"]);
  if (!currentSession) return;
  currentSession = await ensurePasswordCurrent(currentSession);
  if (!currentSession) return;
  const onSelect = (tab) => { activeTab = tab; renderWorkspaceShell(currentSession, activeTab, TABS, onSelect); renderTab(); };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000);
});
