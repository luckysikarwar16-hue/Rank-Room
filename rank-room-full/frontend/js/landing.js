/* Landing page behaviour (loaded only on index.html): login/forgot/reset panels, language toggle. */
(function () {
  const I18N = {
    en: {
      navFeatures: "Features",
      navRoles: "Roles",
      navHow: "How it works",
      signInBtn: 'Sign In <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>',
      heroEyebrow: "RANK ROOM · MULTI-INSTITUTE WORKSPACE",
      heroTitle: 'Run your coaching.<br /><span>Track every rank.</span>',
      heroDesc: "One simple, secure portal for coaching owners, teachers, parents, and students—built to keep batches, ranks, notices, and fees effortless.",
      heroPrimaryBtn: 'Login to Workspace <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>',
      heroSecondaryBtn: "View Role Dashboards",
      featuresHeading: "Built for everyday coaching operations",
      featuresSub: "Simple enough for rural & small coaching centers, structured for multi-branch growth.",
      rolesHeading: "Dedicated screen for every role",
      rolesSub: "Every user lands on a clean, dedicated dashboard tailored to their role.",
      howHeading: "Three steps to go live",
      howSub: "Set up your institute, add your team and students, and start tracking ranks and fees right away."
    },
    hi: {
      navFeatures: "विशेषताएँ",
      navRoles: "भूमिकाएँ",
      navHow: "कैसे काम करता है",
      signInBtn: 'साइन इन <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>',
      heroEyebrow: "रैंक रूम · मल्टी-इंस्टीट्यूट वर्कस्पेस",
      heroTitle: 'कोचिंग चलाएं।<br /><span>हर रैंक ट्रैक करें।</span>',
      heroDesc: "कोचिंग ओनर, टीचर, पैरेंट और स्टूडेंट के लिए एक आसान और सुरक्षित पोर्टल—बैच, रैंक, नोटिस और फीस सब एक ही जगह।",
      heroPrimaryBtn: 'वर्कस्पेस में लॉगिन करें <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>',
      heroSecondaryBtn: "रोल डैशबोर्ड देखें",
      featuresHeading: "रोज़मर्रा की कोचिंग के लिए बना",
      featuresSub: "छोटे कोचिंग सेंटर के लिए आसान और मल्टी-ब्रांच ग्रोथ के लिए व्यवस्थित।",
      rolesHeading: "हर भूमिका के लिए अलग स्क्रीन",
      rolesSub: "लॉगिन के बाद हर रोल अपने समर्पित डैशबोर्ड पर पहुँचता है।",
      howHeading: "शुरू करने के तीन आसान कदम",
      howSub: "अपना इंस्टीट्यूट सेटअप करें, टीम व छात्र जोड़ें और तुरंत रैंक व फीस ट्रैक करना शुरू करें।"
    }
  };
  const LANG_KEY = "rank_room_lang_v1";
  let lang = "en";
  try { const saved = localStorage.getItem(LANG_KEY); if (saved === "hi" || saved === "en") lang = saved; } catch { /* ignore */ }

  function applyLang() {
    const dict = I18N[lang];
    document.documentElement.lang = lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (dict[key] !== undefined) el.innerHTML = dict[key];
    });
    const btn = document.getElementById("langBtn");
    if (btn) btn.textContent = lang === "en" ? "हिंदी / EN" : "EN / हिंदी";
  }

  function showLoginError(msg) {
    const el = document.getElementById("loginError");
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("hidden", !msg);
  }
  function showSmall(elId, msg, isError) {
    const el = document.getElementById(elId);
    if (!el) return;
    el.textContent = msg || "";
    el.classList.toggle("hidden", !msg);
    el.className = (isError ? "alert-error" : "alert-ok") + (msg ? "" : " hidden");
  }

  function showHome() {
    document.getElementById("loginPage").classList.add("hidden");
    document.getElementById("landingPage").classList.remove("hidden");
  }

  function openLogin() {
    document.getElementById("landingPage").classList.add("hidden");
    document.getElementById("loginPage").classList.remove("hidden");
    showLoginError("");
    const u = document.getElementById("loginUsername");
    if (u) u.focus();
  }

  function setPasswordVisible(visible) {
    const inp = document.getElementById("loginPassword");
    const icon = document.getElementById("eyeIcon");
    const btn = document.getElementById("togglePassBtn");
    if (!inp || !icon) return;
    inp.type = visible ? "text" : "password";
    icon.className = visible ? "fa-regular fa-eye-slash" : "fa-regular fa-eye";
    if (btn) btn.setAttribute("aria-pressed", visible ? "true" : "false");
  }

  document.addEventListener("DOMContentLoaded", () => {
    applyLang();

    // Existing session -> role dashboard
    const session = getSession();
    if (session && session.token && session.role) {
      redirectToRoleDashboard(session.role);
      return;
    }

    const homeLogo = document.getElementById("homeLogo");
    if (homeLogo) homeLogo.addEventListener("click", (e) => { e.preventDefault(); showHome(); });
    document.querySelectorAll("[data-open-login]").forEach((b) => b.addEventListener("click", openLogin));
    const backBtn = document.getElementById("backHomeBtn");
    if (backBtn) backBtn.addEventListener("click", showHome);
    const langBtn = document.getElementById("langBtn");
    if (langBtn) langBtn.addEventListener("click", () => {
      lang = lang === "en" ? "hi" : "en";
      try { localStorage.setItem(LANG_KEY, lang); } catch { /* ignore */ }
      applyLang();
    });

    const toggleBtn = document.getElementById("togglePassBtn");
    if (toggleBtn) toggleBtn.addEventListener("click", () => {
      setPasswordVisible(document.getElementById("loginPassword").type === "password");
    });

    const loginForm = document.getElementById("loginForm");
    const forgotForm = document.getElementById("forgotForm");
    const resetForm = document.getElementById("resetForm");
    const showForgotBtn = document.getElementById("showForgotBtn");
    const showResetBtn = document.getElementById("showResetBtn");

    if (showForgotBtn) showForgotBtn.addEventListener("click", () => {
      const open = forgotForm.classList.contains("hidden");
      forgotForm.classList.toggle("hidden", !open);
      resetForm.classList.add("hidden");
      showSmall("forgotMsg", "", false);
      showSmall("forgotError", "", true);
      if (open) {
        const fu = document.getElementById("forgotUsername");
        fu.value = document.getElementById("loginUsername").value.trim();
        fu.focus();
      }
      showForgotBtn.textContent = open ? "Hide password reset" : "Forgot password?";
    });

    if (showResetBtn) showResetBtn.addEventListener("click", () => {
      resetForm.classList.remove("hidden");
      const ru = document.getElementById("resetUsername");
      if (!ru.value) ru.value = document.getElementById("forgotUsername").value.trim() || document.getElementById("loginUsername").value.trim();
      showSmall("resetError", "", true);
      showSmall("resetMsg", "", false);
      document.getElementById("resetToken").focus();
    });

    if (forgotForm) forgotForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      showSmall("forgotError", "", true);
      showSmall("forgotMsg", "", false);
      const username = document.getElementById("forgotUsername").value.trim();
      if (!username) return showSmall("forgotError", "Enter your username.", true);
      const btn = document.getElementById("forgotBtn");
      btn.disabled = true;
      try {
        const data = await apiFetch("/auth/forgot-password", { method: "POST", body: JSON.stringify({ username }) });
        let msg = data.message || "If the account exists, password reset instructions have been issued.";
        if (data.devToken) {
          // Development convenience: the API returns the token only when not in production
          // (or when EXPOSE_RESET_TOKEN=true is set explicitly for testing).
          msg += " Development mode: a reset token has been filled in below.";
          document.getElementById("resetUsername").value = username;
          document.getElementById("resetToken").value = data.devToken;
          resetForm.classList.remove("hidden");
        }
        showSmall("forgotMsg", msg, false);
      } catch (err) {
        showSmall("forgotError", err.message || "Could not request a password reset.", true);
      } finally {
        btn.disabled = false;
      }
    });

    if (resetForm) resetForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      showSmall("resetError", "", true);
      showSmall("resetMsg", "", false);
      const username = document.getElementById("resetUsername").value.trim();
      const token = document.getElementById("resetToken").value.trim();
      const newPassword = document.getElementById("resetPassword").value;
      const confirm = document.getElementById("resetPassword2").value;
      if (!username || !token) return showSmall("resetError", "Username and reset token are required.", true);
      if (newPassword.length < 10) return showSmall("resetError", "New password must be at least 10 characters.", true);
      if (newPassword !== confirm) return showSmall("resetError", "New password and confirmation do not match.", true);
      const btn = document.getElementById("resetBtn");
      btn.disabled = true;
      try {
        await apiFetch("/auth/reset-password", { method: "POST", body: JSON.stringify({ username, token, newPassword }) });
        resetForm.reset();
        resetForm.classList.add("hidden");
        forgotForm.classList.add("hidden");
        document.getElementById("loginUsername").value = username;
        document.getElementById("loginPassword").value = "";
        showLoginError("");
        showSmall("forgotMsg", "", false);
        showBanner("loginError", "Password updated. Sign in with your new password.", "ok");
        document.getElementById("loginPassword").focus();
      } catch (err) {
        showSmall("resetError", err.message || "Could not reset password.", true);
      } finally {
        btn.disabled = false;
      }
    });
  });
})();
