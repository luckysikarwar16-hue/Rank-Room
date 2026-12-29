let currentSession = null;
let activeTab = "overview";
let wsData = { members: [], batches: [], fees: [], announcements: [], rankRoom: [] };
let pendingUpiFee = null;

const TABS = [
  { id: "overview", label: "Overview", icon: "fa-gauge" },
  { id: "members", label: "Members & Batches", icon: "fa-users" },
  { id: "marks", label: "Publish Marks", icon: "fa-trophy" },
  { id: "fees", label: "Fees & UPI", icon: "fa-wallet" },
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

function getActiveTeachers() {
  return (wsData.members || []).filter(m => m.role === "TEACHER" && m.status === "ACTIVE");
}

function getActiveStudents() {
  return (wsData.members || []).filter(m => m.role === "STUDENT" && m.status === "ACTIVE");
}

function getActiveParents() {
  return (wsData.members || []).filter(m => m.role === "PARENT" && m.status === "ACTIVE");
}

function renderDatalists() {
  const testTitles = [...new Set((wsData.rankRoom || []).map(r => r.test_title).filter(Boolean))];
  return `<datalist id="existingTestsList">${testTitles.map(t => `<option value="${escapeHtml(t)}"></option>`).join("")}</datalist>`;
}

function renderTeacherOptions(selectedMembershipId) {
  const teachers = getActiveTeachers();
  return `<option value="">Unassigned</option>` + teachers.map(t => `
    <option value="${escapeHtml(t.membership_id)}" ${t.membership_id === selectedMembershipId ? "selected" : ""}>
      ${escapeHtml(t.full_name || t.username)} (${escapeHtml(t.username)})
    </option>
  `).join("");
}

function renderMemberOptions(list, emptyLabel) {
  if (!list.length) return `<option value="">${escapeHtml(emptyLabel)}</option>`;
  return `<option value="">Select member...</option>` + list.map(m => `
    <option value="${escapeHtml(m.username)}">${escapeHtml(m.full_name || m.username)} (${escapeHtml(m.username)})</option>
  `).join("");
}

function renderBatchOptions(batches) {
  if (!batches.length) return `<option value="">No batches available</option>`;
  return `<option value="">Select batch...</option>` + batches.map(b => `
    <option value="${escapeHtml(b.id)}">${escapeHtml(b.name)} — ${escapeHtml(b.subject)}</option>
  `).join("");
}

function renderAddMemberForm(batches) {
  const hasBatches = batches.length > 0;
  return `
    <form class="form-card" id="addMemberForm" autocomplete="off" onsubmit="addMemberSubmit(event)">
      <h3>Add Member</h3>
      <div class="form-grid">
        <div class="form-group">
          <label>Full Name</label>
          <input name="fullName" required maxlength="120" autocomplete="off" placeholder="Enter full name" />
        </div>
        <div class="form-group">
          <label>Username</label>
          <input name="username" required minlength="3" maxlength="64" pattern="[a-zA-Z0-9._-]{3,64}" autocomplete="off" placeholder="Create new username" />
        </div>
        <div class="form-group">
          <label>Password</label>
          <input name="password" type="password" required minlength="6" maxlength="128" autocomplete="new-password" placeholder="Min 6 characters" />
        </div>
        <div class="form-group">
          <label>Role</label>
          <select name="role" class="js-member-role">
            <option value="STUDENT">Student</option>
            <option value="TEACHER">Teacher</option>
            <option value="PARENT">Parent</option>
          </select>
        </div>
        <div class="form-group js-batch-field">
          <label>Assign Batch (Required for Student)</label>
          <select name="batchId" ${hasBatches ? "required" : "disabled"}>
            ${renderBatchOptions(batches)}
          </select>
        </div>
      </div>
      <div class="js-batch-warning alert-error ${hasBatches ? "hidden" : ""}" style="margin-top:10px;">
        Please create at least one batch before adding a student.
      </div>
      <button type="submit" class="primary-btn js-add-member-btn" style="margin-top:12px;" ${hasBatches ? "" : "disabled"}>Add Member</button>
    </form>
  `;
}

function bindAddMemberRoleToggle(container, hasBatches) {
  const form = container.querySelector("#addMemberForm");
  if (!form) return;
  const roleSel = form.querySelector(".js-member-role");
  const batchWrap = form.querySelector(".js-batch-field");
  const batchSel = batchWrap ? batchWrap.querySelector("select") : null;
  const warn = form.querySelector(".js-batch-warning");
  const submitBtn = form.querySelector(".js-add-member-btn");

  const sync = () => {
    const isStudent = roleSel.value === "STUDENT";
    if (batchWrap) batchWrap.classList.toggle("hidden", !isStudent);
    if (batchSel) {
      batchSel.required = isStudent && hasBatches;
      batchSel.disabled = !isStudent || !hasBatches;
    }
    if (warn) warn.classList.toggle("hidden", !isStudent || hasBatches);
    if (submitBtn) submitBtn.disabled = isStudent && !hasBatches;
  };
  roleSel.addEventListener("change", sync);
  sync();
}

function renderMembersTable(members) {
  const roleLabels = { OWNER: "Owner", TEACHER: "Teacher", PARENT: "Parent", STUDENT: "Student" };
  const rows = members.map(m => `
    <tr>
      <td><strong>${escapeHtml(m.full_name || m.username)}</strong></td>
      <td>${escapeHtml(m.username)}</td>
      <td><span class="badge">${escapeHtml(roleLabels[m.role] || m.role)}</span></td>
      <td>${escapeHtml(m.role === "STUDENT" ? (m.batch_names || "Unassigned") : "-")}</td>
      <td><span class="badge ${m.status === "ACTIVE" ? "paid" : "pending"}">${escapeHtml(m.status || "ACTIVE")}</span></td>
    </tr>
  `).join("") || `<tr><td colspan="5">No members yet.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>Members</h3></div>
      <div class="table-scroll">
        <table><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Assigned Batch</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
    </div>
  `;
}

function renderBatchesTable(batches) {
  const rows = batches.map(b => `
    <tr>
      <td><strong>${escapeHtml(b.name)}</strong></td>
      <td>${escapeHtml(b.subject)}</td>
      <td>${escapeHtml(b.schedule_text || "-")}</td>
      <td>${escapeHtml(b.student_count ?? 0)}</td>
      <td>${b.teacher_name ? `${escapeHtml(b.teacher_name)}` : `<span class="badge pending">Unassigned</span>`}</td>
      <td>
        <div style="display:flex;gap:6px;align-items:center;min-width:210px;">
          <select class="filter-select js-batch-teacher" data-batch-id="${escapeHtml(b.id)}" style="padding:6px 8px;font-size:12px;">
            ${renderTeacherOptions(b.teacher_membership_id)}
          </select>
          <button type="button" class="small-btn js-assign-teacher" data-batch-id="${escapeHtml(b.id)}">Save</button>
        </div>
      </td>
    </tr>
  `).join("") || `<tr><td colspan="6">No batches yet.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>Batches &amp; Assigned Teachers</h3></div>
      <div class="table-scroll">
        <table><thead><tr><th>Batch Name</th><th>Subject</th><th>Schedule</th><th>Students</th><th>Assigned Teacher</th><th>Assign / Change</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
    </div>
  `;
}

function renderRankRoomTable(ranks) {
  const rows = ranks.map((r, idx) => `
    <tr>
      <td>#${escapeHtml(r.rank_position ?? idx + 1)}${r.is_topper ? ' <span class="badge paid">Topper</span>' : ""}</td>
      <td><strong>${escapeHtml(r.full_name || r.username)}</strong></td>
      <td>${escapeHtml(r.test_title || "-")}</td>
      <td>${escapeHtml(formatDate(r.test_date))}</td>
      <td>${escapeHtml(r.marks_obtained)} / ${escapeHtml(r.max_marks ?? "-")}</td>
      <td>${escapeHtml(r.percentile ?? "-")}%</td>
    </tr>
  `).join("") || `<tr><td colspan="6">No test results published yet.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>Rank Room Leaderboard</h3></div>
      <div class="table-scroll">
        <table><thead><tr><th>Rank</th><th>Student</th><th>Test</th><th>Date</th><th>Marks</th><th>Percentile</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
    </div>
  `;
}

function renderInlineUpiPanel() {
  if (!pendingUpiFee) return "";
  return `
    <form class="form-card" id="inlineUpiForm" autocomplete="off" onsubmit="confirmOwnerUpiSubmit(event)">
      <h3>Record Fee Payment (UPI / Receipt)</h3>
      <p style="font-size:12px;color:var(--text);margin-top:6px;">
        Student: <strong>${escapeHtml(pendingUpiFee.student)}</strong> &middot;
        Fee: <strong>${escapeHtml(pendingUpiFee.title)}</strong> &middot;
        Amount: <strong>₹${escapeHtml(pendingUpiFee.amount)}</strong>
      </p>
      <div class="form-grid">
        <div class="form-group">
          <label for="ownerUpiRefInput">UPI Reference / Receipt ID</label>
          <input id="ownerUpiRefInput" name="upiRef" required minlength="4" maxlength="64" pattern="[a-zA-Z0-9/_-]{4,64}" autocomplete="off" placeholder="e.g. UTR123456789" />
        </div>
      </div>
      <div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap;">
        <button type="submit" class="primary-btn">Confirm Paid</button>
        <button type="button" class="secondary-btn" onclick="cancelOwnerUpi()">Cancel</button>
      </div>
    </form>
  `;
}

function renderFeesTable(fees) {
  const rows = fees.map(f => `
    <tr>
      <td><strong>${escapeHtml(f.full_name || f.username)}</strong></td>
      <td>${escapeHtml(f.title)}</td>
      <td>₹${escapeHtml(f.amount_due)}</td>
      <td><span class="badge ${f.status === "PAID" ? "paid" : "pending"}">${escapeHtml(f.status)}</span></td>
      <td>${escapeHtml(f.upi_ref || "-")}</td>
      <td>${f.status === "PAID" ? "-" : `<button type="button" class="small-btn js-pay-fee" data-fee-id="${escapeHtml(f.id)}" data-student="${escapeHtml(f.full_name || f.username)}" data-title="${escapeHtml(f.title)}" data-amount="${escapeHtml(f.amount_due)}">Mark Paid</button>`}</td>
    </tr>
  `).join("") || `<tr><td colspan="6">No fee records.</td></tr>`;
  return `
    ${renderInlineUpiPanel()}
    <div class="table-panel">
      <div class="table-heading"><h3>Fee Demands</h3></div>
      <div class="table-scroll">
        <table><thead><tr><th>Student</th><th>Title</th><th>Amount</th><th>Status</th><th>UPI Ref</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
    </div>
  `;
}

function renderNoticesTable(notices) {
  const rows = notices.map(a => `
    <tr>
      <td><strong>${escapeHtml(a.title)}</strong></td>
      <td><span class="badge">${escapeHtml(a.target_role || "ALL")}</span></td>
      <td>${escapeHtml(a.message)}</td>
    </tr>
  `).join("") || `<tr><td colspan="3">No notices posted yet.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>Announcements</h3></div>
      <div class="table-scroll">
        <table><thead><tr><th>Title</th><th>Audience</th><th>Message</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
    </div>
  `;
}

function renderTab() {
  const headings = { overview: "Institute Overview", members: "Members & Batches", marks: "Publish Marks", fees: "Fees & UPI", notices: "Notices" };
  document.getElementById("pageHeading").textContent = headings[activeTab] || "Overview";
  const members = wsData.members || [];
  const batches = wsData.batches || [];
  const fees = wsData.fees || [];
  const notices = wsData.announcements || [];
  const ranks = wsData.rankRoom || [];
  const students = getActiveStudents();
  const parents = getActiveParents();

  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>Members</span><strong>${members.length}</strong></div>
    <div class="stat-card"><span>Batches</span><strong>${batches.length}</strong></div>
    <div class="stat-card"><span>Pending Fees</span><strong>${fees.filter(f => f.status !== "PAID").length}</strong></div>
    <div class="stat-card"><span>Notices</span><strong>${notices.length}</strong></div>
  `;

  let html = renderDatalists();
  if (activeTab === "overview") {
    html += renderAddMemberForm(batches);
    html += renderMembersTable(members);
    html += renderBatchesTable(batches);
    html += renderFeesTable(fees);
  } else if (activeTab === "members") {
    html += `
      <form class="form-card" autocomplete="off" onsubmit="createBatchSubmit(event)">
        <h3>Create Batch &amp; Assign Teacher</h3>
        <div class="form-grid">
          <div class="form-group"><label>Batch Name</label><input name="name" required maxlength="120" placeholder="JEE Target Morning" /></div>
          <div class="form-group"><label>Subject</label><input name="subject" required maxlength="80" placeholder="Physics" /></div>
          <div class="form-group"><label>Schedule</label><input name="scheduleText" maxlength="120" placeholder="Mon-Sat 10:00 AM" /></div>
          <div class="form-group"><label>Assign Teacher</label><select name="teacherMembershipId">${renderTeacherOptions("")}</select></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;">Create Batch</button>
      </form>
      ${renderAddMemberForm(batches)}
      <form class="form-card" autocomplete="off" onsubmit="linkParentChildSubmit(event)">
        <h3>Link Parent to Student</h3>
        <div class="form-grid">
          <div class="form-group"><label>Parent</label><select name="parentUsername" required>${renderMemberOptions(parents, "No parents yet")}</select></div>
          <div class="form-group"><label>Student</label><select name="studentUsername" required>${renderMemberOptions(students, "No students yet")}</select></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;" ${(parents.length && students.length) ? "" : "disabled"}>Link Child</button>
      </form>
    `;
    html += renderMembersTable(members);
    html += renderBatchesTable(batches);
  } else if (activeTab === "marks") {
    html += `
      <form class="form-card" autocomplete="off" onsubmit="publishMarksSubmit(event)">
        <h3>Publish Test Marks</h3>
        <div class="form-grid">
          <div class="form-group"><label>Test Title</label><input name="title" list="existingTestsList" required maxlength="160" placeholder="Weekly Mock Test #1" /></div>
          <div class="form-group"><label>Max Marks</label><input name="maxMarks" type="number" min="1" max="1000" step="0.5" value="100" required /></div>
          <div class="form-group"><label>Student</label><select name="studentId" required>${renderMemberOptions(students, "No students yet")}</select></div>
          <div class="form-group"><label>Marks Obtained</label><input name="marksObtained" type="number" min="0" max="1000" step="0.5" required /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;" ${students.length ? "" : "disabled"}>Publish Marks</button>
      </form>
    `;
    html += renderRankRoomTable(ranks);
  } else if (activeTab === "fees") {
    html += `
      <form class="form-card" autocomplete="off" onsubmit="createFeeSubmit(event)">
        <h3>Create Fee Demand</h3>
        <div class="form-grid">
          <div class="form-group"><label>Student</label><select name="studentId" required>${renderMemberOptions(students, "No students yet")}</select></div>
          <div class="form-group"><label>Title</label><input name="title" required maxlength="160" placeholder="January Tuition" /></div>
          <div class="form-group"><label>Amount (₹)</label><input name="amountDue" type="number" min="1" max="1000000" step="0.01" required /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;" ${students.length ? "" : "disabled"}>Create Demand</button>
      </form>
    `;
    html += renderFeesTable(fees);
  } else if (activeTab === "notices") {
    html += `
      <form class="form-card" autocomplete="off" onsubmit="postNoticeSubmit(event)">
        <h3>Post Announcement</h3>
        <div class="form-grid">
          <div class="form-group"><label>Title</label><input name="title" required maxlength="160" /></div>
          <div class="form-group"><label>Target Role</label><select name="targetRole"><option value="ALL">ALL</option><option value="STUDENT">STUDENT</option><option value="PARENT">PARENT</option><option value="TEACHER">TEACHER</option></select></div>
          <div class="form-group"><label>Message</label><input name="message" required maxlength="1000" /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;">Post Notice</button>
      </form>
    `;
    html += renderNoticesTable(notices);
  }

  const container = document.getElementById("roleContent");
  container.innerHTML = html;
  bindAddMemberRoleToggle(container, batches.length > 0);

  container.querySelectorAll(".js-pay-fee").forEach(btn => {
    btn.addEventListener("click", () => {
      pendingUpiFee = {
        feeId: btn.dataset.feeId,
        student: btn.dataset.student,
        title: btn.dataset.title,
        amount: btn.dataset.amount
      };
      renderTab();
      const inp = document.getElementById("ownerUpiRefInput");
      if (inp) inp.focus();
    });
  });
  container.querySelectorAll(".js-assign-teacher").forEach(btn => {
    btn.addEventListener("click", async () => {
      const batchId = btn.dataset.batchId;
      const sel = container.querySelector(`.js-batch-teacher[data-batch-id="${CSS.escape(batchId)}"]`);
      const teacherMembershipId = sel ? sel.value : "";
      btn.disabled = true;
      try {
        await apiFetch(`/batches/${encodeURIComponent(batchId)}/assign-teacher`, {
          method: "PATCH",
          body: JSON.stringify({
            teacherMembershipId,
            instituteId: currentSession.activeInstituteId
          })
        });
        showBanner("bannerBox", teacherMembershipId ? "Teacher assigned to batch." : "Teacher unassigned from batch.", "ok");
        await refreshCurrentView();
      } catch (err) {
        showBanner("bannerBox", err.message, "err");
      } finally {
        btn.disabled = false;
      }
    });
  });
}

function cancelOwnerUpi() {
  pendingUpiFee = null;
  renderTab();
}

function getSubmitBtn(e) {
  return e.submitter || e.target.querySelector('button[type="submit"], button:not([type])');
}

async function addMemberSubmit(e) {
  e.preventDefault();
  const btn = getSubmitBtn(e);
  if (btn) btn.disabled = true;
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    await apiFetch("/members", {
      method: "POST",
      body: JSON.stringify({ ...payload, instituteId: currentSession.activeInstituteId })
    });
    e.target.reset();
    showBanner("bannerBox", payload.role === "STUDENT" ? "Student added and assigned to batch." : "Member added.", "ok");
    await refreshCurrentView();
  } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { if (btn) btn.disabled = false; }
}

async function linkParentChildSubmit(e) {
  e.preventDefault();
  const btn = getSubmitBtn(e);
  if (btn) btn.disabled = true;
  try {
    const res = await apiFetch("/parents/link-child", { method: "POST", body: JSON.stringify({ ...Object.fromEntries(new FormData(e.target).entries()), instituteId: currentSession.activeInstituteId }) });
    e.target.reset();
    showBanner("bannerBox", res.alreadyLinked ? "Parent is already linked to this student." : "Parent linked to student.", "ok");
    await refreshCurrentView();
  } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { if (btn) btn.disabled = false; }
}

async function createBatchSubmit(e) {
  e.preventDefault();
  const btn = getSubmitBtn(e);
  if (btn) btn.disabled = true;
  try {
    await apiFetch("/batches", { method: "POST", body: JSON.stringify({ ...Object.fromEntries(new FormData(e.target).entries()), instituteId: currentSession.activeInstituteId }) });
    e.target.reset();
    showBanner("bannerBox", "Batch created.", "ok");
    await refreshCurrentView();
  } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { if (btn) btn.disabled = false; }
}

async function publishMarksSubmit(e) {
  e.preventDefault();
  const btn = getSubmitBtn(e);
  if (btn) btn.disabled = true;
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    await apiFetch("/tests/publish-marks", {
      method: "POST",
      body: JSON.stringify({
        ...payload,
        maxMarks: Number(payload.maxMarks),
        marksObtained: Number(payload.marksObtained),
        instituteId: currentSession.activeInstituteId
      })
    });
    e.target.reset();
    showBanner("bannerBox", "Marks published.", "ok");
    await refreshCurrentView();
  } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { if (btn) btn.disabled = false; }
}

async function createFeeSubmit(e) {
  e.preventDefault();
  const btn = getSubmitBtn(e);
  if (btn) btn.disabled = true;
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    await apiFetch("/fees", {
      method: "POST",
      body: JSON.stringify({
        ...payload,
        amountDue: Number(payload.amountDue),
        instituteId: currentSession.activeInstituteId
      })
    });
    e.target.reset();
    showBanner("bannerBox", "Fee demand created.", "ok");
    await refreshCurrentView();
  } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { if (btn) btn.disabled = false; }
}

async function confirmOwnerUpiSubmit(e) {
  e.preventDefault();
  if (!pendingUpiFee) return;
  const btn = getSubmitBtn(e);
  const upiRef = (new FormData(e.target).get("upiRef") || "").toString().trim();
  if (upiRef.length < 4) {
    showBanner("bannerBox", "UPI Reference must be at least 4 characters.", "err");
    return;
  }
  if (btn) btn.disabled = true;
  try {
    await apiFetch("/fees/pay-upi", { method: "POST", body: JSON.stringify({ feeId: pendingUpiFee.feeId, upiRef }) });
    pendingUpiFee = null;
    showBanner("bannerBox", "Fee marked as PAID.", "ok");
    await refreshCurrentView();
  } catch (err) {
    showBanner("bannerBox", err.message, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function postNoticeSubmit(e) {
  e.preventDefault();
  const btn = getSubmitBtn(e);
  if (btn) btn.disabled = true;
  try {
    await apiFetch("/announcements", { method: "POST", body: JSON.stringify({ ...Object.fromEntries(new FormData(e.target).entries()), instituteId: currentSession.activeInstituteId }) });
    e.target.reset();
    showBanner("bannerBox", "Notice posted.", "ok");
    await refreshCurrentView();
  } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { if (btn) btn.disabled = false; }
}

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["OWNER", "SUPER_ADMIN"]);
  if (!currentSession) return;
  const onSelect = (tab) => { pendingUpiFee = null; activeTab = tab; renderWorkspaceShell(currentSession, activeTab, TABS, onSelect); renderTab(); };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000, () => Boolean(pendingUpiFee));
});
