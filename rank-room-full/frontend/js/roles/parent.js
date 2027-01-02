let currentSession = null;
let activeTab = "child";
let wsData = { results: [], fees: [], announcements: [], parentLinks: [], attendance: [] };
let activePayFeeId = null;
let parentViewLoaded = false;

const TABS = [
  { id: "child", label: "Child Progress", icon: "fa-child-reaching" },
  { id: "fees", label: "Pay Fees (UPI)", icon: "fa-credit-card" },
  { id: "notices", label: "Notices", icon: "fa-bullhorn" }
];

async function refreshCurrentView(silent = false) {
  const q = currentSession.activeInstituteId ? `?instituteId=${encodeURIComponent(currentSession.activeInstituteId)}` : "";
  if (!parentViewLoaded) {
    const content = document.getElementById("roleContent");
    if (content) content.innerHTML = renderSkeleton(3);
  }
  try {
    wsData = await apiFetch(`/workspace/data${q}`);
    if (!silent) clearErrorBanner("bannerBox");
    if (activePayFeeId && !(wsData.fees || []).some(f => f.id === activePayFeeId && f.payable)) activePayFeeId = null;
    parentViewLoaded = true;
  } catch (err) {
    if (!silent) showBanner("bannerBox", err.message, "err");
  }
  renderTab();
}

function getActivePayFee() {
  if (!activePayFeeId) return null;
  return (wsData.fees || []).find(f => f.id === activePayFeeId) || null;
}

function feeStatusCell(f) {
  const note = f.verification_note
    ? `<div class="cell-note">Note: ${escapeHtml(f.verification_note)}</div>`
    : "";
  const waiting = f.status === "PENDING_VERIFICATION" && f.claimed_amount !== null && f.claimed_amount !== undefined
    ? `<div class="cell-note">Claimed: ${escapeHtml(money(f.claimed_amount))}</div>`
    : "";
  return `${statusBadge(f.status)}${waiting}${note}`;
}

function renderPayPanel() {
  const f = getActivePayFee();
  if (!f) return "";
  const vpa = wsData.institute?.upi_vpa || f.institute_upi_vpa || "";
  const canUseUri = Boolean(isSafeUpiUri(f.upi_uri) && vpa);
  return `
    <section class="form-card pay-panel" aria-labelledby="payPanelTitle">
      <h3 id="payPanelTitle">Submit UPI Payment</h3>
      <p class="helper-text">
        Student: <strong>${escapeHtml(f.student_name || "Child")}</strong> &middot;
        Fee: <strong>${escapeHtml(f.title)}</strong> &middot;
        Payable now: <strong>${escapeHtml(money(f.outstanding))}</strong>
      </p>
      ${canUseUri ? `
        <div class="pay-grid">
          <div class="upi-qr">${renderQrSvg(f.upi_uri, 4)}</div>
          <div class="pay-details">
            <p><strong>UPI ID:</strong> ${escapeHtml(vpa)}</p>
            <p><strong>Payment reference:</strong> <code>${escapeHtml(f.payment_ref || "-")}</code></p>
            <p><strong>Amount:</strong> ${escapeHtml(money(f.outstanding))}</p>
            <div class="inline-actions">
              <a class="primary-btn" href="${escapeHtml(f.upi_uri)}">Open UPI App</a>
              <button type="button" class="secondary-btn" data-action="open-upi" data-fee-id="${escapeHtml(f.id)}">Show QR in large window</button>
            </div>
            <p class="helper-text">After paying, enter the UTR / UPI reference from your payment app below. The institute office will verify it before the fee is marked paid.</p>
          </div>
        </div>
      ` : `<div class="alert-error">This institute has not configured a UPI ID yet. Please contact the institute office.</div>`}
      <form id="parentUpiForm" autocomplete="off" novalidate>
        <div class="form-grid">
          <div class="form-group">
            <label for="parentUpiRefInput">UPI Reference / UTR ID</label>
            <input id="parentUpiRefInput" name="upiRef" required minlength="4" maxlength="64" pattern="[a-zA-Z0-9/_-]{4,64}" placeholder="Enter 12-digit UTR or ref ID" />
          </div>
          <div class="form-group">
            <label for="parentUpiShotInput">Payment screenshot (optional, PNG/JPG/WEBP up to 140 KB)</label>
            <input id="parentUpiShotInput" name="screenshot" type="file" accept="image/png,image/jpeg,image/webp" />
          </div>
        </div>
        <div class="inline-actions" style="margin-top:12px;">
          <button type="submit" class="primary-btn" ${canUseUri ? "" : "disabled"}>Submit for Verification</button>
          <button type="button" class="secondary-btn" data-action="cancel-pay">Cancel</button>
        </div>
      </form>
    </section>
  `;
}

function renderTab() {
  const headings = { child: "Child Progress", fees: "Pay Fees (UPI)", notices: "Notices" };
  document.getElementById("pageHeading").textContent = headings[activeTab] || "Child Progress";

  const fees = wsData.fees || [];
  const results = wsData.results || [];
  const notices = wsData.announcements || [];
  const links = wsData.parentLinks || [];
  const outstanding = fees.reduce((sum, f) => sum + toAmount(f.outstanding), 0);
  const awaiting = fees.filter(f => f.status === "PENDING_VERIFICATION").length;
  document.getElementById("statsGrid").innerHTML = `
    <div class="stat-card"><span>Linked Children</span><strong>${links.length}</strong></div>
    <div class="stat-card"><span>Results Recorded</span><strong>${results.length}</strong></div>
    <div class="stat-card"><span>Outstanding Fees</span><strong>${escapeHtml(money(outstanding))}</strong></div>
    <div class="stat-card"><span>Awaiting Verification</span><strong>${awaiting}</strong></div>
  `;

  const container = document.getElementById("roleContent");
  if (activeTab === "child") {
    const attendance = wsData.attendance || [];
    const childrenCards = links.map((l) => {
      const childResults = results.filter(r => r.student_membership_id === l.student_membership_id);
      const childAttendance = attendance.filter(a => a.student_membership_id === l.student_membership_id);
      const childFees = fees.filter(f => f.student_membership_id === l.student_membership_id);
      const attSummary = summarizeAttendance(childAttendance);
      const outstanding = childFees.reduce((sum, f) => sum + toAmount(f.outstanding), 0);
      const initials = (l.student_name || "Child").split(/\s+/).map(w => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
      const pct = (attSummary.percentage === null || attSummary.percentage === undefined) ? "—" : `${attSummary.percentage}%`;

      const marksHtml = childResults.length ? `<div class="child-mini-list">${childResults.slice(0, 6).map(r => `
        <div class="child-mini-row">
          <div class="grow">
            <strong>${escapeHtml(r.test_title || r.title || "Test")}</strong>
            <div class="cell-note">${escapeHtml(formatDate(r.test_date))} · Rank #${escapeHtml(r.rank_position ?? "—")} · ${escapeHtml(r.percentile ?? "—")}%</div>
          </div>
          <span class="badge">${escapeHtml(r.marks_obtained)} / ${escapeHtml(r.max_marks ?? "—")}</span>
        </div>`).join("")}
        ${childResults.length > 6 ? `<div class="cell-note">Showing latest 6 of ${childResults.length} results.</div>` : ""}
      </div>` : `<p class="child-empty">No marks published for this child yet.</p>`;

      const attHtml = childAttendance.length ? `
        <div class="att-summary-grid" style="margin:0 0 10px;">
          <div class="att-stat present"><span>Present</span><strong>${attSummary.PRESENT}</strong></div>
          <div class="att-stat late"><span>Late</span><strong>${attSummary.LATE}</strong></div>
          <div class="att-stat absent"><span>Absent</span><strong>${attSummary.ABSENT}</strong></div>
          <div class="att-stat percent"><span>Attendance</span><strong>${pct}</strong></div>
        </div>
        <div class="child-mini-list">${childAttendance.slice(0, 5).map(a => `
          <div class="child-mini-row">
            <div class="grow"><strong>${escapeHtml(formatDate(a.date))}</strong><div class="cell-note">${escapeHtml(a.batch_name || "Batch")}</div></div>
            ${attendanceBadge(a.status)}
          </div>`).join("")}
        </div>
        ${childAttendance.length > 5 ? `<div class="cell-note" style="margin-top:6px;">Showing latest 5 of ${childAttendance.length} attendance days.</div>` : ""}
      ` : `<p class="child-empty">Attendance has not been marked for this child yet.</p>`;

      const feesHtml = childFees.length ? `<div class="child-mini-list">${childFees.map(f => {
        let action = "";
        if (f.payable) {
          action = `<button type="button" class="small-btn primary" data-action="pay" data-fee-id="${escapeHtml(f.id)}">Pay UPI</button>`;
        } else if (f.status === "PENDING_VERIFICATION") {
          action = `<span class="cell-note">Verification pending</span>`;
        }
        return `
        <div class="child-mini-row">
          <div class="grow">
            <strong>${escapeHtml(f.title)}</strong>
            <div class="cell-note">${f.due_date ? `Due ${escapeHtml(formatDate(f.due_date))} · ` : ""}${escapeHtml(money(f.outstanding))} due</div>
          </div>
          <div class="inline-actions">${statusBadge(f.status)}${action}</div>
        </div>`;
      }).join("")}</div>` : `<p class="child-empty">No fee demands for this child.</p>`;

      return `
      <article class="child-card" data-child="${escapeHtml(l.student_membership_id)}">
        <div class="child-card-head">
          <div class="user-avatar" aria-hidden="true">${escapeHtml(initials || "ST")}</div>
          <div class="grow">
            <h3>${escapeHtml(l.student_name || "Child")}</h3>
            <div class="cell-note">${escapeHtml(l.student_username || "")}${l.batch_names ? ` · ${escapeHtml(l.batch_names)}` : ""}</div>
          </div>
          <div class="child-head-stats">
            <span class="child-pill">Tests <b>${childResults.length}</b></span>
            <span class="child-pill">Attendance <b>${pct}</b></span>
            <span class="child-pill">Fees due <b>${escapeHtml(money(outstanding))}</b></span>
          </div>
        </div>
        <div class="child-sections">
          <section class="child-section">
            <div class="child-section-head"><h4><i class="fa-solid fa-trophy" aria-hidden="true"></i> Marks &amp; Rank</h4></div>
            ${marksHtml}
          </section>
          <section class="child-section">
            <div class="child-section-head"><h4><i class="fa-solid fa-calendar-check" aria-hidden="true"></i> Attendance</h4>
              <span class="cell-note">P Present · L Late · A Absent</span>
            </div>
            ${attHtml}
          </section>
          <section class="child-section fees">
            <div class="child-section-head"><h4><i class="fa-solid fa-wallet" aria-hidden="true"></i> Fees &amp; UPI</h4></div>
            ${feesHtml}
          </section>
        </div>
      </article>`;
    }).join("");

    container.innerHTML = links.length
      ? childrenCards
      : `<div class="table-panel">${renderEmptyState({ title: "No children linked yet", message: "Ask the institute office to link your account to a child.", icon: "👨‍👩‍👧" })}</div>`;
  } else if (activeTab === "fees") {
    const rows = fees.map(f => {
      let action = "-";
      if (f.payable) {
        action = f.institute_upi_vpa && f.upi_uri
          ? `<button type="button" class="small-btn" data-action="pay" data-fee-id="${escapeHtml(f.id)}">Pay UPI</button>`
          : `<button type="button" class="small-btn" disabled title="Institute UPI ID is not configured">UPI not set up</button>`;
      } else if (f.status === "PENDING_VERIFICATION") {
        action = `<span class="cell-note">Waiting for institute verification</span>`;
      }
      const refs = [
        f.payment_ref ? `<div class="cell-note">Ref: <code>${escapeHtml(f.payment_ref)}</code></div>` : "",
        f.upi_ref ? `<div class="cell-note">UTR: ${escapeHtml(f.upi_ref)}</div>` : ""
      ].join("");
      return `
      <tr>
        <td><strong>${escapeHtml(f.student_name || "Child")}</strong></td>
        <td>${escapeHtml(f.title)}${f.period ? `<div class="cell-note">${escapeHtml(f.period)}</div>` : ""}${f.due_date ? `<div class="cell-note">Due ${escapeHtml(formatDate(f.due_date))}</div>` : ""}</td>
        <td>${escapeHtml(money(f.amount_due))}</td>
        <td>${escapeHtml(money(f.amount_paid))}</td>
        <td><strong>${escapeHtml(money(f.outstanding))}</strong></td>
        <td>${feeStatusCell(f)}</td>
        <td>${refs || "-"}</td>
        <td>${action}</td>
      </tr>`;
    }).join("");
    const emptyFees = fees.length === 0;
    container.innerHTML = `${renderPayPanel()}
      <div class="table-panel">
        <div class="table-heading"><h3>Fee Demands</h3></div>
        ${emptyFees ? renderEmptyState({ title: "No fees found", message: "Fee demands for your linked children appear here.", icon: "💰" }) : `<div class="table-scroll">
          <table><thead><tr><th>Student</th><th>Fee</th><th>Amount Due</th><th>Paid</th><th>Outstanding</th><th>Status</th><th>References</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table>
        </div>`}
      </div>`;
  } else {
    const rows = notices.map(a => `
      <tr>
        <td><strong>${escapeHtml(a.title)}</strong></td>
        <td class="prose-cell">${escapeHtml(a.message)}</td>
        <td>${escapeHtml(formatDate(a.created_at))}</td>
      </tr>
    `).join("");
    const emptyNotices = notices.length === 0;
    container.innerHTML = `<div class="table-panel"><div class="table-heading"><h3>Institute Notices</h3></div>${emptyNotices ? renderEmptyState({ title: "No notices yet", message: "Notices posted to the institute appear here.", icon: "📢" }) : `<div class="table-scroll"><table><thead><tr><th>Title</th><th>Message</th><th>Date</th></tr></thead><tbody>${rows}</tbody></table></div>`}</div>`;
  }

  applyLazyImages(container);
  bindParentEvents(container);
}

function bindParentEvents(container) {
  container.querySelectorAll("[data-action]").forEach(btn => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      if (action === "pay") {
        activePayFeeId = btn.dataset.feeId;
        // Pay buttons also live inside per-child cards on the Child Progress tab:
        // move to the Fees tab, keep the chosen fee open, and sync the sidebar highlight.
        if (activeTab !== "fees") {
          activeTab = "fees";
          document.querySelectorAll(".sidebar-link[data-tab]").forEach((b) => {
            const on = b.dataset.tab === "fees";
            b.classList.toggle("active", on);
            if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
          });
        }
        renderTab();
        const panel = document.getElementById("payPanelTitle");
        if (panel) panel.scrollIntoView({ behavior: "smooth", block: "start" });
        const inp = document.getElementById("parentUpiRefInput");
        if (inp) inp.focus();
      } else if (action === "cancel-pay") {
        activePayFeeId = null;
        renderTab();
      } else if (action === "open-upi") {
        const f = (wsData.fees || []).find(x => x.id === btn.dataset.feeId);
        if (f && isSafeUpiUri(f.upi_uri)) {
          openUpiDialog({
            uri: f.upi_uri,
            vpa: wsData.institute?.upi_vpa || f.institute_upi_vpa,
            ref: f.payment_ref,
            amount: f.outstanding,
            note: `Fee ${f.title}`
          });
        }
      }
    });
  });

  const form = document.getElementById("parentUpiForm");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = getActivePayFee();
    if (!f) return;
    const upiRef = (form.querySelector("#parentUpiRefInput").value || "").trim();
    if (!/^[a-zA-Z0-9/_-]{4,64}$/.test(upiRef)) {
      showBanner("bannerBox", "UPI reference must be 4-64 characters using letters, digits, /, _ or -.", "err");
      return;
    }
    const fileInput = form.querySelector("#parentUpiShotInput");
    const file = fileInput && fileInput.files && fileInput.files[0];
    let screenshot;
    if (file) {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
        showBanner("bannerBox", "Screenshot must be a PNG, JPG or WEBP image.", "err");
        return;
      }
      if (file.size > 140 * 1024) {
        showBanner("bannerBox", "Screenshot is too large. Please use an image under 140 KB.", "err");
        return;
      }
      screenshot = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read the screenshot file."));
        reader.readAsDataURL(file);
      }).catch((err) => { showBanner("bannerBox", err.message, "err"); return null; });
      if (screenshot === null) return;
      if (screenshot.length > 200000) {
        showBanner("bannerBox", "Screenshot is too large after encoding. Please use a smaller image.", "err");
        return;
      }
    }
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    // Optimistic UI: reflect the pending payment immediately; revert on failure.
    const targetFee = (wsData.fees || []).find(x => x.id === f.id);
    const previousStatus = targetFee ? targetFee.status : null;
    if (targetFee) targetFee.status = "PENDING_VERIFICATION";
    try {
      await apiFetch("/fees/pay-upi", {
        method: "POST",
        body: JSON.stringify({
          feeId: f.id,
          upiRef,
          ...(screenshot ? { paymentScreenshot: screenshot } : {}),
          instituteId: currentSession.activeInstituteId
        })
      });
      activePayFeeId = null;
      showBanner("bannerBox", "Payment submitted for verification. The institute will confirm it shortly.", "ok");
      await refreshCurrentView();
    } catch (err) {
      if (targetFee) targetFee.status = previousStatus;
      showBanner("bannerBox", err.message, "err");
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

document.addEventListener("DOMContentLoaded", async () => {
  currentSession = requireRole(["PARENT"]);
  if (!currentSession) return;
  currentSession = await ensurePasswordCurrent(currentSession);
  if (!currentSession) return;
  const onSelect = (tab) => { activePayFeeId = null; activeTab = tab; renderWorkspaceShell(currentSession, activeTab, TABS, onSelect); renderTab(); };
  renderWorkspaceShell(currentSession, activeTab, TABS, onSelect);
  await refreshCurrentView();
  startLiveAutoRefresh(refreshCurrentView, 10000, () => Boolean(activePayFeeId));
});
