const API_BASE = window.RANK_ROOM_API_BASE || "http://localhost:3000/api";
const SESSION_KEY = "rank_room_session_v1";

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

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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
  return window.location.pathname.includes("/dashboards/")
    ? target.replace(/^dashboards\//, "")
    : target;
}

function redirectToRoleDashboard(role) {
  window.location.href = roleDashboardPath(role);
}

function requireRole(allowedRoles) {
  const session = getSession();
  if (!session || !session.token) {
    window.location.href = window.location.pathname.includes("/dashboards/") ? "../index.html" : "index.html";
    return null;
  }
  if (Array.isArray(allowedRoles) && allowedRoles.length && !allowedRoles.includes(session.role)) {
    redirectToRoleDashboard(session.role);
    return null;
  }
  return session;
}

async function apiFetch(path, options = {}) {
  const session = getSession();
  const headers = Object.assign(
    { "Content-Type": "application/json" },
    options.headers || {}
  );
  if (session && session.token) {
    headers["x-session-token"] = session.token;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs || 12000);

  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers,
      signal: controller.signal
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && path !== "/auth/login") {
        clearSession();
        window.location.href = window.location.pathname.includes("/dashboards/") ? "../index.html" : "index.html";
      }
      const err = new Error(data.error || data.message || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error("Request timed out. Please try again.");
    }
    if (err instanceof TypeError && !err.status) {
      throw new Error("Unable to connect right now. Please check your internet connection and try again.");
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function checkApiHealth() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`${API_BASE}/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, db: false };
    const data = await res.json().catch(() => ({}));
    return { ok: data.status === "ok", db: Boolean(data.db) };
  } catch {
    return { ok: false, db: false };
  }
}

async function renderApiStatusPill(elementId) {
  const el = document.getElementById(elementId);
  if (!el) return;
  const health = await checkApiHealth();
  if (health.ok && health.db) {
    el.className = "status-pill ok";
    el.textContent = "Online";
  } else if (health.ok) {
    el.className = "status-pill err";
    el.textContent = "Reconnecting...";
  } else {
    el.className = "status-pill err";
    el.textContent = "Offline";
  }
}

function showBanner(elementId, message, type = "ok") {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.textContent = message;
  el.className = type === "ok" ? "alert-ok" : "alert-error";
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

function formatDate(val) {
  if (!val) return "-";
  const s = String(val);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function toggleSidebar() {
  const sb = document.getElementById("sidebar");
  if (sb) sb.classList.toggle("open");
}

function renderWorkspaceShell(session, activeTab, tabs, onTabChange) {
  const userEl = document.getElementById("sidebarUser");
  const roleEl = document.getElementById("sidebarRole");
  const avatarEl = document.getElementById("sidebarAvatar");
  if (userEl) userEl.textContent = session.fullName || session.username || "User";
  const roleMap = { SUPER_ADMIN: "Super Admin", OWNER: "Institute Owner", TEACHER: "Teacher", PARENT: "Parent", STUDENT: "Student" };
  if (roleEl) roleEl.textContent = roleMap[session.role] || session.role;
  if (avatarEl) avatarEl.textContent = (session.fullName || session.username || "RR").slice(0, 2).toUpperCase();

  const nav = document.getElementById("sidebarNav");
  if (nav) {
    nav.innerHTML = tabs.map(t => `
      <button type="button" class="sidebar-link ${t.id === activeTab ? "active" : ""}" data-tab="${escapeHtml(t.id)}">
        <i class="fa-solid ${escapeHtml(t.icon || "fa-layer-group")}"></i>
        <span>${escapeHtml(t.label)}</span>
      </button>
    `).join("");
    nav.querySelectorAll("button").forEach(btn => {
      btn.addEventListener("click", () => {
        clearBanner("bannerBox");
        onTabChange(btn.dataset.tab);
        const sb = document.getElementById("sidebar");
        if (sb) sb.classList.remove("open");
      });
    });
  }

  const wsSelect = document.getElementById("workspaceSelect");
  if (wsSelect && Array.isArray(session.workspaces)) {
    const activeInst = session.activeInstituteId ?? null;
    wsSelect.innerHTML = session.workspaces.map(w => {
      const wInst = w.instituteId ?? null;
      const val = `${wInst ?? ""}:${w.role}`;
      const selected = wInst === activeInst && w.role === session.role;
      return `
        <option value="${escapeHtml(val)}" ${selected ? "selected" : ""}>
          ${escapeHtml(w.instituteName || wInst || "Workspace")} (${escapeHtml(roleMap[w.role] || w.role)})
        </option>
      `;
    }).join("");
    wsSelect.onchange = async () => {
      const raw = wsSelect.value;
      const sepIdx = raw.lastIndexOf(":");
      const instPart = sepIdx >= 0 ? raw.slice(0, sepIdx) : "";
      const rolePart = sepIdx >= 0 ? raw.slice(sepIdx + 1) : raw;
      await switchWorkspace(instPart || null, rolePart);
    };
  }
}

function startLiveAutoRefresh(refreshFn, intervalMs = 10000, shouldPause = null) {
  let busy = false;
  return setInterval(async () => {
    if (busy || document.hidden) return;
    const tag = (document.activeElement && document.activeElement.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (typeof shouldPause === "function" && shouldPause()) return;
    busy = true;
    try {
      await refreshFn(true);
    } finally {
      busy = false;
    }
  }, intervalMs);
}
