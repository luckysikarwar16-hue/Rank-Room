let currentSession = null;
let activeTab = "overview";
let wsData = { institute: null, members: [], batches: [], fees: [], announcements: [], parentLinks: [], batchRoster: [], tests: [], enquiries: [], rankRoom: [] };
let pendingPanel = null; // { type: "record" | "edit" | "roster", feeId?, batchId? }
let rankFilterTestId = "";
let rankPage = 1;
let rankMeta = { page: 1, pageSize: 25, total: 0, totalPages: 1, hasMore: false };
let wsDataLoaded = false;

const TABS = [
  { id: "overview", label: "Overview", icon: "fa-gauge" },
  { id: "members", label: "Members & Batches", icon: "fa-users" },
  { id: "marks", label: "Tests & Marks", icon: "fa-trophy" },
  { id: "fees", label: "Fees & UPI", icon: "fa-wallet" },
  { id: "notices", label: "Notices", icon: "fa-bullhorn" },
  { id: "enquiries", label: "Enquiries", icon: "fa-envelope-open-text" },
  { id: "settings", label: "Settings", icon: "fa-gear" }
];

async function refreshCurrentView(silent = false) {
  const q = currentSession.activeInstituteId ? `instituteId=${encodeURIComponent(currentSession.activeInstituteId)}` : "";
  if (!wsDataLoaded) {
    const content = document.getElementById("roleContent");
    if (content) content.innerHTML = renderSkeleton(5);
  }
  try {
    const rankQuery = [q, `page=${rankPage}`, "pageSize=25", rankFilterTestId ? `testId=${encodeURIComponent(rankFilterTestId)}` : ""].filter(Boolean).join("&");
    const [data, ranks] = await Promise.all([
      apiFetch(`/workspace/data${q ? "?" + q : ""}`),
      apiFetch(`/rank-room?${rankQuery}`)
    ]);
    wsData = {
      institute: data.institute || null,
      members: data.members || [],
      batches: data.batches || [],
      fees: data.fees || [],
      announcements: data.announcements || [],
      parentLinks: data.parentLinks || [],
      batchRoster: data.batchRoster || [],
      tests: data.tests || [],
      enquiries: data.enquiries || [],
      rankRoom: ranks.entries || []
    };
    rankMeta = {
      page: Number(ranks.page) || rankPage,
      pageSize: Number(ranks.pageSize) || 25,
      total: Number(ranks.total) || 0,
      totalPages: Number(ranks.totalPages) || 1,
      hasMore: Boolean(ranks.hasMore)
    };
    wsDataLoaded = true;
    if (pendingPanel && pendingPanel.feeId && !wsData.fees.some(f => f.id === pendingPanel.feeId)) pendingPanel = null;
    if (!silent) clearErrorBanner("bannerBox");
  } catch (err) {
    if (!silent) showBanner("bannerBox", err.message, "err");
  }
  renderTab();
}

/* ---------------------------------------------------------------- lookups & small renderers */
function getActiveTeachers() { return (wsData.members || []).filter(m => m.role === "TEACHER" && m.status === "ACTIVE"); }
function getActiveStudents() { return (wsData.members || []).filter(m => m.role === "STUDENT" && m.status === "ACTIVE" && (m.user_status || "ACTIVE") === "ACTIVE"); }
function getActiveParents() { return (wsData.members || []).filter(m => m.role === "PARENT" && m.status === "ACTIVE"); }
function todayIso() { return new Date().toISOString().slice(0, 10); }

function feeIsOverdue(f) {
  if (!f.due_date || toAmount(f.outstanding) <= 0) return false;
  if (!["PENDING", "REJECTED", "PARTIAL"].includes(f.status)) return false;
  return formatDate(f.due_date) < todayIso();
}

function feeSummary(fees) {
  let collected = 0, outstanding = 0, overdue = 0, awaiting = 0;
  for (const f of fees) {
    if (f.status !== "VOID") collected += toAmount(f.amount_paid);
    if (["PENDING", "REJECTED", "PARTIAL", "PENDING_VERIFICATION"].includes(f.status)) outstanding += toAmount(f.outstanding);
    if (feeIsOverdue(f)) overdue += 1;
    if (f.status === "PENDING_VERIFICATION") awaiting += 1;
  }
  return { collected, outstanding, overdue, awaiting };
}

function renderSummaryStrip(fees) {
  const s = feeSummary(fees);
  return `
    <div class="summary-strip">
      <div class="summary-item"><span>Collected</span><strong>${escapeHtml(money(s.collected))}</strong></div>
      <div class="summary-item"><span>Outstanding</span><strong>${escapeHtml(money(s.outstanding))}</strong></div>
      <div class="summary-item"><span>Overdue demands</span><strong>${s.overdue}</strong></div>
      <div class="summary-item"><span>Awaiting verification</span><strong>${s.awaiting}</strong></div>
    </div>`;
}

function renderTeacherOptions(selectedMembershipId) {
  const teachers = getActiveTeachers();
  return `<option value="">Unassigned</option>` + teachers.map(t => `
    <option value="${escapeHtml(t.membership_id)}" ${t.membership_id === selectedMembershipId ? "selected" : ""}>
      ${escapeHtml(t.full_name || t.username)} (${escapeHtml(t.username)})
    </option>`).join("");
}

function renderMemberOptions(list, emptyLabel) {
  if (!list.length) return `<option value="">${escapeHtml(emptyLabel)}</option>`;
  return `<option value="">Select member...</option>` + list.map(m => `
    <option value="${escapeHtml(m.username)}">${escapeHtml(m.full_name || m.username)} (${escapeHtml(m.username)})</option>`).join("");
}

function renderBatchOptions(batches) {
  if (!batches.length) return `<option value="">No batches available</option>`;
  return `<option value="">Select batch...</option>` + batches.map(b => `
    <option value="${escapeHtml(b.id)}">${escapeHtml(b.name)} - ${escapeHtml(b.subject)}</option>`).join("");
}

function renderPasswordHint() {
  return `<p class="helper-text">Password: at least 10 characters. It cannot be a common password or contain the username. The member must change it on first sign-in.</p>`;
}

/* ---------------------------------------------------------------- members tab pieces */
function renderAddMemberForm(batches) {
  const hasBatches = batches.length > 0;
  return `
    <form class="form-card" id="addMemberForm" autocomplete="off">
      <h3>Add Member</h3>
      ${renderPasswordHint()}
      <div class="form-grid">
        <div class="form-group"><label for="amFullName">Full Name</label><input id="amFullName" name="fullName" required maxlength="120" autocomplete="off" placeholder="Enter full name" /></div>
        <div class="form-group"><label for="amUsername">Username</label><input id="amUsername" name="username" required minlength="3" maxlength="64" pattern="[a-zA-Z0-9._-]{3,64}" autocomplete="off" placeholder="Create new username" /></div>
        <div class="form-group"><label for="amPassword">Temporary Password</label><input id="amPassword" name="password" type="password" required minlength="10" maxlength="128" autocomplete="new-password" placeholder="At least 10 characters" /></div>
        <div class="form-group"><label for="amRole">Role</label>
          <select id="amRole" name="role" class="js-member-role">
            <option value="STUDENT">Student</option>
            <option value="TEACHER">Teacher</option>
            <option value="PARENT">Parent</option>
          </select>
        </div>
        <div class="form-group js-batch-field">
          <label for="amBatch">Assign Batch (required for Student)</label>
          <select id="amBatch" name="batchId" ${hasBatches ? "" : "disabled"}>${renderBatchOptions(batches)}</select>
        </div>
      </div>
      <div class="js-batch-warning alert-error ${hasBatches ? "hidden" : ""}" style="margin-top:10px;">Please create at least one batch before adding a student.</div>
      <button type="submit" class="primary-btn js-add-member-btn" style="margin-top:12px;" ${hasBatches ? "" : "disabled"}>Add Member</button>
    </form>`;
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
    if (batchSel) { batchSel.required = isStudent && hasBatches; batchSel.disabled = !isStudent || !hasBatches; }
    if (warn) warn.classList.toggle("hidden", !isStudent || hasBatches);
    if (submitBtn) submitBtn.disabled = isStudent && !hasBatches;
  };
  roleSel.addEventListener("change", sync);
  sync();
}

function renderMembersTable(members) {
  const roleLabels = { OWNER: "Owner", TEACHER: "Teacher", PARENT: "Parent", STUDENT: "Student" };
  const rows = members.map(m => {
    const canManage = m.role !== "OWNER";
    const active = (m.status || "ACTIVE") === "ACTIVE";
    const actions = canManage ? `
      <div class="row-actions">
        <button type="button" class="small-btn" data-action="reset-password" data-user-id="${escapeHtml(m.user_id)}" data-name="${escapeHtml(m.full_name || m.username)}">Reset password</button>
        <button type="button" class="small-btn ${active ? "danger" : ""}" data-action="toggle-member" data-membership-id="${escapeHtml(m.membership_id)}" data-next-status="${active ? "REVOKED" : "ACTIVE"}" data-name="${escapeHtml(m.full_name || m.username)}">${active ? "Revoke" : "Reactivate"}</button>
      </div>` : "-";
    return `
    <tr>
      <td><strong>${escapeHtml(m.full_name || m.username)}</strong></td>
      <td>${escapeHtml(m.username)}</td>
      <td><span class="badge">${escapeHtml(roleLabels[m.role] || m.role)}</span></td>
      <td>${escapeHtml(m.role === "STUDENT" ? (m.batch_names || "Unassigned") : "-")}</td>
      <td><span class="badge ${active ? "paid" : "pending"}">${escapeHtml(m.status || "ACTIVE")}</span>${m.user_status === "BLOCKED" ? ' <span class="badge rejected">Login blocked</span>' : ""}</td>
      <td>${actions}</td>
    </tr>`;
  }).join("") || `<tr><td colspan="6">No members yet.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>Members</h3></div>
      <div class="table-scroll"><table><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Assigned Batch</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;
}

function renderRosterRow(batch) {
  const roster = (wsData.batchRoster || []).filter(r => r.batch_id === batch.id);
  const rows = roster.map(r => `
    <tr>
      <td>${escapeHtml(r.full_name || r.username)}</td>
      <td>${escapeHtml(r.username)}</td>
      <td><button type="button" class="small-btn danger" data-action="remove-roster" data-batch-id="${escapeHtml(batch.id)}" data-membership-id="${escapeHtml(r.student_membership_id)}" data-name="${escapeHtml(r.full_name || r.username)}">Remove</button></td>
    </tr>`).join("") || `<tr><td colspan="3">No students in this batch yet.</td></tr>`;
  const students = getActiveStudents();
  const options = students.length
    ? `<option value="">Select student...</option>` + students.map(s => `<option value="${escapeHtml(s.username)}">${escapeHtml(s.full_name || s.username)} (${escapeHtml(s.username)})</option>`).join("")
    : `<option value="">No active students</option>`;
  return `
    <tr class="roster-row">
      <td colspan="7">
        <div class="roster-panel">
          <h4>Roster for ${escapeHtml(batch.name)}</h4>
          <div class="table-scroll"><table><thead><tr><th>Student</th><th>Username</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>
          <form class="inline-form js-roster-add" data-batch-id="${escapeHtml(batch.id)}" autocomplete="off">
            <label class="sr-only" for="roster-add-${escapeHtml(batch.id)}">Add student to ${escapeHtml(batch.name)}</label>
            <select id="roster-add-${escapeHtml(batch.id)}" name="studentUsername" ${students.length ? "" : "disabled"}>${options}</select>
            <button type="submit" class="secondary-btn" ${students.length ? "" : "disabled"}>Add to Roster</button>
          </form>
        </div>
      </td>
    </tr>`;
}

function renderBatchesTable(batches) {
  const rows = batches.map(b => {
    const open = pendingPanel && pendingPanel.type === "roster" && pendingPanel.batchId === b.id;
    return `
    <tr>
      <td><strong>${escapeHtml(b.name)}</strong></td>
      <td>${escapeHtml(b.subject)}</td>
      <td>${escapeHtml(b.schedule_text || "-")}</td>
      <td>${escapeHtml(b.student_count ?? 0)}</td>
      <td>${b.teacher_name ? escapeHtml(b.teacher_name) : `<span class="badge pending">Unassigned</span>`}</td>
      <td>
        <div class="row-actions">
          <select class="filter-select js-batch-teacher" data-batch-id="${escapeHtml(b.id)}" data-no-dirty="1" aria-label="Teacher for ${escapeHtml(b.name)}">${renderTeacherOptions(b.teacher_membership_id)}</select>
          <button type="button" class="small-btn" data-action="assign-teacher" data-batch-id="${escapeHtml(b.id)}">Save</button>
          <button type="button" class="small-btn" data-action="toggle-roster" data-batch-id="${escapeHtml(b.id)}" aria-expanded="${open ? "true" : "false"}">${open ? "Hide roster" : "Roster"}</button>
        </div>
      </td>
    </tr>${open ? renderRosterRow(b) : ""}`;
  }).join("") || `<tr><td colspan="7">No batches yet.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>Batches &amp; Assigned Teachers</h3></div>
      <div class="table-scroll"><table><thead><tr><th>Batch Name</th><th>Subject</th><th>Schedule</th><th>Students</th><th>Assigned Teacher</th><th>Assign / Roster</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;
}

function renderParentLinksTable(links) {
  const rows = links.map(l => `
    <tr>
      <td><strong>${escapeHtml(l.parent_name || l.parent_username)}</strong><div class="cell-note">${escapeHtml(l.parent_username)}</div></td>
      <td>${escapeHtml(l.student_name || l.student_username)}<div class="cell-note">${escapeHtml(l.student_username)}</div></td>
      <td>${escapeHtml(l.student_batches || "No batch")}</td>
      <td>${escapeHtml(formatDate(l.created_at))}</td>
      <td><button type="button" class="small-btn danger" data-action="unlink-parent" data-parent-username="${escapeHtml(l.parent_username)}" data-student-username="${escapeHtml(l.student_username)}" data-student-name="${escapeHtml(l.student_name || l.student_username)}" data-parent-name="${escapeHtml(l.parent_name || l.parent_username)}">Unlink</button></td>
    </tr>`).join("") || `<tr><td colspan="5">No parent-child links yet.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>Parent–Child Links</h3></div>
      <div class="table-scroll"><table><thead><tr><th>Parent</th><th>Student</th><th>Batch(es)</th><th>Linked On</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;
}

function renderNoticesTable(notices) {
  const rows = notices.map(a => `
    <tr>
      <td><strong>${escapeHtml(a.title)}</strong></td>
      <td><span class="badge">${escapeHtml(a.target_role || "ALL")}</span></td>
      <td class="prose-cell">${escapeHtml(a.message)}</td>
      <td>${escapeHtml(formatDate(a.created_at))}</td>
      <td><button type="button" class="small-btn danger" data-action="delete-notice" data-id="${escapeHtml(a.id)}">Delete</button></td>
    </tr>`).join("") || `<tr><td colspan="5">No notices posted yet.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>Announcements</h3></div>
      <div class="table-scroll"><table><thead><tr><th>Title</th><th>Audience</th><th>Message</th><th>Date</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;
}

function renderEnquiriesTable(enquiries) {
  const rows = enquiries.map(e => `
    <tr>
      <td><strong>${escapeHtml(e.name)}</strong><div class="cell-note">${escapeHtml(e.phone)}</div></td>
      <td class="prose-cell">${escapeHtml(e.message || "-")}</td>
      <td>${e.consent ? "Yes" : "No"}</td>
      <td><span class="badge ${e.status === "HANDLED" ? "paid" : "pending"}">${escapeHtml(e.status || "NEW")}</span>${e.handled_at ? `<div class="cell-note">${escapeHtml(formatDate(e.handled_at))}</div>` : ""}</td>
      <td>${escapeHtml(formatDate(e.created_at))}</td>
      <td>${e.status === "HANDLED"
        ? `<button type="button" class="small-btn" data-action="set-enquiry" data-id="${escapeHtml(e.id)}" data-status="NEW">Reopen</button>`
        : `<button type="button" class="small-btn" data-action="set-enquiry" data-id="${escapeHtml(e.id)}" data-status="HANDLED">Mark handled</button>`}</td>
    </tr>`).join("") || `<tr><td colspan="6">No enquiries yet.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>Website Enquiries</h3></div>
      <div class="table-scroll"><table><thead><tr><th>Contact</th><th>Message</th><th>Consent</th><th>Status</th><th>Received</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;
}

function renderSettingsForm(institute) {
  const inst = institute || {};
  return `
    <form class="form-card" id="settingsForm" autocomplete="off">
      <h3>Institute Settings</h3>
      <p class="helper-text">Institute code: <strong>${escapeHtml(inst.institute_code || "-")}</strong>. The UPI ID is used to build payment links and QR codes for parents. Without it, online UPI payment is disabled.</p>
      <div class="form-grid">
        <div class="form-group"><label for="setName">Institute Name</label><input id="setName" name="name" required maxlength="120" value="${escapeHtml(inst.name || "")}" /></div>
        <div class="form-group"><label for="setVpa">UPI ID (VPA)</label><input id="setVpa" name="upiVpa" maxlength="120" value="${escapeHtml(inst.upi_vpa || "")}" placeholder="institute@upi" /></div>
        <div class="form-group"><label for="setTz">Timezone</label><input id="setTz" name="timezone" maxlength="64" value="${escapeHtml(inst.timezone || "Asia/Kolkata")}" placeholder="Asia/Kolkata" /></div>
        <div class="form-group"><label for="setColor">Brand Colour (hex, optional)</label><input id="setColor" name="brandColor" maxlength="7" value="${escapeHtml(inst.brand_color || "")}" placeholder="#6558df" /></div>
      </div>
      <button type="submit" class="primary-btn" style="margin-top:12px;">Save Settings</button>
    </form>`;
}

/* ---------------------------------------------------------------- fees tab */
function renderFeePanel(f) {
  if (!pendingPanel || pendingPanel.feeId !== f.id) return "";
  if (pendingPanel.type === "record") {
    return `
      <tr class="panel-row"><td colspan="6">
        <form class="inline-panel-form" id="recordPaymentForm" data-fee-id="${escapeHtml(f.id)}" autocomplete="off">
          <h4>Record Payment – ${escapeHtml(f.title)} (${escapeHtml(f.full_name || f.username || "Student")})</h4>
          <p class="helper-text">Outstanding: <strong>${escapeHtml(money(f.outstanding))}</strong>. Use this for cash or other offline payments you have already received.</p>
          <div class="form-grid">
            <div class="form-group"><label for="rpAmount">Amount received</label><input id="rpAmount" name="amount" type="number" min="0.01" max="1000000" step="0.01" value="${toAmount(f.outstanding).toFixed(2)}" required /></div>
            <div class="form-group"><label for="rpRef">Reference (optional)</label><input id="rpRef" name="reference" minlength="4" maxlength="64" placeholder="Receipt / UPI ref" /></div>
            <div class="form-group"><label for="rpNote">Note (optional)</label><input id="rpNote" name="note" maxlength="255" /></div>
          </div>
          <div class="inline-actions" style="margin-top:10px;">
            <button type="submit" class="primary-btn">Record Payment</button>
            <button type="button" class="secondary-btn" data-action="cancel-fee-panel">Cancel</button>
          </div>
        </form>
      </td></tr>`;
  }
  if (pendingPanel.type === "edit") {
    return `
      <tr class="panel-row"><td colspan="6">
        <form class="inline-panel-form" id="editFeeForm" data-fee-id="${escapeHtml(f.id)}" autocomplete="off">
          <h4>Edit Fee – ${escapeHtml(f.title)}</h4>
          <div class="form-grid">
            <div class="form-group"><label for="efTitle">Title</label><input id="efTitle" name="title" required maxlength="160" value="${escapeHtml(f.title)}" /></div>
            <div class="form-group"><label for="efPeriod">Period (optional)</label><input id="efPeriod" name="period" maxlength="40" value="${escapeHtml(f.period || "")}" placeholder="e.g. 2026-01" /></div>
            <div class="form-group"><label for="efDue">Due date (optional)</label><input id="efDue" name="dueDate" type="date" value="${escapeHtml(f.due_date ? formatDate(f.due_date) : "")}" /></div>
            <div class="form-group"><label for="efAmount">Amount due</label><input id="efAmount" name="amountDue" type="number" min="1" max="1000000" step="0.01" value="${toAmount(f.amount_due).toFixed(2)}" required /></div>
          </div>
          <div class="inline-actions" style="margin-top:10px;">
            <button type="submit" class="primary-btn">Save Changes</button>
            <button type="button" class="secondary-btn" data-action="cancel-fee-panel">Cancel</button>
          </div>
        </form>
      </td></tr>`;
  }
  return "";
}

function renderFeesTable(fees, options = {}) {
  const compact = Boolean(options.compact);
  const rows = fees.map(f => {
    const actions = [];
    if (f.status === "PENDING_VERIFICATION") {
      actions.push(`<button type="button" class="small-btn primary" data-action="verify-fee" data-fee-id="${escapeHtml(f.id)}" data-student="${escapeHtml(f.full_name || f.username || "")}" data-amount="${escapeHtml(f.claimed_amount ?? f.outstanding)}">Verify</button>`);
      actions.push(`<button type="button" class="small-btn danger" data-action="reject-fee" data-fee-id="${escapeHtml(f.id)}">Reject</button>`);
    }
    if (!compact && ["PENDING", "REJECTED", "PARTIAL"].includes(f.status)) {
      if (toAmount(f.outstanding) > 0) {
        actions.push(`<button type="button" class="small-btn" data-action="open-fee-panel" data-panel="record" data-fee-id="${escapeHtml(f.id)}">Record payment</button>`);
        actions.push(`<button type="button" class="small-btn" data-action="waive-fee" data-fee-id="${escapeHtml(f.id)}" data-amount="${escapeHtml(money(f.outstanding))}">Waive</button>`);
      }
      if (["PENDING", "REJECTED"].includes(f.status)) {
        actions.push(`<button type="button" class="small-btn" data-action="open-fee-panel" data-panel="edit" data-fee-id="${escapeHtml(f.id)}">Edit</button>`);
        actions.push(`<button type="button" class="small-btn danger" data-action="void-fee" data-fee-id="${escapeHtml(f.id)}">Void</button>`);
      }
    }
    if (f.upi_uri && f.payable) {
      actions.push(`<button type="button" class="small-btn" data-action="fee-qr" data-fee-id="${escapeHtml(f.id)}">UPI QR</button>`);
    }
    const statusBits = [];
    if (f.verification_note) statusBits.push(`<div class="cell-note">Note: ${escapeHtml(f.verification_note)}</div>`);
    if (f.status === "PENDING_VERIFICATION") {
      statusBits.push(`<div class="cell-note">Claimed: ${escapeHtml(money(f.claimed_amount ?? f.outstanding))}</div>`);
      if (f.submitted_by_name) statusBits.push(`<div class="cell-note">Submitted by ${escapeHtml(f.submitted_by_name)}</div>`);
      if (f.submitted_at) statusBits.push(`<div class="cell-note">${escapeHtml(formatDate(f.submitted_at))}</div>`);
      statusBits.push(`<details class="shot-details"><summary class="small-link">View payment screenshot</summary><div class="js-fee-shot" data-fee-id="${escapeHtml(f.id)}"></div></details>`);
    }
    if (f.status === "PAID" && f.paid_at) statusBits.push(`<div class="cell-note">Paid ${escapeHtml(formatDate(f.paid_at))}${f.paid_by_name ? ` · ${escapeHtml(f.paid_by_name)}` : ""}</div>`);
    if (f.status === "WAIVED" && f.waived_at) statusBits.push(`<div class="cell-note">Waived ${escapeHtml(formatDate(f.waived_at))}</div>`);
    if (feeIsOverdue(f)) statusBits.push(`<span class="badge rejected">Overdue</span>`);
    const refs = [
      f.payment_ref ? `<div class="cell-note">Ref: <code>${escapeHtml(f.payment_ref)}</code></div>` : "",
      f.upi_ref ? `<div class="cell-note">UTR: ${escapeHtml(f.upi_ref)}</div>` : ""
    ].join("");
    return `
    <tr>
      <td><strong>${escapeHtml(f.full_name || f.username || "Student")}</strong><div class="cell-note">${escapeHtml(f.username || "")}</div></td>
      <td>${escapeHtml(f.title)}${f.period ? `<div class="cell-note">${escapeHtml(f.period)}</div>` : ""}${f.due_date ? `<div class="cell-note">Due ${escapeHtml(formatDate(f.due_date))}</div>` : ""}</td>
      <td>Due ${escapeHtml(money(f.amount_due))}<div class="cell-note">Paid ${escapeHtml(money(f.amount_paid))}${toAmount(f.amount_waived) > 0 ? ` · Waived ${escapeHtml(money(f.amount_waived))}` : ""}</div><div class="cell-note"><strong>Outstanding ${escapeHtml(money(f.outstanding))}</strong></div></td>
      <td>${statusBadge(f.status)}${statusBits.join("")}</td>
      <td>${refs || "-"}</td>
      <td>${actions.length ? `<div class="row-actions">${actions.join("")}</div>` : "-"}</td>
    </tr>${compact ? "" : renderFeePanel(f)}`;
  }).join("") || `<tr><td colspan="6">No fee records.</td></tr>`;
  return `
    <div class="table-panel">
      <div class="table-heading"><h3>${compact ? "Recent Fee Demands" : "Fee Demands"}</h3></div>
      <div class="table-scroll">
        <table><thead><tr><th>Student</th><th>Fee</th><th>Amounts</th><th>Status</th><th>References</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table>
      </div>
    </div>`;
}

/* ---------------------------------------------------------------- marks tab */
function renderRankRoomTable(ranks) {
  const tests = wsData.tests || [];
  if (rankFilterTestId && !tests.some(t => String(t.id) === String(rankFilterTestId))) rankFilterTestId = "";
  const visibleRanks = rankFilterTestId
    ? ranks.filter(r => String(r.test_id) === String(rankFilterTestId))
    : ranks;
  const filterOpts = `<option value="">All tests</option>` + tests.map(t => `
    <option value="${escapeHtml(t.id)}" ${String(t.id) === String(rankFilterTestId) ? "selected" : ""}>${escapeHtml(t.title)} - ${escapeHtml(formatDate(t.test_date))} (${escapeHtml(t.batch_name || "Institute-wide")})</option>`).join("");
  const rows = visibleRanks.map((r, idx) => `
    <tr>
      <td>#${escapeHtml(r.rank_position ?? idx + 1)}${r.is_topper ? ' <span class="badge paid">Topper</span>' : ""}</td>
      <td><strong>${escapeHtml(r.full_name || r.username)}</strong></td>
      <td>${escapeHtml(r.test_title || "-")}</td>
      <td>${escapeHtml(formatDate(r.test_date))}</td>
      <td>${escapeHtml(r.marks_obtained)} / ${escapeHtml(r.max_marks ?? "-")}</td>
      <td>${escapeHtml(r.percentile ?? "-")}%</td>
      <td>${escapeHtml(r.remarks || "-")}</td>
      <td><button type="button" class="small-btn danger" data-action="delete-result" data-id="${escapeHtml(r.result_id || "")}">Delete</button></td>
    </tr>`).join("");
  return `
    <div class="table-panel">
      <div class="table-heading">
        <h3>Rank Room Leaderboard</h3>
        <div class="inline-actions">
          <label class="sr-only" for="rankFilterSelect">Filter leaderboard by test</label>
          <select id="rankFilterSelect" class="filter-select">${filterOpts}</select>
        </div>
      </div>
      ${rows ? `<div class="table-scroll"><table><thead><tr><th>Rank</th><th>Student</th><th>Test</th><th>Date</th><th>Marks</th><th>Percentile</th><th>Remarks</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>` : renderEmptyState({ title: "No results published yet", message: "Create a test and publish marks to populate the Rank Room leaderboard.", icon: "🏆" })}
      ${renderPagination(rankMeta)}
    </div>`;
}

function publishStudentOptions(testId, selected) {
  const test = (wsData.tests || []).find(t => t.id === testId);
  let list;
  if (test && test.batch_id) {
    const ids = new Set((wsData.batchRoster || []).filter(r => r.batch_id === test.batch_id).map(r => r.student_membership_id));
    list = getActiveStudents().filter(s => ids.has(s.membership_id));
  } else {
    list = getActiveStudents();
  }
  if (!list.length) return `<option value="">No eligible students</option>`;
  return `<option value="">Select student...</option>` + list.map(s => `
    <option value="${escapeHtml(s.username)}" ${selected && s.username === selected ? "selected" : ""}>${escapeHtml(s.full_name || s.username)} (${escapeHtml(s.username)})</option>`).join("");
}

function syncPublishStudents(selected) {
  const testSel = document.getElementById("publishTestSelect");
  const studentSel = document.getElementById("publishStudentSelect");
  if (!testSel || !studentSel) return;
  studentSel.innerHTML = publishStudentOptions(testSel.value, selected || "");
}

function renderTab() {
  const headings = { overview: "Institute Overview", members: "Members & Batches", marks: "Tests & Marks", fees: "Fees & UPI", notices: "Notices", enquiries: "Enquiries", settings: "Settings" };
  document.getElementById("pageHeading").textContent = headings[activeTab] || "Overview";
  const members = wsData.members || [];
  const batches = wsData.batches || [];
  const fees = wsData.fees || [];
  const notices = wsData.announcements || [];
  const ranks = wsData.rankRoom || [];
  const tests = wsData.tests || [];
  const students = getActiveStudents();
  const parents = getActiveParents();
  const summary = feeSummary(fees);

  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>Members</span><strong>${members.length}</strong></div>
    <div class="stat-card"><span>Batches</span><strong>${batches.length}</strong></div>
    <div class="stat-card"><span>Outstanding Fees</span><strong>${escapeHtml(money(summary.outstanding))}</strong></div>
    <div class="stat-card"><span>Pending Verification</span><strong>${summary.awaiting}</strong></div>
  `;

  let html = "";
  if (activeTab === "overview") {
    html += renderSummaryStrip(fees);
    html += renderFeesTable(fees.slice(0, 5), { compact: true });
    html += renderMembersTable(members);
    html += renderBatchesTable(batches);
  } else if (activeTab === "members") {
    html += `
      <form class="form-card" id="createBatchForm" autocomplete="off">
        <h3>Create Batch &amp; Assign Teacher</h3>
        <div class="form-grid">
          <div class="form-group"><label for="cbName">Batch Name</label><input id="cbName" name="name" required maxlength="120" placeholder="JEE Target Morning" /></div>
          <div class="form-group"><label for="cbSubject">Subject</label><input id="cbSubject" name="subject" required maxlength="80" placeholder="Physics" /></div>
          <div class="form-group"><label for="cbSchedule">Schedule</label><input id="cbSchedule" name="scheduleText" maxlength="120" placeholder="Mon-Sat 10:00 AM" /></div>
          <div class="form-group"><label for="cbTeacher">Assign Teacher</label><select id="cbTeacher" name="teacherMembershipId">${renderTeacherOptions("")}</select></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;">Create Batch</button>
      </form>`;
    html += renderAddMemberForm(batches);
    html += `
      <form class="form-card" id="linkParentChildForm" autocomplete="off">
        <h3>Link Parent to Student</h3>
        <div class="form-grid">
          <div class="form-group"><label for="lpParent">Parent</label><select id="lpParent" name="parentUsername" required>${renderMemberOptions(parents, "No parents yet")}</select></div>
          <div class="form-group"><label for="lpStudent">Student</label><select id="lpStudent" name="studentUsername" required>${renderMemberOptions(students, "No students yet")}</select></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;" ${(parents.length && students.length) ? "" : "disabled"}>Link Child</button>
      </form>`;
    html += renderParentLinksTable(wsData.parentLinks || []);
    html += renderMembersTable(members);
    html += renderBatchesTable(batches);
  } else if (activeTab === "marks") {
    const batchOpts = batches.map(b => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)} - ${escapeHtml(b.subject)}</option>`).join("")
      + `<option value="__INSTITUTE__">Whole institute (all active students)</option>`;
    const testOpts = tests.length
      ? `<option value="">Select test...</option>` + tests.map(t => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.title)} - ${escapeHtml(formatDate(t.test_date))} (${escapeHtml(t.batch_name || "Institute-wide")})</option>`).join("")
      : `<option value="">Create a test first</option>`;
    const testRows = tests.map(t => `
      <tr>
        <td><strong>${escapeHtml(t.title)}</strong></td>
        <td>${escapeHtml(t.batch_name || "Institute-wide")}</td>
        <td>${escapeHtml(formatDate(t.test_date))}</td>
        <td>${escapeHtml(t.max_marks)}</td>
        <td>${escapeHtml(t.result_count ?? 0)}</td>
        <td><button type="button" class="small-btn danger" data-action="delete-test" data-id="${escapeHtml(t.id)}" data-title="${escapeHtml(t.title)}">Delete test</button></td>
      </tr>`).join("") || `<tr><td colspan="6">No tests created yet.</td></tr>`;
    html += `
      <form class="form-card" id="createTestForm" autocomplete="off">
        <h3>Create Test</h3>
        <p class="helper-text">Create the test once, then publish or update each student's marks against it. Titles must be unique per batch (or institute-wide) and date.</p>
        <div class="form-grid">
          <div class="form-group"><label for="ctTitle">Test Title</label><input id="ctTitle" name="title" required maxlength="160" placeholder="Weekly Mock Test #2" /></div>
          <div class="form-group"><label for="ctDate">Test Date</label><input id="ctDate" name="testDate" type="date" required value="${todayIso()}" /></div>
          <div class="form-group"><label for="ctMax">Max Marks</label><input id="ctMax" name="maxMarks" type="number" min="1" max="1000" step="0.01" value="100" required /></div>
          <div class="form-group"><label for="ctBatch">Batch / Scope</label><select id="ctBatch" name="batchId">${batchOpts}</select></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;">Create Test</button>
      </form>
      <form class="form-card" id="publishMarksForm" autocomplete="off">
        <h3>Publish / Update Marks</h3>
        <div class="form-grid">
          <div class="form-group"><label for="publishTestSelect">Test</label><select id="publishTestSelect" name="testId" required ${tests.length ? "" : "disabled"}>${testOpts}</select></div>
          <div class="form-group"><label for="publishStudentSelect">Student</label><select id="publishStudentSelect" name="studentId" required>${publishStudentOptions("", "")}</select></div>
          <div class="form-group"><label for="pmMarks">Marks Obtained</label><input id="pmMarks" name="marksObtained" type="number" min="0" max="1000" step="0.01" required /></div>
          <div class="form-group"><label for="pmRemarks">Remarks (optional)</label><input id="pmRemarks" name="remarks" maxlength="255" /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;" ${tests.length ? "" : "disabled"}>Publish Marks</button>
      </form>
      <div class="table-panel">
        <div class="table-heading"><h3>Tests</h3></div>
        <div class="table-scroll"><table><thead><tr><th>Title</th><th>Batch</th><th>Date</th><th>Max Marks</th><th>Results</th><th>Action</th></tr></thead><tbody>${testRows}</tbody></table></div>
      </div>`;
    html += renderRankRoomTable(ranks);
  } else if (activeTab === "fees") {
    html += renderSummaryStrip(fees);
    html += `
      <form class="form-card" id="createFeeForm" autocomplete="off">
        <h3>Create Fee Demand</h3>
        <div class="form-grid">
          <div class="form-group"><label for="cfStudent">Student</label><select id="cfStudent" name="studentId" required>${renderMemberOptions(students, "No students yet")}</select></div>
          <div class="form-group"><label for="cfTitle">Title</label><input id="cfTitle" name="title" required maxlength="160" placeholder="January Tuition" /></div>
          <div class="form-group"><label for="cfPeriod">Period (optional)</label><input id="cfPeriod" name="period" maxlength="40" placeholder="e.g. 2026-01" /></div>
          <div class="form-group"><label for="cfDue">Due date (optional)</label><input id="cfDue" name="dueDate" type="date" /></div>
          <div class="form-group"><label for="cfAmount">Amount (₹)</label><input id="cfAmount" name="amountDue" type="number" min="1" max="1000000" step="0.01" required /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;" ${students.length ? "" : "disabled"}>Create Demand</button>
      </form>`;
    html += renderFeesTable(fees);
  } else if (activeTab === "notices") {
    html += `
      <form class="form-card" id="postNoticeForm" autocomplete="off">
        <h3>Post Announcement</h3>
        <div class="form-grid">
          <div class="form-group"><label for="pnTitle">Title</label><input id="pnTitle" name="title" required maxlength="160" /></div>
          <div class="form-group"><label for="pnAudience">Target Role</label><select id="pnAudience" name="targetRole"><option value="ALL">Everyone</option><option value="STUDENT">Students</option><option value="PARENT">Parents</option><option value="TEACHER">Teachers</option></select></div>
          <div class="form-group form-group-wide"><label for="pnMessage">Message</label><textarea id="pnMessage" name="message" required maxlength="1000" rows="3"></textarea></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;">Post Notice</button>
      </form>`;
    html += renderNoticesTable(notices);
  } else if (activeTab === "enquiries") {
    html += renderEnquiriesTable(wsData.enquiries || []);
  } else if (activeTab === "settings") {
    html += renderSettingsForm(wsData.institute);
  }

  const container = document.getElementById("roleContent");
  container.innerHTML = html;
  applyLazyImages(container);
  bindAddMemberRoleToggle(container, batches.length > 0);
  if (activeTab === "marks") syncPublishStudents("");
}

/* ---------------------------------------------------------------- events */
function instituteQuery() {
  return `instituteId=${encodeURIComponent(currentSession.activeInstituteId || "")}`;
}

async function withButton(btn, fn) {
  if (btn) btn.disabled = true;
  try {
    await fn();
  } catch (err) {
    showBanner("bannerBox", err.message || "Request failed", "err");
  } finally {
    if (btn && document.body.contains(btn)) btn.disabled = false;
  }
}

function focusPendingPanel() {
  if (!pendingPanel) return;
  const id = pendingPanel.type === "record" ? "rpAmount" : (pendingPanel.type === "edit" ? "efTitle" : null);
  if (!id) return;
  const el = document.getElementById(id);
  if (el) { el.focus(); if (el.select) el.select(); }
}

function bindOwnerEvents() {
  const container = document.getElementById("roleContent");

  // Leaderboard pagination
  container.addEventListener("click", async (e) => {
    const pager = e.target.closest(".pagination button[data-page]");
    if (!pager || pager.disabled || !container.contains(pager)) return;
    const next = Number(pager.dataset.page);
    if (!Number.isFinite(next) || next === rankPage) return;
    rankPage = Math.max(1, next);
    await refreshCurrentView();
  });

  // Load payment proofs on demand instead of embedding every screenshot in workspace/data.
  container.addEventListener("click", async (e) => {
    const summary = e.target.closest("details.shot-details > summary");
    if (!summary || !container.contains(summary)) return;
    const holder = summary.parentElement.querySelector(".js-fee-shot");
    if (!holder || holder.dataset.loaded === "1") return;
    holder.dataset.loaded = "1";
    try {
      const res = await apiFetch(`/fees/${encodeURIComponent(holder.dataset.feeId || "")}/screenshot`);
      holder.innerHTML = res.paymentScreenshot
        ? `<img class="screenshot-thumb" src="${escapeHtml(res.paymentScreenshot)}" alt="Payment screenshot submitted by parent" loading="lazy" decoding="async" />`
        : `<span class="cell-note">No screenshot available.</span>`;
      applyLazyImages(holder);
    } catch (err) {
      holder.innerHTML = `<span class="cell-note">Could not load screenshot.</span>`;
      showBanner("bannerBox", err.message, "err");
    }
  });

  container.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn || !container.contains(btn)) return;
    const action = btn.dataset.action;

    if (action === "toggle-roster") {
      const batchId = btn.dataset.batchId;
      pendingPanel = (pendingPanel && pendingPanel.type === "roster" && pendingPanel.batchId === batchId)
        ? null
        : { type: "roster", batchId };
      renderTab();
      return;
    }
    if (action === "open-fee-panel") {
      pendingPanel = { type: btn.dataset.panel, feeId: btn.dataset.feeId };
      renderTab();
      focusPendingPanel();
      return;
    }
    if (action === "cancel-fee-panel") {
      pendingPanel = null;
      renderTab();
      return;
    }
    if (action === "fee-qr") {
      const f = (wsData.fees || []).find(x => x.id === btn.dataset.feeId);
      if (f && isSafeUpiUri(f.upi_uri)) {
        openUpiDialog({ uri: f.upi_uri, vpa: f.institute_upi_vpa, ref: f.payment_ref, amount: f.outstanding, note: `Fee ${f.title}` });
      }
      return;
    }

    await withButton(btn, async () => {
      if (action === "assign-teacher") {
        const batchId = btn.dataset.batchId;
        const sel = container.querySelector(`.js-batch-teacher[data-batch-id="${CSS.escape(batchId)}"]`);
        const teacherMembershipId = sel ? sel.value : "";
        await apiFetch(`/batches/${encodeURIComponent(batchId)}/assign-teacher`, {
          method: "PATCH",
          body: JSON.stringify({ teacherMembershipId, instituteId: currentSession.activeInstituteId })
        });
        showBanner("bannerBox", teacherMembershipId ? "Teacher assigned to batch." : "Teacher unassigned from batch.", "ok");
        await refreshCurrentView();
      } else if (action === "reset-password") {
        const name = btn.dataset.name;
        if (!window.confirm(`Reset the password for ${name}? Their existing sessions will be signed out.`)) return;
        const res = await apiFetch(`/users/${encodeURIComponent(btn.dataset.userId)}/reset-password`, {
          method: "POST",
          body: JSON.stringify({ instituteId: currentSession.activeInstituteId })
        });
        window.alert(`Temporary password for ${name}:\n\n${res.temporaryPassword}\n\nShare it securely. They must change it on next sign-in.`);
        showBanner("bannerBox", `Password reset for ${name}. Share the temporary password securely.`, "ok");
      } else if (action === "toggle-member") {
        const next = btn.dataset.nextStatus;
        const name = btn.dataset.name;
        const prompt = next === "REVOKED"
          ? `Revoke ${name}'s access to this institute? They will be signed out immediately.`
          : `Reactivate ${name}'s access to this institute?`;
        if (!window.confirm(prompt)) return;
        await apiFetch(`/members/${encodeURIComponent(btn.dataset.membershipId)}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status: next, instituteId: currentSession.activeInstituteId })
        });
        showBanner("bannerBox", next === "REVOKED" ? `${name} revoked.` : `${name} reactivated.`, "ok");
        await refreshCurrentView();
      } else if (action === "remove-roster") {
        if (!window.confirm(`Remove ${btn.dataset.name} from this batch roster?`)) return;
        await apiFetch(`/batches/${encodeURIComponent(btn.dataset.batchId)}/students/${encodeURIComponent(btn.dataset.membershipId)}?${instituteQuery()}`, { method: "DELETE" });
        showBanner("bannerBox", "Student removed from the batch roster.", "ok");
        await refreshCurrentView();
      } else if (action === "unlink-parent") {
        if (!window.confirm(`Unlink ${btn.dataset.studentName} from ${btn.dataset.parentName}?\n\nThe parent will immediately lose access to this child's marks and fees.`)) return;
        await apiFetch("/parents/unlink-child", {
          method: "POST",
          body: JSON.stringify({ parentUsername: btn.dataset.parentUsername, studentUsername: btn.dataset.studentUsername, instituteId: currentSession.activeInstituteId })
        });
        showBanner("bannerBox", "Parent-child link removed.", "ok");
        await refreshCurrentView();
      } else if (action === "verify-fee") {
        const amount = btn.dataset.amount;
        if (!window.confirm(`Confirm that ${money(amount)} was received from ${btn.dataset.student}?`)) return;
        const res = await apiFetch(`/fees/${encodeURIComponent(btn.dataset.feeId)}/verify-payment`, {
          method: "POST",
          body: JSON.stringify({ instituteId: currentSession.activeInstituteId })
        });
        showBanner("bannerBox", res.status === "PAID" ? "Payment verified. Fee marked PAID." : "Payment verified. Fee is now partially paid.", "ok");
        await refreshCurrentView();
      } else if (action === "reject-fee") {
        const note = window.prompt("Reason for rejecting this payment claim (optional, shown to the parent):", "");
        if (note === null) return;
        await apiFetch(`/fees/${encodeURIComponent(btn.dataset.feeId)}/reject-payment`, {
          method: "POST",
          body: JSON.stringify({ note, instituteId: currentSession.activeInstituteId })
        });
        showBanner("bannerBox", "Payment rejected. The parent can submit a new reference.", "ok");
        await refreshCurrentView();
      } else if (action === "waive-fee") {
        if (!window.confirm(`Waive ${btn.dataset.amount} on this fee? This cannot be undone.`)) return;
        await apiFetch(`/fees/${encodeURIComponent(btn.dataset.feeId)}/waive`, {
          method: "POST",
          body: JSON.stringify({ instituteId: currentSession.activeInstituteId })
        });
        pendingPanel = null;
        showBanner("bannerBox", "Fee waived.", "ok");
        await refreshCurrentView();
      } else if (action === "void-fee") {
        const note = window.prompt("Reason for voiding this unpaid fee (optional):", "");
        if (note === null) return;
        await apiFetch(`/fees/${encodeURIComponent(btn.dataset.feeId)}/void`, {
          method: "POST",
          body: JSON.stringify({ note, instituteId: currentSession.activeInstituteId })
        });
        pendingPanel = null;
        showBanner("bannerBox", "Fee voided.", "ok");
        await refreshCurrentView();
      } else if (action === "delete-test") {
        if (!window.confirm(`Delete test "${btn.dataset.title}" and all of its published results? This cannot be undone.`)) return;
        await apiFetch(`/tests/${encodeURIComponent(btn.dataset.id)}?${instituteQuery()}`, { method: "DELETE" });
        pendingPanel = null;
        showBanner("bannerBox", "Test and its results deleted.", "ok");
        await refreshCurrentView();
      } else if (action === "delete-result") {
        if (!btn.dataset.id) { showBanner("bannerBox", "Result id missing. Refresh and try again.", "err"); return; }
        if (!window.confirm("Delete this student's result and recalculate ranks for the test?")) return;
        await apiFetch(`/results/${encodeURIComponent(btn.dataset.id)}?${instituteQuery()}`, { method: "DELETE" });
        showBanner("bannerBox", "Result deleted and ranks recalculated.", "ok");
        await refreshCurrentView();
      } else if (action === "delete-notice") {
        if (!window.confirm("Delete this notice?")) return;
        await apiFetch(`/announcements/${encodeURIComponent(btn.dataset.id)}?${instituteQuery()}`, { method: "DELETE" });
        showBanner("bannerBox", "Notice deleted.", "ok");
        await refreshCurrentView();
      } else if (action === "set-enquiry") {
        const targetStatus = btn.dataset.status;
        const enquiry = (wsData.enquiries || []).find(x => String(x.id) === String(btn.dataset.id));
        const previousStatus = enquiry ? enquiry.status : null;
        // Optimistic UI: reflect the new status immediately; revert on server failure.
        await optimisticUpdate({
          apply: () => {
            if (enquiry) enquiry.status = targetStatus;
            btn.classList.add("optimistic-pending");
            const badge = btn.closest("tr")?.querySelector(".badge");
            if (badge) badge.textContent = targetStatus === "HANDLED" ? "Handled" : "New";
          },
          revert: () => {
            if (enquiry) enquiry.status = previousStatus;
            btn.classList.remove("optimistic-pending");
            renderTab();
          },
          request: () => apiFetch(`/enquiries/${encodeURIComponent(btn.dataset.id)}`, {
            method: "PATCH",
            body: JSON.stringify({ status: targetStatus, instituteId: currentSession.activeInstituteId })
          }),
          onSuccess: () => {
            btn.classList.remove("optimistic-pending");
            showBanner("bannerBox", targetStatus === "HANDLED" ? "Enquiry marked handled." : "Enquiry reopened.", "ok");
          }
        });
        await refreshCurrentView();
      }
    });
  });

  container.addEventListener("change", (e) => {
    if (!e.target) return;
    if (e.target.id === "publishTestSelect") syncPublishStudents("");
    if (e.target.id === "rankFilterSelect") {
      rankFilterTestId = e.target.value;
      rankPage = 1;
      refreshCurrentView();
    }
  });

  container.addEventListener("submit", async (e) => {
    const form = e.target;
    if (!form || !form.id && !form.classList.contains("js-roster-add")) return;
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    const payload = Object.fromEntries(new FormData(form).entries());
    const inst = currentSession.activeInstituteId;

    await withButton(btn, async () => {
      if (form.id === "addMemberForm") {
        await apiFetch("/members", { method: "POST", body: JSON.stringify({ ...payload, instituteId: inst }) });
        form.reset();
        showBanner("bannerBox", payload.role === "STUDENT" ? "Student added and assigned to batch. Share the temporary password securely." : "Member added. Share the temporary password securely.", "ok");
        await refreshCurrentView();
      } else if (form.id === "createBatchForm") {
        await apiFetch("/batches", { method: "POST", body: JSON.stringify({ ...payload, instituteId: inst }) });
        form.reset();
        showBanner("bannerBox", "Batch created.", "ok");
        await refreshCurrentView();
      } else if (form.id === "linkParentChildForm") {
        const res = await apiFetch("/parents/link-child", { method: "POST", body: JSON.stringify({ ...payload, instituteId: inst }) });
        form.reset();
        showBanner("bannerBox", res.alreadyLinked ? "Parent is already linked to this student." : "Parent linked to student.", "ok");
        await refreshCurrentView();
      } else if (form.classList.contains("js-roster-add")) {
        if (!payload.studentUsername) { showBanner("bannerBox", "Select a student first.", "err"); return; }
        await apiFetch(`/batches/${encodeURIComponent(form.dataset.batchId)}/students`, {
          method: "POST",
          body: JSON.stringify({ studentUsername: payload.studentUsername, instituteId: inst })
        });
        showBanner("bannerBox", "Student added to the batch roster.", "ok");
        await refreshCurrentView();
      } else if (form.id === "createTestForm") {
        const isInstitute = payload.batchId === "__INSTITUTE__" || !payload.batchId;
        await apiFetch("/tests", {
          method: "POST",
          body: JSON.stringify({
            title: payload.title,
            testDate: payload.testDate,
            maxMarks: Number(payload.maxMarks),
            batchId: isInstitute ? null : payload.batchId,
            scope: isInstitute ? "INSTITUTE" : "BATCH",
            instituteId: inst
          })
        });
        showBanner("bannerBox", "Test created. You can now publish marks for it.", "ok");
        await refreshCurrentView();
      } else if (form.id === "publishMarksForm") {
        const res = await apiFetch("/tests/publish-marks", {
          method: "POST",
          body: JSON.stringify({
            testId: payload.testId,
            studentId: payload.studentId,
            marksObtained: Number(payload.marksObtained),
            remarks: payload.remarks || "",
            instituteId: inst
          })
        });
        showBanner("bannerBox", res.updated ? "Existing result updated and ranks recalculated." : "Marks published and ranks calculated.", "ok");
        await refreshCurrentView();
      } else if (form.id === "createFeeForm") {
        await apiFetch("/fees", {
          method: "POST",
          body: JSON.stringify({
            studentId: payload.studentId,
            title: payload.title,
            period: payload.period || "",
            dueDate: payload.dueDate || null,
            amountDue: Number(payload.amountDue),
            instituteId: inst
          })
        });
        form.reset();
        showBanner("bannerBox", "Fee demand created.", "ok");
        await refreshCurrentView();
      } else if (form.id === "recordPaymentForm") {
        const res = await apiFetch(`/fees/${encodeURIComponent(form.dataset.feeId)}/record-payment`, {
          method: "POST",
          body: JSON.stringify({ amount: Number(payload.amount), reference: payload.reference || "", note: payload.note || "", instituteId: inst })
        });
        pendingPanel = null;
        showBanner("bannerBox", res.status === "PAID" ? "Payment recorded. Fee marked PAID." : "Partial payment recorded.", "ok");
        await refreshCurrentView();
      } else if (form.id === "editFeeForm") {
        await apiFetch(`/fees/${encodeURIComponent(form.dataset.feeId)}`, {
          method: "PATCH",
          body: JSON.stringify({
            title: payload.title,
            period: payload.period || "",
            dueDate: payload.dueDate || null,
            amountDue: Number(payload.amountDue),
            instituteId: inst
          })
        });
        pendingPanel = null;
        showBanner("bannerBox", "Fee updated.", "ok");
        await refreshCurrentView();
      } else if (form.id === "postNoticeForm") {
        await apiFetch("/announcements", { method: "POST", body: JSON.stringify({ ...payload, instituteId: inst }) });
        form.reset();
        showBanner("bannerBox", "Notice posted.", "ok");
        await refreshCurrentView();
      } else if (form.id === "settingsForm") {
        const instituteId = (wsData.institute && wsData.institute.id) || inst;
        const res = await apiFetch(`/institutes/${encodeURIComponent(instituteId)}/settings`, {
          method: "PATCH",
          body: JSON.stringify({
            name: payload.name,
            upiVpa: payload.upiVpa || "",
            timezone: payload.timezone,
            brandColor: payload.brandColor || "",
            instituteId
          })
        });
        wsData.institute = res.institute || wsData.institute;
        showBanner("bannerBox", "Institute settings saved.", "ok");
        await refreshCurrentView();
      }
    });
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["OWNER"]);
  if (!currentSession) return;
  currentSession = await ensurePasswordCurrent(currentSession);
  if (!currentSession) return;
  bindOwnerEvents();
  const onSelect = (tab) => { pendingPanel = null; activeTab = tab; renderWorkspaceShell(currentSession, activeTab, TABS, onSelect); renderTab(); };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000, () => Boolean(pendingPanel));
});

