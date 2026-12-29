let currentSession = null;
let activeTab = "overview";
let overviewCache = { institutes: [], stats: {} };

const TABS = [
  { id: "overview", label: "Overview", icon: "fa-chart-pie" },
  { id: "institutes", label: "Institutes", icon: "fa-building" }
];

async function refreshCurrentView(silent = false) {
  try {
    overviewCache = await apiFetch("/admin/overview");
    if (!silent) clearErrorBanner("bannerBox");
  } catch (err) {
    if (!silent) showBanner("bannerBox", err.message, "err");
  }
  renderTab();
}

function renderTab() {
  document.getElementById("pageHeading").textContent = activeTab === "overview" ? "Platform Overview" : "Institutes";
  const stats = overviewCache.stats || {};
  const institutes = overviewCache.institutes || [];

  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>Total Institutes</span><strong>${escapeHtml(stats.institutes ?? institutes.length)}</strong></div>
    <div class="stat-card"><span>Active Users</span><strong>${escapeHtml(stats.users ?? "—")}</strong></div>
    <div class="stat-card"><span>Total Students</span><strong>${escapeHtml(stats.students ?? "—")}</strong></div>
  `;

  const createForm = `
    <form class="form-card" autocomplete="off" onsubmit="createInstituteSubmit(event)">
      <h3>Create Institute &amp; Owner</h3>
      <div class="form-grid">
        <div class="form-group"><label>Institute Name</label><input name="name" required maxlength="120" placeholder="Apex Academy" /></div>
        <div class="form-group"><label>Code</label><input name="instituteCode" required maxlength="32" placeholder="INST103" /></div>
        <div class="form-group"><label>UPI VPA</label><input name="upiVpa" maxlength="120" placeholder="apex@upi" /></div>
        <div class="form-group"><label>Owner Username</label><input name="ownerUsername" required maxlength="64" autocomplete="off" placeholder="e.g. institute owner username" /></div>
        <div class="form-group"><label>Owner Full Name</label><input name="ownerName" required maxlength="120" placeholder="Rajesh Sharma" /></div>
        <div class="form-group"><label>Owner Password</label><input name="ownerPassword" type="password" required minlength="6" autocomplete="new-password" /></div>
      </div>
      <button type="submit" class="primary-btn" style="margin-top:12px;">Create Institute</button>
    </form>
  `;

  const rows = institutes.map(i => `
    <tr>
      <td><strong>${escapeHtml(i.name)}</strong></td>
      <td>${escapeHtml(i.institute_code || i.id)}</td>
      <td>${escapeHtml(i.upi_vpa || "-")}</td>
      <td><span class="badge">${escapeHtml(i.status || "ACTIVE")}</span></td>
    </tr>
  `).join("") || `<tr><td colspan="4">No institutes found.</td></tr>`;

  const table = `
    <div class="table-panel">
      <div class="table-heading"><h3>Platform Institutes</h3></div>
      <div class="table-scroll">
        <table><thead><tr><th>Name</th><th>Code</th><th>UPI</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
    </div>
  `;

  document.getElementById("roleContent").innerHTML = activeTab === "institutes" ? (createForm + table) : (table + createForm);
}

async function createInstituteSubmit(e) {
  e.preventDefault();
  const btn = e.submitter || e.target.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  const fd = new FormData(e.target);
  try {
    await apiFetch("/admin/institutes", {
      method: "POST",
      body: JSON.stringify(Object.fromEntries(fd.entries()))
    });
    e.target.reset();
    showBanner("bannerBox", "Institute created successfully.", "ok");
    await refreshCurrentView();
  } catch (err) {
    showBanner("bannerBox", err.message, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["SUPER_ADMIN"]);
  if (!currentSession) return;
  const onSelect = (tab) => {
    activeTab = tab;
    renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
    renderTab();
  };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000, () => false);
});
