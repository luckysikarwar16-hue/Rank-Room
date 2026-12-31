let currentSession = null;
let activeTab = "overview";
let overviewCache = { institutes: [], stats: {} };
let adminViewLoaded = false;

const TABS = [
  { id: "overview", label: "Overview", icon: "fa-chart-pie" },
  { id: "institutes", label: "Institutes", icon: "fa-building" }
];

async function refreshCurrentView(silent = false) {
  if (!adminViewLoaded) {
    const content = document.getElementById("roleContent");
    if (content) content.innerHTML = renderSkeleton(3);
  }
  try {
    overviewCache = await apiFetch("/admin/overview");
    if (!silent) clearErrorBanner("bannerBox");
    adminViewLoaded = true;
  } catch (err) {
    if (!silent) showBanner("bannerBox", err.message, "err");
  }
  renderTab();
}

function renderInstituteRows(institutes) {
  if (!institutes.length) return renderEmptyState({ title: "No institutes found", message: "Create an institute to get started.", icon: "🏛️" });
  return institutes.map(i => `
    <tr>
      <td><strong>${escapeHtml(i.name)}</strong><div class="cell-note">${escapeHtml(i.institute_code || i.id)}</div></td>
      <td>${escapeHtml(i.owner_username || "-")}</td>
      <td>${escapeHtml(i.upi_vpa || "-")}</td>
      <td><span class="badge ${i.status === "ACTIVE" ? "paid" : "pending"}">${escapeHtml(i.status || "ACTIVE")}</span></td>
      <td>
        <div class="row-actions">
          <button type="button" class="small-btn js-edit-vpa" data-id="${escapeHtml(i.id)}" data-name="${escapeHtml(i.name)}">Change UPI ID</button>
          ${i.owner_user_id ? `<button type="button" class="small-btn js-reset-owner" data-user-id="${escapeHtml(i.owner_user_id)}" data-inst-id="${escapeHtml(i.id)}" data-name="${escapeHtml(i.owner_username || i.name)}">Reset owner password</button>` : ""}
        </div>
      </td>
    </tr>
  `).join("");
}

function renderTab() {
  document.getElementById("pageHeading").textContent = activeTab === "overview" ? "Platform Overview" : "Institutes";
  const stats = overviewCache.stats || {};
  const institutes = overviewCache.institutes || [];

  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>Total Institutes</span><strong>${escapeHtml(stats.institutes ?? institutes.length)}</strong></div>
    <div class="stat-card"><span>Active Users</span><strong>${escapeHtml(stats.users ?? 0)}</strong></div>
    <div class="stat-card"><span>Total Students</span><strong>${escapeHtml(stats.students ?? 0)}</strong></div>
  `;

  const createForm = `
    <form class="form-card" id="createInstituteForm" autocomplete="off">
      <h3>Create Institute &amp; Owner</h3>
      <p class="helper-text">The owner receives a temporary password and must set a new one on first sign-in. Passwords need at least 10 characters and cannot be a common password or contain the username.</p>
      <div class="form-grid">
        <div class="form-group"><label for="ciName">Institute Name</label><input id="ciName" name="name" required maxlength="120" placeholder="Apex Academy" /></div>
        <div class="form-group"><label for="ciCode">Code</label><input id="ciCode" name="instituteCode" required minlength="3" maxlength="32" pattern="[A-Za-z0-9_-]{3,32}" placeholder="INST103" /></div>
        <div class="form-group"><label for="ciVpa">UPI VPA (optional)</label><input id="ciVpa" name="upiVpa" maxlength="120" placeholder="apex@upi" /></div>
        <div class="form-group"><label for="ciOwnerUser">Owner Username</label><input id="ciOwnerUser" name="ownerUsername" required minlength="3" maxlength="64" pattern="[a-zA-Z0-9._-]{3,64}" autocomplete="off" placeholder="e.g. apex_owner" /></div>
        <div class="form-group"><label for="ciOwnerName">Owner Full Name</label><input id="ciOwnerName" name="ownerName" required maxlength="120" placeholder="Rajesh Sharma" /></div>
        <div class="form-group"><label for="ciOwnerPass">Temporary Owner Password</label><input id="ciOwnerPass" name="ownerPassword" type="password" required minlength="10" maxlength="128" autocomplete="new-password" placeholder="At least 10 characters" /></div>
      </div>
      <button type="submit" class="primary-btn" style="margin-top:12px;">Create Institute</button>
    </form>
  `;

  const table = `
    <div class="table-panel">
      <div class="table-heading"><h3>Platform Institutes</h3></div>
      <div class="table-scroll">
        <table><thead><tr><th>Institute</th><th>Owner</th><th>UPI ID</th><th>Status</th><th>Actions</th></tr></thead><tbody>${renderInstituteRows(institutes)}</tbody></table>
      </div>
    </div>
  `;

  const container = document.getElementById("roleContent");
  container.innerHTML = activeTab === "institutes" ? (createForm + table) : (table + createForm);
  applyLazyImages(container);
  bindAdminEvents(container);
}

function bindAdminEvents(container) {
  const form = document.getElementById("createInstituteForm");
  if (form) form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    const data = Object.fromEntries(new FormData(form).entries());
    try {
      await apiFetch("/admin/institutes", { method: "POST", body: JSON.stringify(data) });
      form.reset();
      showBanner("bannerBox", "Institute created. Share the owner username and temporary password securely; the owner must change it on first sign-in.", "ok");
      await refreshCurrentView();
    } catch (err) {
      showBanner("bannerBox", err.message, "err");
    } finally {
      btn.disabled = false;
    }
  });

  container.querySelectorAll(".js-edit-vpa").forEach(btn => {
    btn.addEventListener("click", async () => {
      const inst = (overviewCache.institutes || []).find(i => i.id === btn.dataset.id);
      if (!inst) return;
      const next = window.prompt(`UPI ID for ${btn.dataset.name} (leave blank to remove):`, inst.upi_vpa || "");
      if (next === null) return;
      // Optimistic UI: reflect the change immediately; revert on failure.
      const previousVpa = inst.upi_vpa || null;
      inst.upi_vpa = next.trim();
      btn.disabled = true;
      try {
        await apiFetch(`/institutes/${encodeURIComponent(inst.id)}/settings`, {
          method: "PATCH",
          body: JSON.stringify({ upiVpa: next.trim(), instituteId: inst.id })
        });
        showBanner("bannerBox", "UPI ID updated.", "ok");
        await refreshCurrentView();
      } catch (err) {
        inst.upi_vpa = previousVpa;
        showBanner("bannerBox", err.message, "err");
      } finally {
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll(".js-reset-owner").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!window.confirm(`Reset the password for ${btn.dataset.name}? Their existing sessions will be signed out.`)) return;
      btn.disabled = true;
      try {
        const res = await apiFetch(`/users/${encodeURIComponent(btn.dataset.userId)}/reset-password`, {
          method: "POST",
          body: JSON.stringify({ instituteId: btn.dataset.instId })
        });
        window.alert(`Temporary password for ${btn.dataset.name}:\n\n${res.temporaryPassword}\n\nShare it securely. The owner must change it on next sign-in.`);
        showBanner("bannerBox", "Owner password reset. Share the temporary password securely.", "ok");
        await refreshCurrentView();
      } catch (err) {
        showBanner("bannerBox", err.message, "err");
      } finally {
        btn.disabled = false;
      }
    });
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["SUPER_ADMIN"]);
  if (!currentSession) return;
  currentSession = await ensurePasswordCurrent(currentSession);
  if (!currentSession) return;
  const onSelect = (tab) => {
    activeTab = tab;
    renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
    renderTab();
  };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000);
});
