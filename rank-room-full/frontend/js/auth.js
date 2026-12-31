/* Authentication actions shared by the landing page and dashboards. */
async function handleLoginSubmit(event) {
  event.preventDefault();
  const btn = document.getElementById("loginBtn");
  const errEl = document.getElementById("loginError");
  const username = document.getElementById("loginUsername").value.trim();
  const password = document.getElementById("loginPassword").value;

  errEl.className = "alert-error hidden";
  btn.disabled = true;
  btn.textContent = "Signing in...";

  try {
    const data = await apiFetch("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password })
    });
    const session = {
      token: data.token,
      userId: data.user?.id,
      username: data.user?.username || username,
      fullName: data.user?.fullName || username,
      role: data.activeRole || data.user?.role,
      activeInstituteId: data.activeInstituteId ?? null,
      mustChangePassword: Boolean(data.mustChangePassword),
      workspaces: data.workspaces || []
    };
    setSession(session);
    redirectToRoleDashboard(session.role);
  } catch (err) {
    errEl.textContent = err.message || "Invalid username or password";
    errEl.className = "alert-error";
  } finally {
    btn.disabled = false;
    btn.textContent = "Sign In";
  }
}

async function switchWorkspace(instituteId, role) {
  try {
    const normalizedInst = instituteId || null;
    const data = await apiFetch("/auth/switch-workspace", {
      method: "POST",
      body: JSON.stringify({ instituteId: normalizedInst, role })
    });
    // A5: the server rotates the session token on workspace switch; store the new token
    // immediately so subsequent requests authenticate with the new scope.
    const current = getSession() || {};
    let merged = {
      ...current,
      token: data.token || current.token,
      role: data.activeRole || role,
      activeInstituteId: data.activeInstituteId ?? null
    };
    setSession(merged);
    try {
      const me = await apiFetch("/auth/me", { method: "GET" });
      merged = {
        ...merged,
        userId: me.user?.id || merged.userId,
        username: me.user?.username || merged.username,
        fullName: me.user?.fullName || merged.fullName,
        role: me.activeRole || merged.role,
        activeInstituteId: me.activeInstituteId ?? merged.activeInstituteId,
        mustChangePassword: Boolean(me.mustChangePassword),
        workspaces: Array.isArray(me.workspaces) ? me.workspaces : (merged.workspaces || [])
      };
      setSession(merged);
    } catch {
      // keep local merged session
    }
    redirectToRoleDashboard(merged.role);
  } catch (err) {
    if (document.getElementById("bannerBox")) {
      showBanner("bannerBox", err.message || "Could not switch workspace", "err");
    } else {
      window.alert(err.message || "Could not switch workspace");
    }
    throw err;
  }
}

async function logoutUser() {
  broadcastLogout();
  try {
    await apiFetch("/auth/logout", { method: "POST" });
  } catch {
    // ignore network errors on logout; local session is cleared regardless
  } finally {
    goToLogin();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const loginForm = document.getElementById("loginForm");
  if (loginForm) loginForm.addEventListener("submit", handleLoginSubmit);
});
