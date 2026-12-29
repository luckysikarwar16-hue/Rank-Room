async function handleLoginSubmit(event) {
  event.preventDefault();
  const btn = document.getElementById("loginBtn");
  const errEl = document.getElementById("loginError");
  const username = document.getElementById("loginUsername").value.trim();
  const password = document.getElementById("loginPassword").value;

  errEl.classList.add("hidden");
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
      workspaces: data.workspaces || []
    };
    setSession(session);
    redirectToRoleDashboard(session.role);
  } catch (err) {
    errEl.textContent = err.message || "Invalid credentials";
    errEl.classList.remove("hidden");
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
    const current = getSession() || {};
    const updated = {
      ...current,
      role: data.activeRole || role,
      activeInstituteId: data.activeInstituteId ?? null
    };
    setSession(updated);
    redirectToRoleDashboard(updated.role);
  } catch (err) {
    if (document.getElementById("bannerBox")) { showBanner("bannerBox", err.message || "Could not switch workspace", "err"); } else { alert(err.message || "Could not switch workspace"); }
  }
}

async function logoutUser() {
  try {
    await apiFetch("/auth/logout", { method: "POST" });
  } catch {
    // ignore network error on logout
  } finally {
    clearSession();
    window.location.href = window.location.pathname.includes("/dashboards/") ? "../index.html" : "index.html";
  }
}
