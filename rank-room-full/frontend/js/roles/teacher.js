let currentSession = null;
let activeTab = "batches";
let wsData = { announcements: [], batches: [], students: [], studentDirectory: [], tests: [], batchRoster: [], rankRoom: [] };
let rankFilterTestId = "";
let rankPage = 1;
let rankMeta = { page: 1, pageSize: 25, total: 0, totalPages: 1, hasMore: false };
let teacherViewLoaded = false;

const TABS = [
  { id: "batches", label: "Batches & Roster", icon: "fa-layer-group" },
  { id: "attendance", label: "Attendance", icon: "fa-clipboard-user" },
  { id: "marks", label: "Tests & Marks", icon: "fa-pen-to-square" },
  { id: "notices", label: "Notices", icon: "fa-bullhorn" }
];

// Draft attendance state survives the 10s auto-refresh re-render.
let attState = { batchId: "", date: "", roster: [], summary: null, loadedKey: "", loading: false, saving: false };

async function refreshCurrentView(silent = false) {
  const q = currentSession.activeInstituteId ? `?instituteId=${encodeURIComponent(currentSession.activeInstituteId)}` : "";
  if (!teacherViewLoaded) {
    const content = document.getElementById("roleContent");
    if (content) content.innerHTML = renderSkeleton(4);
  }
  try {
    const rankQuery = [q, `page=${rankPage}`, "pageSize=25"].filter(Boolean).join("&");
    const [data, ranks] = await Promise.all([
      apiFetch(`/workspace/data${q}`),
      apiFetch(`/rank-room?${rankQuery}`)
    ]);
    wsData = {
      announcements: data.announcements || [],
      batches: data.batches || [],
      students: data.students || [],
      studentDirectory: data.studentDirectory || [],
      tests: data.tests || [],
      batchRoster: data.batchRoster || [],
      rankRoom: (ranks && ranks.entries) ? ranks.entries : []
    };
    rankMeta = {
      page: Number(ranks?.page) || rankPage,
      pageSize: Number(ranks?.pageSize) || 25,
      total: Number(ranks?.total) || 0,
      totalPages: Number(ranks?.totalPages) || 1,
      hasMore: Boolean(ranks?.hasMore)
    };
    teacherViewLoaded = true;
    if (!silent) clearErrorBanner("bannerBox");
  } catch (err) {
    if (!silent) showBanner("bannerBox", err.message, "err");
  }
  renderTab();
}

function studentOptionsForTest(testId, selected) {
  const test = (wsData.tests || []).find(t => t.id === testId);
  let list;
  if (test && test.batch_id) {
    list = (wsData.batchRoster || [])
      .filter(r => r.batch_id === test.batch_id)
      .map(r => ({ username: r.username, full_name: r.full_name }));
  } else {
    list = wsData.students || [];
  }
  if (!list.length) return `<option value="">No students enrolled</option>`;
  return `<option value="">Select student...</option>` + list.map(s => `
    <option value="${escapeHtml(s.username)}" ${s.username === selected ? "selected" : ""}>${escapeHtml(s.full_name || s.username)} (${escapeHtml(s.username)})</option>
  `).join("");
}

function renderBatchCards() {
  const batches = wsData.batches || [];
  if (!batches.length) return `<div class="table-panel"><div class="table-heading"><h3>My Batches</h3></div><p class="empty-note">No batches yet. Create your first batch above.</p></div>`;
  const directory = wsData.studentDirectory || [];
  return batches.map(b => {
    const roster = (wsData.batchRoster || []).filter(r => r.batch_id === b.id);
    const rows = roster.map(r => `
      <tr>
        <td>${escapeHtml(r.full_name || r.username)}</td>
        <td>${escapeHtml(r.username)}</td>
        <td><button type="button" class="small-btn danger js-remove-roster" data-batch-id="${escapeHtml(b.id)}" data-membership-id="${escapeHtml(r.student_membership_id)}" data-name="${escapeHtml(r.full_name || r.username)}">Remove</button></td>
      </tr>`).join("") || `<tr><td colspan="3">No students in this batch yet.</td></tr>`;
    const options = directory.length
      ? `<option value="">Select student...</option>` + directory.map(s => `<option value="${escapeHtml(s.username)}">${escapeHtml(s.full_name || s.username)} (${escapeHtml(s.username)})</option>`).join("")
      : `<option value="">No students in institute</option>`;
    return `
      <div class="table-panel batch-card">
        <div class="table-heading">
          <h3>${escapeHtml(b.name)} <span class="badge">${escapeHtml(b.subject)}</span></h3>
          <span class="cell-note">${escapeHtml(b.schedule_text || "Schedule not set")} &middot; ${roster.length} student(s)</span>
        </div>
        <div class="table-scroll"><table><thead><tr><th>Student</th><th>Username</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>
        <form class="inline-form js-add-roster" data-batch-id="${escapeHtml(b.id)}" autocomplete="off">
          <label class="sr-only" for="add-${escapeHtml(b.id)}">Add student to ${escapeHtml(b.name)}</label>
          <select id="add-${escapeHtml(b.id)}" name="studentUsername" ${directory.length ? "" : "disabled"}>${options}</select>
          <button type="submit" class="secondary-btn" ${directory.length ? "" : "disabled"}>Add to Batch</button>
        </form>
      </div>`;
  }).join("");
}

/* ---------------------------------------------------------------- attendance */
function attTodayIso() { return new Date().toISOString().slice(0, 10); }

function attEnsureDefaults() {
  if (!attState.date) attState.date = attTodayIso();
  const batches = wsData.batches || [];
  if (!attState.batchId || !batches.some(b => b.id === attState.batchId)) {
    attState.batchId = batches[0] ? batches[0].id : "";
    attState.loadedKey = "";
    attState.roster = [];
    attState.summary = null;
  }
}

function attSummaryHtml(summary) {
  const s = summary || { PRESENT: 0, LATE: 0, ABSENT: 0, percentage: null };
  const pct = (s.percentage === null || s.percentage === undefined) ? "—" : `${s.percentage}%`;
  return `
    <div class="att-stat present"><span>Present (P)</span><strong>${s.PRESENT || 0}</strong></div>
    <div class="att-stat late"><span>Late (L)</span><strong>${s.LATE || 0}</strong></div>
    <div class="att-stat absent"><span>Absent (A)</span><strong>${s.ABSENT || 0}</strong></div>
    <div class="att-stat percent"><span>Attendance %</span><strong>${pct}</strong></div>`;
}

function attRosterHtml() {
  if (attState.loading) return `<p class="empty-note">Loading attendance…</p>`;
  if (!attState.batchId) {
    return renderEmptyState({ title: "No batch assigned", message: "You need an assigned batch before marking attendance.", icon: "🗓️" });
  }
  const roster = attState.roster || [];
  if (!roster.length) {
    return renderEmptyState({ title: "No students in this batch", message: "Add students from Batches & Roster first.", icon: "👥" });
  }
  const rows = roster.map(stu => `
    <tr>
      <td><strong>${escapeHtml(stu.fullName || stu.username)}</strong><div class="cell-note">${escapeHtml(stu.username || "")}</div></td>
      <td>
        <div class="att-status-group" role="group" aria-label="Attendance for ${escapeHtml(stu.fullName || stu.username)}">
          ${["PRESENT", "LATE", "ABSENT"].map(status => {
            const meta = ATTENDANCE_META[status];
            const pressed = stu.status === status;
            return `<button type="button" class="att-btn ${pressed ? "is-" + meta.cls : ""}" data-att-student="${escapeHtml(stu.studentMembershipId)}" data-att-status="${status}" aria-pressed="${pressed ? "true" : "false"}" title="${meta.label}">
              <span class="att-btn-letter">${meta.short}</span><span class="att-btn-label">${meta.label}</span>
            </button>`;
          }).join("")}
        </div>
      </td>
    </tr>`).join("");
  return `<div class="table-scroll"><table class="attendance-table"><thead><tr><th>Student</th><th>Mark (P / L / A)</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function paintAttendance() {
  const wrap = document.getElementById("attRosterWrap");
  if (wrap) wrap.innerHTML = attRosterHtml();
  const sum = document.getElementById("attSummary");
  if (sum) sum.innerHTML = attSummaryHtml(attState.summary);
  const title = document.getElementById("attTableTitle");
  if (title) {
    const b = (wsData.batches || []).find(x => x.id === attState.batchId);
    title.textContent = `Attendance — ${b ? b.name : "Batch"} · ${formatDate(attState.date)}`;
  }
  document.querySelectorAll(".att-btn[data-att-student]").forEach(btn => {
    btn.addEventListener("click", () => {
      const stu = (attState.roster || []).find(x => x.studentMembershipId === btn.dataset.attStudent);
      if (!stu) return;
      // Tap the same mark again to clear it.
      stu.status = stu.status === btn.dataset.attStatus ? null : btn.dataset.attStatus;
      attState.summary = summarizeAttendance(attState.roster);
      paintAttendance();
    });
  });
}

async function loadAttendance() {
  if (!attState.batchId) {
    attState.roster = [];
    attState.summary = null;
    paintAttendance();
    return;
  }
  const key = `${attState.batchId}|${attState.date}`;
  attState.loading = true;
  paintAttendance();
  try {
    const q = `date=${encodeURIComponent(attState.date)}&instituteId=${encodeURIComponent(currentSession.activeInstituteId || "")}`;
    const data = await apiFetch(`/batches/${encodeURIComponent(attState.batchId)}/attendance?${q}`);
    attState.roster = data.roster || [];
    attState.summary = data.summary || summarizeAttendance(attState.roster);
    attState.loadedKey = key;
  } catch (err) {
    attState.roster = [];
    attState.summary = null;
    showBanner("bannerBox", err.message || "Could not load attendance", "err");
  } finally {
    attState.loading = false;
    paintAttendance();
  }
}

async function saveAttendance() {
  if (attState.saving) return;
  if (!attState.batchId) { showBanner("bannerBox", "Select a batch first.", "err"); return; }
  const records = (attState.roster || [])
    .filter(s => s.status)
    .map(s => ({ studentMembershipId: s.studentMembershipId, status: s.status }));
  if (!records.length) { showBanner("bannerBox", "Mark at least one student P, L or A before saving.", "err"); return; }
  const btn = document.getElementById("attSaveBtn");
  attState.saving = true;
  if (btn) { btn.disabled = true; btn.textContent = "Saving…"; }
  try {
    const res = await apiFetch(`/batches/${encodeURIComponent(attState.batchId)}/attendance`, {
      method: "POST",
      body: JSON.stringify({ date: attState.date, records, instituteId: currentSession.activeInstituteId })
    });
    attState.roster = res.roster || attState.roster;
    attState.summary = res.summary || summarizeAttendance(attState.roster);
    attState.loadedKey = `${attState.batchId}|${attState.date}`;
    showBanner("bannerBox", `Attendance saved for ${res.saved || records.length} student(s).`, "ok");
    paintAttendance();
  } catch (err) {
    showBanner("bannerBox", err.message || "Could not save attendance", "err");
  } finally {
    attState.saving = false;
    if (btn) { btn.disabled = false; btn.textContent = "Save Attendance"; }
  }
}

function renderAttendanceTab(container) {
  attEnsureDefaults();
  const batches = wsData.batches || [];
  const options = batches.length
    ? batches.map(b => `<option value="${escapeHtml(b.id)}" ${b.id === attState.batchId ? "selected" : ""}>${escapeHtml(b.name)} — ${escapeHtml(b.subject)}</option>`).join("")
    : `<option value="">No batches assigned yet</option>`;
  container.innerHTML = `
    <form class="form-card" id="attControls" autocomplete="off" onsubmit="return false;">
      <h3>Mark Attendance</h3>
      <div class="form-grid">
        <div class="form-group">
          <label for="attBatch">Batch</label>
          <select id="attBatch" ${batches.length ? "" : "disabled"}>${options}</select>
        </div>
        <div class="form-group">
          <label for="attDate">Attendance Date</label>
          <input id="attDate" class="att-date-input" type="date" value="${escapeHtml(attState.date)}" max="${attTodayIso()}" />
        </div>
      </div>
      <p class="helper-text">Choose a batch and date, tap <strong>P</strong> Present, <strong>L</strong> Late or <strong>A</strong> Absent for each student, then Save.</p>
    </form>
    <div class="table-panel">
      <div class="table-heading">
        <h3 id="attTableTitle">Attendance</h3>
        <div class="att-legend" aria-hidden="true">
          <span class="att-key"><span class="att-dot present"></span>P Present</span>
          <span class="att-key"><span class="att-dot late"></span>L Late</span>
          <span class="att-key"><span class="att-dot absent"></span>A Absent</span>
        </div>
      </div>
      <div class="att-summary-grid" id="attSummary" style="padding:14px 16px 0;">${attSummaryHtml(attState.summary)}</div>
      <div id="attRosterWrap">${attRosterHtml()}</div>
      <div class="att-save-bar" style="padding:6px 16px 16px;">
        <button type="button" class="primary-btn" id="attSaveBtn" ${batches.length ? "" : "disabled"}>Save Attendance</button>
      </div>
    </div>`;
  const batchSel = document.getElementById("attBatch");
  const dateInput = document.getElementById("attDate");
  if (batchSel) batchSel.addEventListener("change", () => {
    attState.batchId = batchSel.value;
    attState.loadedKey = "";
    attState.roster = [];
    attState.summary = null;
    loadAttendance();
  });
  if (dateInput) dateInput.addEventListener("change", () => {
    if (!dateInput.value) return;
    attState.date = dateInput.value;
    attState.loadedKey = "";
    loadAttendance();
  });
  const saveBtn = document.getElementById("attSaveBtn");
  if (saveBtn) saveBtn.addEventListener("click", saveAttendance);
  const key = `${attState.batchId}|${attState.date}`;
  if (attState.batchId && attState.loadedKey !== key && !attState.loading) {
    loadAttendance();
  } else {
    paintAttendance();
  }
}

function renderTab() {
  const headings = { batches: "Batches & Roster", attendance: "Attendance", marks: "Tests & Marks", notices: "Notices" };
  document.getElementById("pageHeading").textContent = headings[activeTab] || "Batches";

  const tests = wsData.tests || [];
  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>My Batches</span><strong>${wsData.batches.length}</strong></div>
    <div class="stat-card"><span>My Students</span><strong>${wsData.students.length}</strong></div>
    <div class="stat-card"><span>Tests in My Batches</span><strong>${tests.length}</strong></div>
    <div class="stat-card"><span>Leaderboard Rows</span><strong>${wsData.rankRoom.length}</strong></div>
  `;

  const container = document.getElementById("roleContent");
  if (activeTab === "batches") {
    container.innerHTML = `
      <form class="form-card" id="teacherBatchForm" autocomplete="off">
        <h3>Create Batch</h3>
        <div class="form-grid">
          <div class="form-group"><label for="tbName">Batch Name</label><input id="tbName" name="name" required maxlength="120" placeholder="Physics Evening Batch" /></div>
          <div class="form-group"><label for="tbSubject">Subject</label><input id="tbSubject" name="subject" required maxlength="80" placeholder="Physics" /></div>
          <div class="form-group"><label for="tbSchedule">Schedule</label><input id="tbSchedule" name="scheduleText" maxlength="120" placeholder="Mon-Sat 5:00 PM" /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;">Create Batch</button>
      </form>
      ${renderBatchCards()}
    `;
    const form = document.getElementById("teacherBatchForm");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        await apiFetch("/batches", {
          method: "POST",
          body: JSON.stringify({ ...Object.fromEntries(new FormData(form).entries()), instituteId: currentSession.activeInstituteId })
        });
        form.reset();
        showBanner("bannerBox", "Batch created and assigned to you.", "ok");
        await refreshCurrentView();
      } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { btn.disabled = false; }
    });
    container.querySelectorAll(".js-add-roster").forEach(f => {
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        const batchId = f.dataset.batchId;
        const studentUsername = (new FormData(f).get("studentUsername") || "").toString();
        if (!studentUsername) { showBanner("bannerBox", "Select a student first.", "err"); return; }
        const btn = f.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          await apiFetch(`/batches/${encodeURIComponent(batchId)}/students`, {
            method: "POST",
            body: JSON.stringify({ studentUsername, instituteId: currentSession.activeInstituteId })
          });
          showBanner("bannerBox", "Student added to the batch roster.", "ok");
          await refreshCurrentView();
        } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { btn.disabled = false; }
      });
    });
    container.querySelectorAll(".js-remove-roster").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!window.confirm(`Remove ${btn.dataset.name} from this batch?`)) return;
        btn.disabled = true;
        try {
          await apiFetch(`/batches/${encodeURIComponent(btn.dataset.batchId)}/students/${encodeURIComponent(btn.dataset.membershipId)}?instituteId=${encodeURIComponent(currentSession.activeInstituteId || "")}`, { method: "DELETE" });
          showBanner("bannerBox", "Student removed from the batch roster.", "ok");
          await refreshCurrentView();
        } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { btn.disabled = false; }
      });
    });
  } else if (activeTab === "marks") {
    const batchOptions = (wsData.batches || []).length
      ? (wsData.batches || []).map(b => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)} - ${escapeHtml(b.subject)}</option>`).join("")
      : `<option value="">Create a batch first</option>`;
    const testOptions = tests.length
      ? `<option value="">Select test...</option>` + tests.map(t => `<option value="${escapeHtml(t.id)}" data-batch-id="${escapeHtml(t.batch_id || "")}">${escapeHtml(t.title)} - ${escapeHtml(formatDate(t.test_date))} (${escapeHtml(t.batch_name || "Institute-wide")})</option>`).join("")
      : `<option value="">No tests created yet</option>`;
    const today = new Date().toISOString().slice(0, 10);
    const testRows = tests.map(t => `
      <tr>
        <td><strong>${escapeHtml(t.title)}</strong></td>
        <td>${escapeHtml(t.batch_name || "Institute-wide")}</td>
        <td>${escapeHtml(formatDate(t.test_date))}</td>
        <td>${escapeHtml(t.max_marks)}</td>
        <td>${escapeHtml(t.result_count ?? 0)}</td>
      </tr>`).join("") || `<tr><td colspan="5">No tests created yet.</td></tr>`;
    if (rankFilterTestId && !tests.some(t => String(t.id) === String(rankFilterTestId))) rankFilterTestId = "";
    const visibleRanks = rankFilterTestId
      ? (wsData.rankRoom || []).filter(r => String(r.test_id) === String(rankFilterTestId))
      : (wsData.rankRoom || []);
    const rankFilterOpts = `<option value="">All tests</option>` + tests.map(t => `
      <option value="${escapeHtml(t.id)}" ${String(t.id) === String(rankFilterTestId) ? "selected" : ""}>${escapeHtml(t.title)} - ${escapeHtml(formatDate(t.test_date))}</option>`).join("");
    const rankRows = visibleRanks.map((r, idx) => `
      <tr>
        <td>#${escapeHtml(r.rank_position ?? idx + 1)}${r.is_topper ? ' <span class="badge paid">Topper</span>' : ""}</td>
        <td><strong>${escapeHtml(r.full_name || r.username)}</strong></td>
        <td>${escapeHtml(r.test_title || "-")}</td>
        <td>${escapeHtml(formatDate(r.test_date))}</td>
        <td>${escapeHtml(r.marks_obtained)} / ${escapeHtml(r.max_marks ?? "-")}</td>
        <td>${escapeHtml(r.percentile ?? "-")}%</td>
      </tr>`).join("");
    if (!rankRows) rankRows = "";

    container.innerHTML = `
      <form class="form-card" id="teacherCreateTestForm" autocomplete="off">
        <h3>Create Test</h3>
        <div class="form-grid">
          <div class="form-group"><label for="ttTitle">Test Title</label><input id="ttTitle" name="title" required maxlength="160" placeholder="Weekly Mock Test #2" /></div>
          <div class="form-group"><label for="ttDate">Test Date</label><input id="ttDate" name="testDate" type="date" required value="${today}" /></div>
          <div class="form-group"><label for="ttMax">Max Marks</label><input id="ttMax" name="maxMarks" type="number" min="1" max="1000" step="0.01" value="100" required /></div>
          <div class="form-group"><label for="ttBatch">Batch</label><select id="ttBatch" name="batchId" required ${(wsData.batches || []).length ? "" : "disabled"}>${batchOptions}</select></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;" ${(wsData.batches || []).length ? "" : "disabled"}>Create Test</button>
      </form>

      <form class="form-card" id="teacherPublishForm" autocomplete="off">
        <h3>Publish / Update Marks</h3>
        <div class="form-grid">
          <div class="form-group"><label for="tpTest">Test</label><select id="tpTest" name="testId" required ${tests.length ? "" : "disabled"}>${testOptions}</select></div>
          <div class="form-group"><label for="tpStudent">Student</label><select id="tpStudent" name="studentId" required>${studentOptionsForTest("", "")}</select></div>
          <div class="form-group"><label for="tpMarks">Marks Obtained</label><input id="tpMarks" name="marksObtained" type="number" min="0" max="1000" step="0.01" required /></div>
          <div class="form-group"><label for="tpRemarks">Remarks (optional)</label><input id="tpRemarks" name="remarks" maxlength="255" /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;" ${tests.length ? "" : "disabled"}>Publish Marks</button>
      </form>

      <div class="table-panel">
        <div class="table-heading"><h3>Tests</h3></div>
        <div class="table-scroll"><table><thead><tr><th>Title</th><th>Batch</th><th>Date</th><th>Max Marks</th><th>Results</th></tr></thead><tbody>${testRows}</tbody></table></div>
      </div>
      <div class="table-panel">
        <div class="table-heading">
          <h3>Rank Room Leaderboard</h3>
          <div class="inline-actions">
            <label class="sr-only" for="rankFilterSelect">Filter leaderboard by test</label>
            <select id="rankFilterSelect" class="filter-select">${rankFilterOpts}</select>
          </div>
        </div>
        ${rankRows ? `<div class="table-scroll"><table><thead><tr><th>Rank</th><th>Student</th><th>Test</th><th>Date</th><th>Marks</th><th>Percentile</th></tr></thead><tbody>${rankRows}</tbody></table></div>` : renderEmptyState({ title: "No test results published yet", message: "Publish test marks to populate the Rank Room leaderboard.", icon: "🏆" })}
        ${renderPagination(rankMeta)}
      </div>
    `;

    const rankFilter = document.getElementById("rankFilterSelect");
    if (rankFilter) rankFilter.addEventListener("change", () => {
      rankFilterTestId = rankFilter.value;
      rankPage = 1;
      refreshCurrentView();
    });

    const createForm = document.getElementById("teacherCreateTestForm");
    createForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = createForm.querySelector('button[type="submit"]');
      btn.disabled = true;
      const payload = Object.fromEntries(new FormData(createForm).entries());
      try {
        await apiFetch("/tests", {
          method: "POST",
          body: JSON.stringify({
            title: payload.title,
            testDate: payload.testDate,
            maxMarks: Number(payload.maxMarks),
            batchId: payload.batchId,
            instituteId: currentSession.activeInstituteId
          })
        });
        showBanner("bannerBox", "Test created. You can now publish marks for it.", "ok");
        await refreshCurrentView();
      } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { btn.disabled = false; }
    });

    const publishForm = document.getElementById("teacherPublishForm");
    const testSel = document.getElementById("tpTest");
    const studentSel = document.getElementById("tpStudent");
    testSel.addEventListener("change", () => { studentSel.innerHTML = studentOptionsForTest(testSel.value, ""); });
    publishForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = publishForm.querySelector('button[type="submit"]');
      btn.disabled = true;
      const payload = Object.fromEntries(new FormData(publishForm).entries());
      try {
        const res = await apiFetch("/tests/publish-marks", {
          method: "POST",
          body: JSON.stringify({
            testId: payload.testId,
            studentId: payload.studentId,
            marksObtained: Number(payload.marksObtained),
            remarks: payload.remarks || "",
            instituteId: currentSession.activeInstituteId
          })
        });
        showBanner("bannerBox", res.updated ? "Existing result updated and ranks recalculated." : "Marks published and ranks calculated.", "ok");
        await refreshCurrentView();
      } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { btn.disabled = false; }
    });
  } else if (activeTab === "attendance") {
    renderAttendanceTab(container);
  } else {
    const rows = (wsData.announcements || []).map(a => {
      const own = a.created_by && a.created_by === currentSession.userId;
      return `
      <tr>
        <td><strong>${escapeHtml(a.title)}</strong></td>
        <td><span class="badge">${escapeHtml(a.target_role || "ALL")}</span></td>
        <td class="prose-cell">${escapeHtml(a.message)}</td>
        <td>${own ? `<button type="button" class="small-btn danger js-delete-notice" data-id="${escapeHtml(a.id)}">Delete</button>` : "-"}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="4">No notices.</td></tr>`;
    container.innerHTML = `
      <form class="form-card" id="teacherNoticeForm" autocomplete="off">
        <h3>Post Notice</h3>
        <div class="form-grid">
          <div class="form-group"><label for="tnTitle">Title</label><input id="tnTitle" name="title" required maxlength="160" /></div>
          <div class="form-group"><label for="tnAudience">Audience</label><select id="tnAudience" name="targetRole"><option value="ALL">Everyone</option><option value="STUDENT">Students</option></select></div>
          <div class="form-group form-group-wide"><label for="tnMessage">Message</label><textarea id="tnMessage" name="message" required maxlength="1000" rows="3"></textarea></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;">Post Notice</button>
      </form>
      <div class="table-panel"><div class="table-heading"><h3>Notices</h3></div><div class="table-scroll"><table><thead><tr><th>Title</th><th>Audience</th><th>Message</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div></div>
    `;
    const noticeForm = document.getElementById("teacherNoticeForm");
    noticeForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = noticeForm.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        await apiFetch("/announcements", { method: "POST", body: JSON.stringify({ ...Object.fromEntries(new FormData(noticeForm).entries()), instituteId: currentSession.activeInstituteId }) });
        noticeForm.reset();
        showBanner("bannerBox", "Notice posted.", "ok");
        await refreshCurrentView();
      } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { btn.disabled = false; }
    });
    container.querySelectorAll(".js-delete-notice").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!window.confirm("Delete this notice?")) return;
        btn.disabled = true;
        try {
          await apiFetch(`/announcements/${encodeURIComponent(btn.dataset.id)}?instituteId=${encodeURIComponent(currentSession.activeInstituteId || "")}`, { method: "DELETE" });
          showBanner("bannerBox", "Notice deleted.", "ok");
          await refreshCurrentView();
        } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { btn.disabled = false; }
      });
    });
  }
  if (container && container.innerHTML) applyLazyImages(container);
}

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["TEACHER"]);
  if (!currentSession) return;
  currentSession = await ensurePasswordCurrent(currentSession);
  if (!currentSession) return;
  const onSelect = (tab) => { activeTab = tab; renderWorkspaceShell(currentSession, activeTab, TABS, onSelect); renderTab(); };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000);
});
