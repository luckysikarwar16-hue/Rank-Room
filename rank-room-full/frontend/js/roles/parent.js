let currentSession = null;
let activeTab = "child";
let wsData = { results: [], fees: [], announcements: [] };
let pendingUpiFee = null;

const TABS = [
  { id: "child", label: "Child Progress", icon: "fa-child-reaching" },
  { id: "fees", label: "Pay Fees (UPI)", icon: "fa-credit-card" },
  { id: "notices", label: "Notices", icon: "fa-bullhorn" }
];

async function refreshCurrentView(silent = false) {
  const q = currentSession.activeInstituteId ? `?instituteId=${encodeURIComponent(currentSession.activeInstituteId)}` : "";
  try {
    wsData = await apiFetch(`/workspace/data${q}`);
    if (!silent) clearErrorBanner("bannerBox");
  } catch (err) {
    if (!silent) showBanner("bannerBox", err.message, "err");
  }
  renderTab();
}

function renderInlineUpiPanel() {
  if (!pendingUpiFee) return "";
  return `
    <form class="form-card" id="parentUpiForm" onsubmit="confirmParentUpiSubmit(event)">
      <h3>Pay Fee via UPI</h3>
      <p style="font-size:12px;color:var(--text);margin-top:6px;">
        Student: <strong>${escapeHtml(pendingUpiFee.student)}</strong> &middot;
        Fee: <strong>${escapeHtml(pendingUpiFee.title)}</strong> &middot;
        Amount: <strong>₹${escapeHtml(pendingUpiFee.amount)}</strong>
        ${pendingUpiFee.upiVpa ? ` &middot; Pay to UPI: <strong>${escapeHtml(pendingUpiFee.upiVpa)}</strong>` : ""}
      </p>
      <div class="form-grid">
        <div class="form-group">
          <label for="parentUpiRefInput">UPI Reference / UTR ID</label>
          <input id="parentUpiRefInput" name="upiRef" required minlength="4" maxlength="64" pattern="[a-zA-Z0-9/_-]{4,64}" placeholder="Enter 12-digit UTR or ref ID" />
        </div>
      </div>
      <div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap;">
        <button type="submit" class="primary-btn">Confirm Payment</button>
        <button type="button" class="secondary-btn" onclick="cancelParentUpi()">Cancel</button>
      </div>
    </form>
  `;
}

function renderTab() {
  const headings = { child: "Child Progress", fees: "Pay Fees (UPI)", notices: "Notices" };
  document.getElementById("pageHeading").textContent = headings[activeTab] || "Child Progress";

  const fees = wsData.fees || [];
  const results = wsData.results || [];
  const notices = wsData.announcements || [];
  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>Tests Recorded</span><strong>${results.length}</strong></div>
    <div class="stat-card"><span>Pending Fees</span><strong>${fees.filter(f => f.status !== "PAID").length}</strong></div>
    <div class="stat-card"><span>Notices</span><strong>${notices.length}</strong></div>
  `;

  const container = document.getElementById("roleContent");
  if (activeTab === "child") {
    const rows = results.map(r => `
      <tr>
        <td><strong>${escapeHtml(r.student_name || "Child")}</strong></td>
        <td>${escapeHtml(r.test_title || r.title || "Test")}</td>
        <td>${escapeHtml(formatDate(r.test_date))}</td>
        <td>${escapeHtml(r.marks_obtained)} / ${escapeHtml(r.max_marks ?? "-")}</td>
        <td>#${escapeHtml(r.rank_position ?? "-")}</td>
        <td>${escapeHtml(r.percentile ?? "-")}%</td>
      </tr>
    `).join("") || `<tr><td colspan="6">No results yet.</td></tr>`;
    container.innerHTML = `<div class="table-panel"><div class="table-heading"><h3>Linked Child Results</h3></div><div class="table-scroll"><table><thead><tr><th>Student</th><th>Test</th><th>Date</th><th>Marks</th><th>Rank</th><th>Percentile</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  } else if (activeTab === "fees") {
    const rows = fees.map(f => `
      <tr>
        <td><strong>${escapeHtml(f.student_name || "Child")}</strong></td>
        <td>${escapeHtml(f.title)}</td>
        <td>₹${escapeHtml(f.amount_due)}</td>
        <td>${escapeHtml(f.institute_upi_vpa || "-")}</td>
        <td><span class="badge ${f.status === "PAID" ? "paid" : "pending"}">${escapeHtml(f.status)}</span></td>
        <td>${escapeHtml(f.upi_ref || "-")}</td>
        <td>${f.status === "PAID" ? "-" : `<button type="button" class="small-btn js-pay-fee" data-fee-id="${escapeHtml(f.id)}" data-upi="${escapeHtml(f.institute_upi_vpa || "")}" data-student="${escapeHtml(f.student_name || "Child")}" data-title="${escapeHtml(f.title)}" data-amount="${escapeHtml(f.amount_due)}">Pay UPI</button>`}</td>
      </tr>
    `).join("") || `<tr><td colspan="7">No fees found.</td></tr>`;
    container.innerHTML = `${renderInlineUpiPanel()}<div class="table-panel"><div class="table-heading"><h3>Fee Demands</h3></div><div class="table-scroll"><table><thead><tr><th>Student</th><th>Title</th><th>Amount</th><th>Institute UPI</th><th>Status</th><th>UPI Ref</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
    container.querySelectorAll(".js-pay-fee").forEach(btn => {
      btn.addEventListener("click", () => {
        pendingUpiFee = {
          feeId: btn.dataset.feeId,
          upiVpa: btn.dataset.upi,
          student: btn.dataset.student,
          title: btn.dataset.title,
          amount: btn.dataset.amount
        };
        renderTab();
        const inp = document.getElementById("parentUpiRefInput");
        if (inp) inp.focus();
      });
    });
  } else {
    const rows = notices.map(a => `
      <tr>
        <td><strong>${escapeHtml(a.title)}</strong></td>
        <td>${escapeHtml(a.message)}</td>
      </tr>
    `).join("") || `<tr><td colspan="2">No notices yet.</td></tr>`;
    container.innerHTML = `<div class="table-panel"><div class="table-heading"><h3>Institute Notices</h3></div><div class="table-scroll"><table><thead><tr><th>Title</th><th>Message</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  }
}

function cancelParentUpi() {
  pendingUpiFee = null;
  renderTab();
}

async function confirmParentUpiSubmit(e) {
  e.preventDefault();
  if (!pendingUpiFee) return;
  const btn = e.submitter || e.target.querySelector('button[type="submit"]');
  const upiRef = (new FormData(e.target).get("upiRef") || "").toString().trim();
  if (upiRef.length < 4) {
    showBanner("bannerBox", "UPI Reference must be at least 4 characters.", "err");
    return;
  }
  if (btn) btn.disabled = true;
  try {
    await apiFetch("/fees/pay-upi", { method: "POST", body: JSON.stringify({ feeId: pendingUpiFee.feeId, upiRef }) });
    pendingUpiFee = null;
    showBanner("bannerBox", "UPI payment recorded.", "ok");
    await refreshCurrentView();
  } catch (err) {
    showBanner("bannerBox", err.message, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["PARENT"]);
  if (!currentSession) return;
  const onSelect = (tab) => { pendingUpiFee = null; activeTab = tab; renderWorkspaceShell(currentSession, activeTab, TABS, onSelect); renderTab(); };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000, () => Boolean(pendingUpiFee));
});
