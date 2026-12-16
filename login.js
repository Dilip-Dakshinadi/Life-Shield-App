(() => {
  "use strict";

  const GMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@gmail\.com$/i;

  function showFeedback(message, type = "error", duplicateGmail = null) {
    const banner = document.getElementById("authFeedbackBanner");
    const textEl = document.getElementById("authFeedbackText");
    const switchBtn = document.getElementById("btnSwitchToLogin");
    if (!banner || !textEl) return;

    banner.className = `auth-feedback ${type}`;
    textEl.textContent = message;

    if (duplicateGmail && switchBtn) {
      switchBtn.classList.remove("hidden");
      switchBtn.dataset.gmail = duplicateGmail;
    } else if (switchBtn) {
      switchBtn.classList.add("hidden");
    }
  }

  function hideFeedback() {
    const banner = document.getElementById("authFeedbackBanner");
    const switchBtn = document.getElementById("btnSwitchToLogin");
    if (banner) banner.classList.add("hidden");
    if (switchBtn) switchBtn.classList.add("hidden");
  }

  function switchTab(mode) {
    const tabReg = document.getElementById("tabRegister");
    const tabLogin = document.getElementById("tabLogin");
    const regForm = document.getElementById("registerForm");
    const loginForm = document.getElementById("loginForm");

    const isReg = mode === "register";
    tabReg?.classList.toggle("active", isReg);
    tabLogin?.classList.toggle("active", !isReg);
    tabReg?.setAttribute("aria-selected", String(isReg));
    tabLogin?.setAttribute("aria-selected", String(!isReg));
    regForm?.classList.toggle("hidden", !isReg);
    loginForm?.classList.toggle("hidden", isReg);
    hideFeedback();
  }

  async function postAuth(url, payload) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  function saveSessionAndEnter(authData) {
    try {
      localStorage.removeItem("ls_contacts");
      localStorage.removeItem("ls_activities");
      if (authData.token) localStorage.setItem("ls_auth_token", authData.token);
      if (authData.user) localStorage.setItem("ls_user", JSON.stringify(authData.user));
      localStorage.setItem("ls_start_guide", "1");
    } catch {
      // Ignore storage errors
    }
    setTimeout(() => {
      window.location.href = "index.html";
    }, 650);
  }

  function bindAuthEvents() {
    document.getElementById("tabRegister")?.addEventListener("click", () => switchTab("register"));
    document.getElementById("tabLogin")?.addEventListener("click", () => switchTab("login"));

    document.getElementById("btnSwitchToLogin")?.addEventListener("click", (e) => {
      const gmail = e.currentTarget.dataset.gmail || "";
      switchTab("login");
      const loginGmail = document.getElementById("loginGmail");
      if (loginGmail && gmail) loginGmail.value = gmail;
    });

    document.getElementById("registerForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      hideFeedback();

      const firstName = document.getElementById("regFirstName").value.trim();
      const lastName = document.getElementById("regLastName").value.trim();
      const phone = document.getElementById("regPhone").value.trim();
      const gmail = document.getElementById("regGmail").value.trim().toLowerCase();

      if (!firstName || !lastName) {
        showFeedback("Please enter both your first name and last name.");
        return;
      }
      if (!phone || phone.replace(/\D/g, "").length < 10) {
        showFeedback("Please enter a valid 10-digit or +91 Indian phone number.");
        return;
      }
      if (!GMAIL_REGEX.test(gmail)) {
        showFeedback("Please enter a valid Gmail address ending with @gmail.com.");
        return;
      }

      try {
        const { ok, status, data } = await postAuth("/api/auth/register", {
          first_name: firstName,
          last_name: lastName,
          phone,
          gmail
        });

        if (!ok) {
          const isDup = status === 409 || data.code === "DUPLICATE_GMAIL";
          showFeedback(
            data.error || "Unable to create account with this Gmail.",
            "error",
            isDup ? gmail : null
          );
          return;
        }

        showFeedback(`Welcome ${firstName} ${lastName}! Account created. Opening Life Shield...`, "success");
        saveSessionAndEnter(data);
      } catch {
        showFeedback("Cannot reach Python backend. Make sure server.py is running.");
      }
    });

    document.getElementById("loginForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      hideFeedback();

      const gmail = document.getElementById("loginGmail").value.trim().toLowerCase();
      const phone = document.getElementById("loginPhone").value.trim();

      if (!GMAIL_REGEX.test(gmail)) {
        showFeedback("Please enter your registered @gmail.com address.");
        return;
      }
      if (!phone) {
        showFeedback("Please enter your registered phone number.");
        return;
      }

      try {
        const { ok, data } = await postAuth("/api/auth/login", { gmail, phone });
        if (!ok) {
          showFeedback(data.error || "Invalid Gmail or phone number.");
          return;
        }

        const name = `${data.user.first_name} ${data.user.last_name}`.trim();
        showFeedback(`Signed in as ${name}! Redirecting to Life Shield...`, "success");
        saveSessionAndEnter(data);
      } catch {
        showFeedback("Cannot reach Python backend. Make sure server.py is running.");
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("sw.js", { scope: "/" }).catch(() => {});
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "login") {
      switchTab("login");
    }
    bindAuthEvents();
  });
})();
