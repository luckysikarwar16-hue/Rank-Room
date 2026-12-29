let currentSession = null;
let activeTab = "batches";
let wsData = { announcements: [], batches: [], students: [], rankRoom: [] };

const TABS = [
  { id: "batches", label: "Batches", icon: "fa-layer-group" },
  { id: "marks", label: "Publish Marks", icon: "fa-pen-to-square" },
  { id: "notices", label: "Notices", icon: "fa-bullhorn" }
];

async function refreshCurrentView(silent = false) {
  const q = currentSession.activeInstituteId ? `?instituteId=${encodeURIComponent(currentSession.activeInstituteId)}` : "";
  try {
    const [data, ranks] = await Promise.all([
      apiFetch(`/workspace/data${q}`),
      apiFetch(`/rank-room${q}`)
    ]);
    wsData = {
      announcements: data.announcements || [],
      batches: data.batches || [],
      students: data.students || [],
      rankRoom: ranks.entries || ranks.leaderboard || []
    };
    if (!silent) clearErrorBanner("bannerBox");
  } catch (err) {
    if (!silent) showBanner("bannerBox", err.message, "err");
  }
  renderTab();
}

function renderTab() {
  const headings = { batches: "Batches", marks: "Publish Marks", notices: "Notices" };
  document.getElementById("pageHeading").textContent = headings[activeTab] || "Batches";

  const assignedCount = wsData.batches.filter(b => Number(b.is_assigned) === 1).length;
  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>Assigned Batches</span><strong>${assignedCount}</strong></div>
    <div class="stat-card"><span>Total Batches</span><strong>${wsData.batches.length}</strong></div>
    <div class="stat-card"><span>Leaderboard Rows</span><strong>${wsData.rankRoom.length}</strong></div>
    <div class="stat-card"><span>Notices</span><strong>${wsData.announcements.length}</strong></div>
  `;

  if (activeTab === "batches") {
    const batchRows = (wsData.batches || []).map(b => `
      <tr>
        <td><strong>${escapeHtml(b.name)}</strong></td>
        <td>${escapeHtml(b.subject)}</td>
        <td>${escapeHtml(b.schedule_text || "-")}</td>
        <td>${Number(b.is_assigned) === 1 ? '<span class="badge paid">Assigned to you</span>' : escapeHtml(b.teacher_name || "Unassigned")}</td>
      </tr>
    `).join("") || `<tr><td colspan="4">No batches yet. Create your first batch above.</td></tr>`;

    document.getElementById("roleContent").innerHTML = `
      <form class="form-card" autocomplete="off" onsubmit="teacherCreateBatch(event)">
        <h3>Create Batch</h3>
        <div class="form-grid">
          <div class="form-group"><label>Batch Name</label><input name="name" required maxlength="120" placeholder="Physics Evening Batch" /></div>
          <div class="form-group"><label>Subject</label><input name="subject" required maxlength="80" placeholder="Physics" /></div>
          <div class="form-group"><label>Schedule</label><input name="scheduleText" maxlength="120" placeholder="Mon-Sat 5:00 PM" /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;">Create Batch</button>
      </form>
      <div class="table-panel">
        <div class="table-heading"><h3>Assigned &amp; Institute Batches</h3></div>
        <div class="table-scroll">
          <table><thead><tr><th>Batch Name</th><th>Subject</th><th>Schedule</th><th>Assigned To</th></tr></thead><tbody>${batchRows}</tbody></table>
        </div>
      </div>
    `;
  } else if (activeTab === "marks") {
    const testTitles = [...new Set((wsData.rankRoom || []).map(r => r.test_title).filter(Boolean))];
    const testDatalist = `<datalist id="existingTestsList">${testTitles.map(t => `<option value="${escapeHtml(t)}"></option>`).join("")}</datalist>`;
    const studentList = wsData.students || [];
    const studentOptions = studentList.length
      ? `<option value="">Select student...</option>` + studentList.map(s => `<option value="${escapeHtml(s.username)}">${escapeHtml(s.full_name)} (${escapeHtml(s.username)})</option>`).join("")
      : `<option value="">No students yet</option>`;
    const rankRows = (wsData.rankRoom || []).map((r, idx) => `
      <tr>
        <td>#${escapeHtml(r.rank_position ?? idx + 1)}${r.is_topper ? ' <span class="badge paid">Topper</span>' : ""}</td>
        <td><strong>${escapeHtml(r.full_name || r.username)}</strong></td>
        <td>${escapeHtml(r.test_title || "-")}</td>
        <td>${escapeHtml(formatDate(r.test_date))}</td>
        <td>${escapeHtml(r.marks_obtained)} / ${escapeHtml(r.max_marks ?? "-")}</td>
        <td>${escapeHtml(r.percentile ?? "-")}%</td>
      </tr>
    `).join("") || `<tr><td colspan="6">No test results published yet.</td></tr>`;

    document.getElementById("roleContent").innerHTML = `
      ${testDatalist}
      <form class="form-card" autocomplete="off" onsubmit="teacherPublishMarks(event)">
        <h3>Publish Test Marks</h3>
        <div class="form-grid">
          <div class="form-group"><label>Test Title</label><input name="title" list="existingTestsList" required maxlength="160" placeholder="Weekly Mock Test #1" /></div>
          <div class="form-group"><label>Max Marks</label><input name="maxMarks" type="number" min="1" max="1000" step="0.5" value="100" required /></div>
          <div class="form-group"><label>Student</label><select name="studentId" required>${studentOptions}</select></div>
          <div class="form-group"><label>Marks Obtained</label><input name="marksObtained" type="number" min="0" max="1000" step="0.5" required /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;" ${studentList.length ? "" : "disabled"}>Publish</button>
      </form>
      <div class="table-panel">
        <div class="table-heading"><h3>Rank Room Leaderboard</h3></div>
        <div class="table-scroll">
          <table><thead><tr><th>Rank</th><th>Student</th><th>Test</th><th>Date</th><th>Marks</th><th>Percentile</th></tr></thead><tbody>${rankRows}</tbody></table>
        </div>
      </div>
    `;
  } else {
    const rows = (wsData.announcements || []).map(a => `
      <tr>
        <td><strong>${escapeHtml(a.title)}</strong></td>
        <td><span class="badge">${escapeHtml(a.target_role || "ALL")}</span></td>
        <td>${escapeHtml(a.message)}</td>
      </tr>
    `).join("") || `<tr><td colspan="3">No notices.</td></tr>`;
    document.getElementById("roleContent").innerHTML = `
      <form class="form-card" autocomplete="off" onsubmit="teacherPostNotice(event)">
        <h3>Post Notice</h3>
        <div class="form-grid">
          <div class="form-group"><label>Title</label><input name="title" required maxlength="160" /></div>
          <div class="form-group"><label>Message</label><input name="message" required maxlength="1000" /></div>
        </div>
        <button type="submit" class="primary-btn" style="margin-top:12px;">Post</button>
      </form>
      <div class="table-panel"><div class="table-heading"><h3>Notices</h3></div><div class="table-scroll"><table><thead><tr><th>Title</th><th>Audience</th><th>Message</th></tr></thead><tbody>${rows}</tbody></table></div></div>
    `;
  }
}

async function teacherCreateBatch(e) {
  e.preventDefault();
  const btn = e.submitter || e.target.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    await apiFetch("/batches", {
      method: "POST",
      body: JSON.stringify({
        ...Object.fromEntries(new FormData(e.target).entries()),
        instituteId: currentSession.activeInstituteId
      })
    });
    e.target.reset();
    showBanner("bannerBox", "Batch created and assigned to you.", "ok");
    await refreshCurrentView();
  } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { if (btn) btn.disabled = false; }
}

async function teacherPublishMarks(e) {
  e.preventDefault();
  const btn = e.submitter || e.target.querySelector('button[type="submit"]');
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

async function teacherPostNotice(e) {
  e.preventDefault();
  const btn = e.submitter || e.target.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    await apiFetch("/announcements", { method: "POST", body: JSON.stringify({ ...Object.fromEntries(new FormData(e.target).entries()), targetRole: "ALL", instituteId: currentSession.activeInstituteId }) });
    e.target.reset();
    showBanner("bannerBox", "Notice posted.", "ok");
    await refreshCurrentView();
  } catch (err) { showBanner("bannerBox", err.message, "err"); } finally { if (btn) btn.disabled = false; }
}

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["TEACHER"]);
  if (!currentSession) return;
  const onSelect = (tab) => { activeTab = tab; renderWorkspaceShell(currentSession, activeTab, TABS, onSelect); renderTab(); };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000);
});
