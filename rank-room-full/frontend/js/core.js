/* Rank Room shared frontend core: session, API client, shell, shared UI helpers.
 * Loaded on the landing page and every dashboard. No inline scripts/handlers are used
 * anywhere in the app so the strict Content-Security-Policy (script-src 'self') holds. */
const DEFAULT_API_BASE = "http://localhost:3000/api";
const isHttpPage = window.location.protocol === "http:" || window.location.protocol === "https:";
// Local static preview servers (VS Code Live Server on 5500/5501) cannot answer API POSTs
// (they return 405), so point those pages at the local backend instead of the preview origin.
const isLocalStaticPreview = isHttpPage
  && (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
  && (window.location.port === "5500" || window.location.port === "5501");
const API_BASE = window.RANK_ROOM_API_BASE || (
  (isHttpPage && !isLocalStaticPreview)
    ? `${window.location.origin}/api`
    : DEFAULT_API_BASE
);
const SESSION_KEY = "rank_room_session_v1";
const LOGOUT_EVENT_KEY = "rank_room_logout_event_v1";
let __rrRefreshInFlight = false;
let __rrAuthChannel = null;
try { __rrAuthChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("rank_room_auth") : null; } catch { __rrAuthChannel = null; }

/* ---------------------------------------------------------------- storage */
function getSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function setSession(session) {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
}

/* ---------------------------------------------------------------- formatting */
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDate(val) {
  if (val === null || val === undefined || val === "") return "-";
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val.toISOString().slice(0, 10);
  const s = String(val);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function toAmount(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

function money(val) {
  const n = toAmount(val);
  return "\u20B9" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const FEE_STATUS_META = {
  PENDING: { label: "Pending", cls: "pending" },
  PENDING_VERIFICATION: { label: "Awaiting verification", cls: "pending" },
  PAID: { label: "Paid", cls: "paid" },
  REJECTED: { label: "Rejected", cls: "rejected" },
  PARTIAL: { label: "Partially paid", cls: "partial" },
  WAIVED: { label: "Waived", cls: "waived" },
  VOID: { label: "Void", cls: "void" }
};

function statusBadge(status) {
  const meta = FEE_STATUS_META[status] || { label: status || "-", cls: "pending" };
  return `<span class="badge ${meta.cls}">${escapeHtml(meta.label)}</span>`;
}

/* ---------------------------------------------------------------- attendance */
const ATTENDANCE_META = {
  PRESENT: { label: "Present", short: "P", cls: "present" },
  LATE: { label: "Late", short: "L", cls: "late" },
  ABSENT: { label: "Absent", short: "A", cls: "absent" }
};

function normalizeAttendanceStatus(value) {
  const key = String(value ?? "").trim().toUpperCase();
  if (key === "P" || key === "PRESENT") return "PRESENT";
  if (key === "L" || key === "LATE") return "LATE";
  if (key === "A" || key === "ABSENT") return "ABSENT";
  return null;
}

function attendanceBadge(status) {
  const s = normalizeAttendanceStatus(status);
  if (!s) return `<span class="badge att-badge unmarked">Not marked</span>`;
  const meta = ATTENDANCE_META[s];
  return `<span class="badge att-badge ${meta.cls}">${meta.short} · ${meta.label}</span>`;
}

function summarizeAttendance(rows) {
  const summary = { PRESENT: 0, LATE: 0, ABSENT: 0, marked: 0, attended: 0, percentage: null };
  for (const row of Array.isArray(rows) ? rows : []) {
    const s = normalizeAttendanceStatus(row && row.status);
    if (!s) continue;
    summary[s] += 1;
    summary.marked += 1;
  }
  summary.attended = summary.PRESENT + summary.LATE;
  summary.percentage = summary.marked > 0
    ? Math.round((summary.attended / summary.marked) * 10000) / 100
    : null;
  return summary;
}

/* ---------------------------------------------------------------- navigation */
function isDashboardPage() {
  return window.location.pathname.includes("/dashboards/");
}

function roleDashboardPath(role) {
  const map = {
    SUPER_ADMIN: "dashboards/admin.html",
    OWNER: "dashboards/owner.html",
    TEACHER: "dashboards/teacher.html",
    PARENT: "dashboards/parent.html",
    STUDENT: "dashboards/student.html"
  };
  const target = map[role] || "index.html";
  return isDashboardPage() ? target.replace(/^dashboards\//, "") : target;
}

function redirectToRoleDashboard(role) {
  window.location.href = roleDashboardPath(role);
}

function goToLogin() {
  clearSession();
  window.location.href = isDashboardPage() ? "../index.html" : "index.html";
}

/* ---------------------------------------------------------------- cross-tab logout (A5) */
function broadcastLogout() {
  const stamp = `${Date.now()}-${Math.random()}`;
  try { localStorage.setItem(LOGOUT_EVENT_KEY, stamp); } catch { /* ignore */ }
  try { if (__rrAuthChannel) __rrAuthChannel.postMessage({ type: "logout", stamp }); } catch { /* ignore */ }
}

function handleRemoteLogout() {
  if (!getSession()) return;
  clearSession();
  window.location.href = isDashboardPage() ? "../index.html" : "index.html";
}

window.addEventListener("storage", (e) => {
  if (e.key === LOGOUT_EVENT_KEY && e.newValue) handleRemoteLogout();
});
if (__rrAuthChannel) {
  __rrAuthChannel.addEventListener("message", (e) => {
    if (e.data && e.data.type === "logout") handleRemoteLogout();
  });
}

/* ---------------------------------------------------------------- API client */
function isAuthFailure(status, data) {
  if (status === 401) return true;
  const code = data && data.code;
  return status === 403 && (code === "SESSION_INVALID" || code === "AUTH_REQUIRED");
}

async function apiFetch(path, options = {}) {
  const session = getSession();
  const headers = Object.assign({}, options.headers || {});
  const hasBody = options.body !== undefined && options.body !== null;
  if (hasBody && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  if (session && session.token) headers["x-session-token"] = session.token;
  // Unique idempotency key per mutation attempt; safe to retry a timed-out request.
  const method = String(options.method || "GET").toUpperCase();
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && !headers["Idempotency-Key"]) {
    headers["Idempotency-Key"] = newIdempotencyKey();
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs || 15000);

  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers,
      signal: controller.signal
    });
    const contentType = res.headers.get("content-type") || "";
    const data = contentType.includes("application/json") ? await res.json().catch(() => ({})) : {};
    if (!res.ok) {
      if (isAuthFailure(res.status, data) && path !== "/auth/login") {
        goToLogin();
      }
      let message = data.error || data.message;
      if (!message && res.status === 405) {
        message = `Request failed (405): ${API_BASE} did not accept this API request. If this page is open through a static preview/Live Server, start the backend with "npm start" in backend/ and open http://localhost:3000/ instead.`;
      }
      const err = new Error(message || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = data.code;
      err.data = data;
      throw err;
    }
    return data;
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("Request timed out. Please try again.");
    }
    if (err instanceof TypeError && !err.status) {
      throw new Error("Unable to connect. Please check your connection and try again.");
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function syncSessionFromServer() {
  const session = getSession();
  if (!session || !session.token) return null;
  const tokenUsed = session.token;
  try {
    const me = await apiFetch("/auth/me", { method: "GET" });
    // The token may have been rotated while this request was in flight (password change
    // or workspace switch). Never overwrite a newer session with stale data.
    const current = getSession();
    if (!current || current.token !== tokenUsed) return current;
    const merged = {
      ...current,
      userId: me.user?.id || session.userId,
      username: me.user?.username || session.username,
      fullName: me.user?.fullName || session.fullName,
      role: me.activeRole || me.user?.role || session.role,
      activeInstituteId: me.activeInstituteId ?? session.activeInstituteId ?? null,
      mustChangePassword: Boolean(me.mustChangePassword),
      workspaces: Array.isArray(me.workspaces) ? me.workspaces : (session.workspaces || [])
    };
    setSession(merged);
    return merged;
  } catch {
    return getSession();
  }
}

function requireRole(allowedRoles) {
  const session = getSession();
  if (!session || !session.token) {
    window.location.href = isDashboardPage() ? "../index.html" : "index.html";
    return null;
  }
  if (Array.isArray(allowedRoles) && allowedRoles.length && !allowedRoles.includes(session.role)) {
    redirectToRoleDashboard(session.role);
    return null;
  }
  // Background sync with /auth/me (keeps workspace list and forced-password flag fresh).
  syncSessionFromServer().then((fresh) => {
    if (!fresh) return;
    if (Array.isArray(allowedRoles) && allowedRoles.length && !allowedRoles.includes(fresh.role)) {
      redirectToRoleDashboard(fresh.role);
    }
  }).catch(() => {});
  return session;
}

/* ---------------------------------------------------------------- banners & status */
async function checkApiHealth() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`${API_BASE}/health`, { signal: controller.signal });
    clearTimeout(timer);
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok && data.status === "ok" };
  } catch {
    return { ok: false };
  }
}

function showBanner(elementId, message, type = "ok") {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.textContent = message;
  el.className = type === "ok" ? "alert-ok" : "alert-error";
  el.setAttribute("role", type === "ok" ? "status" : "alert");
  el.classList.remove("hidden");
}

function clearBanner(elementId = "bannerBox") {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.textContent = "";
  el.classList.add("hidden");
}

function clearErrorBanner(elementId = "bannerBox") {
  const el = document.getElementById(elementId);
  if (!el) return;
  if (el.classList.contains("alert-error")) {
    el.textContent = "";
    el.classList.add("hidden");
  }
}

/* ---------------------------------------------------------------- sidebar */
function openSidebar() {
  const sb = document.getElementById("sidebar");
  if (!sb) return;
  sb.classList.add("open");
  document.body.classList.add("sidebar-open");
  const backdrop = document.getElementById("sidebarBackdrop");
  if (backdrop) backdrop.classList.add("show");
}

function closeSidebar() {
  const sb = document.getElementById("sidebar");
  if (!sb) return;
  sb.classList.remove("open");
  document.body.classList.remove("sidebar-open");
  const backdrop = document.getElementById("sidebarBackdrop");
  if (backdrop) backdrop.classList.remove("show");
}

function toggleSidebar() {
  const sb = document.getElementById("sidebar");
  if (!sb) return;
  if (sb.classList.contains("open")) closeSidebar(); else openSidebar();
}

/* ---------------------------------------------------------------- dirty-form detection */
function hasUnsavedFormEdits() {
  const container = document.getElementById("roleContent");
  if (!container) return false;
  const fields = container.querySelectorAll("input, textarea, select");
  for (const el of fields) {
    if (el.disabled || el.dataset.noDirty === "1") continue;
    const tag = (el.tagName || "").toUpperCase();
    if (tag === "SELECT") {
      if (el.dataset.touched === "1") return true;
      continue;
    }
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (["hidden", "submit", "button", "file"].includes(type)) continue;
    if (type === "checkbox" || type === "radio") {
      if (el.checked !== el.defaultChecked) return true;
      continue;
    }
    if ((el.value || "") !== (el.defaultValue || "")) return true;
  }
  return false;
}

document.addEventListener("input", (e) => {
  const t = e.target;
  if (t && (t.tagName || "").toUpperCase() === "SELECT") t.dataset.touched = "1";
});
document.addEventListener("change", (e) => {
  const t = e.target;
  if (t && (t.tagName || "").toUpperCase() === "SELECT") t.dataset.touched = "1";
});

/* ---------------------------------------------------------------- workspace shell */
function renderWorkspaceShell(session, activeTab, tabs, onTabChange) {
  const userEl = document.getElementById("sidebarUser");
  const roleEl = document.getElementById("sidebarRole");
  const avatarEl = document.getElementById("sidebarAvatar");
  const roleMap = { SUPER_ADMIN: "Super Admin", OWNER: "Institute Owner", TEACHER: "Teacher", PARENT: "Parent", STUDENT: "Student" };
  if (userEl) userEl.textContent = session.fullName || session.username || "User";
  if (roleEl) roleEl.textContent = roleMap[session.role] || session.role;
  if (avatarEl) avatarEl.textContent = (session.fullName || session.username || "RR").slice(0, 2).toUpperCase();

  const nav = document.getElementById("sidebarNav");
  if (nav) {
    nav.innerHTML = tabs.map(t => `
      <button type="button" class="sidebar-link ${t.id === activeTab ? "active" : ""}" data-tab="${escapeHtml(t.id)}" ${t.id === activeTab ? 'aria-current="page"' : ""}>
        <i class="fa-solid ${escapeHtml(t.icon || "fa-layer-group")}" aria-hidden="true"></i>
        <span>${escapeHtml(t.label)}</span>
      </button>
    `).join("");
    nav.querySelectorAll("button").forEach(btn => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.tab;
        if (next === activeTab) { closeSidebar(); return; }
        if (hasUnsavedFormEdits() && !window.confirm("Discard unsaved form input and switch tab?")) return;
        clearBanner("bannerBox");
        closeSidebar();
        onTabChange(next);
      });
    });
  }

  const wsSelect = document.getElementById("workspaceSelect");
  if (wsSelect && Array.isArray(session.workspaces)) {
    const activeInst = session.activeInstituteId ?? null;
    wsSelect.innerHTML = session.workspaces.map((w, idx) => {
      const wInst = w.instituteId ?? null;
      const selected = wInst === activeInst && w.role === session.role;
      return `<option value="${idx}" ${selected ? "selected" : ""}>${escapeHtml(w.instituteName || wInst || "Workspace")} (${escapeHtml(roleMap[w.role] || w.role)})</option>`;
    }).join("");
    wsSelect.onchange = async () => {
      const ws = (session.workspaces || [])[Number(wsSelect.value)];
      if (!ws) return;
      try {
        await switchWorkspace(ws.instituteId ?? null, ws.role);
      } catch {
        const cur = getSession();
        if (cur) renderWorkspaceShell(cur, activeTab, tabs, onTabChange);
      }
    };
  }
}

function wireShellControls() {
  const menuBtn = document.getElementById("menuToggle");
  const closeBtn = document.getElementById("sidebarClose");
  const backdrop = document.getElementById("sidebarBackdrop");
  if (menuBtn) menuBtn.addEventListener("click", toggleSidebar);
  if (closeBtn) closeBtn.addEventListener("click", closeSidebar);
  if (backdrop) backdrop.addEventListener("click", closeSidebar);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSidebar();
  });
  const refreshBtn = document.getElementById("refreshBtn");
  if (refreshBtn) refreshBtn.addEventListener("click", () => {
    if (typeof window.refreshCurrentView === "function") window.refreshCurrentView(false);
  });
  const logoutBtn = document.getElementById("logoutBtn");
  if (logoutBtn) logoutBtn.addEventListener("click", () => {
    if (typeof logoutUser === "function") logoutUser();
  });
  const changePwBtn = document.getElementById("changePasswordBtn");
  if (changePwBtn) changePwBtn.addEventListener("click", () => {
    if (typeof promptPasswordChange === "function") promptPasswordChange({ forced: false });
  });
}

/* ---------------------------------------------------------------- password change modal (A4/H1) */
let __rrPasswordModal = null;

function ensurePasswordModal() {
  if (__rrPasswordModal && document.body.contains(__rrPasswordModal.overlay)) return __rrPasswordModal;
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay hidden";
  overlay.id = "passwordModal";
  overlay.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="pcTitle">
      <h3 id="pcTitle">Change Password</h3>
      <p class="modal-sub" id="pcSub">Choose a strong password of at least 10 characters. It cannot be a common password or contain your username.</p>
      <form id="pcForm" autocomplete="off" novalidate>
        <label for="pcCurrent">Current password</label>
        <input id="pcCurrent" name="currentPassword" type="password" autocomplete="current-password" required />
        <label for="pcNew">New password</label>
        <input id="pcNew" name="newPassword" type="password" autocomplete="new-password" minlength="10" maxlength="128" required />
        <label for="pcConfirm">Confirm new password</label>
        <input id="pcConfirm" name="confirmPassword" type="password" autocomplete="new-password" minlength="10" maxlength="128" required />
        <div id="pcError" class="alert-error hidden" role="alert"></div>
        <div class="modal-actions">
          <button type="button" class="secondary-btn hidden" id="pcCancel">Cancel</button>
          <button type="button" class="secondary-btn" id="pcLogout">Sign out</button>
          <button type="submit" class="primary-btn" id="pcSubmit">Update Password</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(overlay);
  const modal = {
    overlay,
    form: overlay.querySelector("#pcForm"),
    current: overlay.querySelector("#pcCurrent"),
    next: overlay.querySelector("#pcNew"),
    confirm: overlay.querySelector("#pcConfirm"),
    error: overlay.querySelector("#pcError"),
    cancel: overlay.querySelector("#pcCancel"),
    logout: overlay.querySelector("#pcLogout"),
    submit: overlay.querySelector("#pcSubmit"),
    title: overlay.querySelector("#pcTitle"),
    resolver: null,
    forced: false
  };
  const setError = (msg) => {
    if (!msg) { modal.error.textContent = ""; modal.error.classList.add("hidden"); return; }
    modal.error.textContent = msg;
    modal.error.classList.remove("hidden");
  };
  modal.cancel.addEventListener("click", () => {
    overlay.classList.add("hidden");
    if (modal.resolver) { const r = modal.resolver; modal.resolver = null; r(false); }
  });
  modal.logout.addEventListener("click", () => {
    overlay.classList.add("hidden");
    if (typeof logoutUser === "function") logoutUser(); else goToLogin();
  });
  modal.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    setError("");
    const currentPassword = modal.current.value;
    const newPassword = modal.next.value;
    const confirmPassword = modal.confirm.value;
    if (!currentPassword) return setError("Enter your current password.");
    if (newPassword.length < 10) return setError("New password must be at least 10 characters.");
    if (newPassword !== confirmPassword) return setError("New password and confirmation do not match.");
    modal.submit.disabled = true;
    try {
      const data = await apiFetch("/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword })
      });
      const session = getSession() || {};
      if (data.token) session.token = data.token;
      session.mustChangePassword = false;
      setSession(session);
      modal.form.reset();
      overlay.classList.add("hidden");
      if (modal.resolver) { const r = modal.resolver; modal.resolver = null; r(true); }
    } catch (err) {
      setError(err.message || "Could not change password.");
    } finally {
      modal.submit.disabled = false;
    }
  });
  __rrPasswordModal = modal;
  return modal;
}

function promptPasswordChange({ forced = false } = {}) {
  const modal = ensurePasswordModal();
  modal.forced = forced;
  modal.title.textContent = forced ? "Set a new password to continue" : "Change Password";
  modal.cancel.classList.toggle("hidden", forced);
  modal.error.textContent = "";
  modal.error.classList.add("hidden");
  modal.overlay.classList.remove("hidden");
  setTimeout(() => modal.current.focus(), 30);
  return new Promise((resolve) => { modal.resolver = resolve; });
}

// Called by dashboards before loading data. If the account has a temporary password the
// non-dismissible modal is shown and the promise resolves once the password has been changed.
async function ensurePasswordCurrent(session) {
  if (!session) return session;
  let mustChange = Boolean(session.mustChangePassword);
  if (!mustChange) {
    try {
      const me = await apiFetch("/auth/me", { method: "GET" });
      if (me && me.mustChangePassword) {
        mustChange = true;
        const cur = getSession() || session;
        cur.mustChangePassword = true;
        setSession(cur);
      }
    } catch { /* auth failures redirect automatically */ }
  }
  if (mustChange) {
    await promptPasswordChange({ forced: true });
    return getSession();
  }
  return session;
}

/* ---------------------------------------------------------------- UPI helpers (D2) */
// Only allow real UPI intents in href/QR sinks (never javascript:, data: or relative URLs).
function isSafeUpiUri(uri) {
  return typeof uri === "string" && /^upi:\/\/[^\s]+$/i.test(uri.trim());
}

function renderQrSvg(text, cellSize = 4) {
  try {
    if (typeof window.qrcode !== "function") return "";
    const qr = window.qrcode(0, "M");
    qr.addData(String(text));
    qr.make();
    // The vendor library measures margin in viewBox units, so a 4-module quiet zone
    // (required for reliable scanning) is cellSize * 4, not a fixed 2.
    return qr.createSvgTag({ cellSize, margin: cellSize * 4, scalable: true });
  } catch {
    return "";
  }
}

function openUpiDialog({ uri, vpa, ref, amount, note }) {
  if (!isSafeUpiUri(uri)) return;
  const safeUri = uri.trim();
  let dlg = document.getElementById("upiDialog");
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.id = "upiDialog";
    dlg.className = "upi-dialog";
    document.body.appendChild(dlg);
  }
  dlg.innerHTML = `
    <div class="upi-dialog-head">
      <h3>Pay via UPI</h3>
      <button type="button" class="icon-btn" data-upi-close aria-label="Close">&times;</button>
    </div>
    <div class="upi-qr">${renderQrSvg(safeUri, 5)}</div>
    <p class="upi-line">Scan the QR with any UPI app, or use the button below on a phone.</p>
    <dl class="upi-meta">
      <div><dt>UPI ID</dt><dd>${escapeHtml(vpa || "-")}</dd></div>
      <div><dt>Amount</dt><dd>${escapeHtml(money(amount))}</dd></div>
      <div><dt>Reference</dt><dd><code>${escapeHtml(ref || "-")}</code></dd></div>
      ${note ? `<div><dt>Note</dt><dd>${escapeHtml(note)}</dd></div>` : ""}
    </dl>
    <div class="modal-actions">
      <a class="primary-btn" href="${escapeHtml(safeUri)}">Open UPI App</a>
      <button type="button" class="secondary-btn" data-upi-close>Close</button>
    </div>`;
  dlg.querySelectorAll("[data-upi-close]").forEach(b => b.addEventListener("click", () => dlg.close()));
  if (typeof dlg.showModal === "function") dlg.showModal(); else dlg.setAttribute("open", "");
}

/* ---------------------------------------------------------------- UX reliability helpers */
function newIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return "idem_" + crypto.randomUUID();
  return "idem_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 12);
}

function renderSkeleton(rows = 4) {
  const count = Math.max(1, Math.min(10, Number(rows) || 4));
  let out = `<div class="skeleton-wrap" role="status" aria-label="Loading data">`;
  for (let i = 0; i < count; i++) {
    out += `<div class="skeleton-row"><div class="skeleton-bar tall"></div><div class="skeleton-bar"></div><div class="skeleton-bar short"></div><div class="skeleton-bar short"></div></div>`;
  }
  return out + `</div>`;
}

function renderEmptyState({ title = "Nothing here yet", message = "Data will appear once it is added.", icon = "📋", actionHtml = "" } = {}) {
  return `<div class="empty-state" role="status"><div class="empty-icon" aria-hidden="true">${escapeHtml(icon)}</div><h4>${escapeHtml(title)}</h4><p>${escapeHtml(message)}</p>${actionHtml ? `<div class="empty-action">${actionHtml}</div>` : ""}</div>`;
}

function renderPagination({ page = 1, totalPages = 1, total = 0, pageSize = 25 } = {}) {
  const current = Math.max(1, Number(page) || 1);
  const last = Math.max(current, Number(totalPages) || 1);
  if (last <= 1) return "";
  const from = total ? (current - 1) * pageSize + 1 : 0;
  const to = Math.min(total, current * pageSize);
  const window = [];
  for (let p = Math.max(1, current - 2); p <= Math.min(last, current + 2); p++) window.push(p);
  return `<div class="pagination" role="navigation" aria-label="Pagination">
    <span class="page-info">Showing ${from}-${to} of ${total} (page ${current} of ${last})</span>
    <button type="button" data-page="${current - 1}" ${current <= 1 ? "disabled" : ""}>Prev</button>
    ${window.map((p) => `<button type="button" data-page="${p}" class="${p === current ? "active" : ""}" ${p === current ? 'aria-current="page"' : ""}>${p}</button>`).join("")}
    <button type="button" data-page="${current + 1}" ${current >= last ? "disabled" : ""}>Next</button>
  </div>`;
}

function lazyImageTag(src, alt = "", className = "") {
  return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" ${className ? `class="${escapeHtml(className)}"` : ""} loading="lazy" decoding="async" />`;
}

function applyLazyImages(root = document) {
  const imgs = root.querySelectorAll('img[loading="lazy"]');
  imgs.forEach((img) => {
    const markLoaded = () => img.classList.add("lazy-loaded");
    if (img.complete && img.naturalWidth > 0) markLoaded();
    else {
      img.addEventListener("load", markLoaded, { once: true });
      img.addEventListener("error", () => img.classList.add("lazy-fallback"), { once: true });
    }
    if (img.dataset.src && !img.getAttribute("src")) {
      if ("IntersectionObserver" in window) {
        const io = new IntersectionObserver((entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              const el = entry.target;
              el.setAttribute("src", el.dataset.src);
              el.removeAttribute("data-src");
              io.unobserve(el);
            }
          });
        }, { rootMargin: "120px" });
        io.observe(img);
      } else {
        img.setAttribute("src", img.dataset.src);
        img.removeAttribute("data-src");
      }
    }
  });
  return imgs.length;
}

async function optimisticUpdate({ apply, revert, request, onSuccess = null }) {
  apply();
  try {
    const result = await request();
    if (typeof onSuccess === "function") await onSuccess(result);
    return result;
  } catch (err) {
    if (typeof revert === "function") revert();
    throw err;
  }
}

/* ---------------------------------------------------------------- auto refresh */
function startLiveAutoRefresh(refreshFn, intervalMs = 10000, shouldPause = null) {
  return setInterval(async () => {
    if (__rrRefreshInFlight || document.hidden) return;
    if (typeof window.__rrCanAutoRefresh === "function" && !window.__rrCanAutoRefresh()) return;
    if (typeof shouldPause === "function" && shouldPause()) return;
    if (hasUnsavedFormEdits()) return;
    __rrRefreshInFlight = true;
    try {
      await refreshFn(true);
    } finally {
      __rrRefreshInFlight = false;
    }
  }, intervalMs);
}

window.__rrCanAutoRefresh = () => !document.querySelector(".modal-overlay:not(.hidden)");

document.addEventListener("DOMContentLoaded", () => {
  wireShellControls();
  const statusEl = document.getElementById("apiStatus");
  if (statusEl) {
    checkApiHealth().then((h) => {
      statusEl.textContent = h.ok ? "API Online" : "API Offline";
      statusEl.className = "status-pill " + (h.ok ? "ok" : "err");
    });
  }
});
