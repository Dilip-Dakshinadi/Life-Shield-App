(() => {
  "use strict";

  // India Region City Presets (Default matches image: 16.5062° N, 80.6480° E - Vijayawada, AP)
  const INDIA_CITIES = {
    vijayawada: {
      name: "Vijayawada, AP",
      lat: 16.5062,
      lng: 80.648,
      roads: ["MG Road", "NH-16 Bypass", "Benz Circle", "Eluru Rd", "Bandar Rd"],
      landmark: "Prakasam Barrage / Benz Circle"
    },
    bengaluru: {
      name: "Bengaluru, KA",
      lat: 12.9716,
      lng: 77.5946,
      roads: ["MG Road", "Outer Ring Rd", "100 Ft Rd", "Hosur Rd", "Brigade Rd"],
      landmark: "Cubbon Park / Indiranagar"
    },
    hyderabad: {
      name: "Hyderabad, TS",
      lat: 17.385,
      lng: 78.4867,
      roads: ["PVNR Expy", "HITEC Main Rd", "Banjara Hills", "Necklace Rd", "NH-65"],
      landmark: "Hussain Sagar / Madhapur"
    },
    chennai: {
      name: "Chennai, TN",
      lat: 13.0827,
      lng: 80.2707,
      roads: ["Anna Salai", "OMR IT Corrd", "ECR Highway", "Poonamallee High", "Cathedral Rd"],
      landmark: "Marina Coast / Guindy"
    },
    mumbai: {
      name: "Mumbai, MH",
      lat: 19.076,
      lng: 72.8777,
      roads: ["Western Expy", "Bandra-Worli Sea Link", "SV Road", "LBS Marg", "Marine Dr"],
      landmark: "BKC / Worli Sea Face"
    },
    delhi: {
      name: "New Delhi, DL",
      lat: 28.6139,
      lng: 77.209,
      roads: ["Janpath Rd", "Ring Road", "NH-48", "Barakhamba Rd", "Outer Ring Rd"],
      landmark: "India Gate / Connaught Place"
    }
  };

  const DEFAULT_PROFILE = {
    full_name: "Arjun Kumar",
    phone: "+91 98480 12345",
    city_label: "Vijayawada, AP",
    city_key: "vijayawada",
    blood_group: "O+ Positive",
    vehicle_reg: "AP 16 EV 4421",
    abha_id: "91-4820-XXXX-71",
    allergies: "None Reported",
    ai_detection: true,
    audio_alert: true,
    erss_auto: true,
    language: "en"
  };

  const DEFAULT_CONTACTS = [];

  // State
  const state = {
    backendConnected: false,
    lang: localStorage.getItem("ls_lang") || "en",
    cityKey: localStorage.getItem("ls_city") || "vijayawada",
    coords: { lat: 16.5062, lng: 80.648, label: "Vijayawada, AP", accuracyM: null, source: "preset" },
    liveTracking: true,
    gpsWatchId: null,
    activeAlertId: null,
    sosTimer: null,
    sosRemaining: 15,
    emergencyTimer: null,
    emergencyRemaining: 10,
    emergencyDispatched: false,
    sosSingleLock: false,
    sirenMuted: false,
    simulateOffline: false,
    currentAlertMeta: null,
    lastDispatchedMessage: "",
    voiceListening: false,
    recognition: null,
    mapZoom: 1,
    mapPan: { x: 0, y: 0 },
    mapAnimPhase: 0,
    profile: { ...DEFAULT_PROFILE },
    contacts: loadJSON("ls_contacts", DEFAULT_CONTACTS),
    activities: loadJSON("ls_activities", [
      { title: "Life Shield Guardian Activated (India IST)", time: formatIST(new Date()), danger: false }
    ])
  };

  if (INDIA_CITIES[state.cityKey]) {
    const c = INDIA_CITIES[state.cityKey];
    state.coords = { lat: c.lat, lng: c.lng, label: c.name, accuracyM: null, source: "preset" };
  }

  // ===================================================
  // WEB AUDIO SOUND SYSTEM (Countdown Beeps + Siren + Safe Chime)
  // ===================================================
  const SoundSystem = {
    ctx: null,
    sirenTimer: null,
    sirenHigh: true,

    ensureContext() {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    },

    isAudioEnabled() {
      const toggle = document.getElementById("toggleAudioAlert");
      return !toggle || toggle.checked;
    },

    playTone(freq, duration = 0.14, type = "triangle", volume = 0.14, delaySec = 0) {
      if (!this.isAudioEnabled()) return;
      const ctx = this.ensureContext();
      if (!ctx) return;
      try {
        const start = ctx.currentTime + delaySec;
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        osc.type = type;
        osc.frequency.setValueAtTime(freq, start);

        filter.type = "lowpass";
        filter.frequency.setValueAtTime(2400, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(volume, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);

        osc.start(start);
        osc.stop(start + duration + 0.02);
      } catch {
        // Ignore audio errors when blocked
      }
    },

    playCountdownBeep(urgent = false) {
      if (!this.isAudioEnabled()) return;
      if (urgent) {
        this.playTone(980, 0.11, "triangle", 0.18, 0);
        this.playTone(1180, 0.11, "triangle", 0.18, 0.14);
      } else {
        this.playTone(740, 0.09, "sine", 0.11, 0);
      }
    },

    startEmergencySiren() {
      this.stopEmergencySiren();
      if (!this.isAudioEnabled() || state.sirenMuted) return;
      this.sirenHigh = true;
      const tick = () => {
        if (!this.isAudioEnabled() || state.sirenMuted) return;
        const freq = this.sirenHigh ? 880 : 660;
        this.playTone(freq, 0.36, "triangle", 0.18, 0);
        this.sirenHigh = !this.sirenHigh;
      };
      tick();
      this.sirenTimer = setInterval(tick, 420);
    },

    stopEmergencySiren() {
      if (this.sirenTimer) {
        clearInterval(this.sirenTimer);
        this.sirenTimer = null;
      }
    },

    playSafeChime() {
      if (!this.isAudioEnabled()) return;
      this.playTone(523.25, 0.13, "sine", 0.12, 0);
      this.playTone(659.25, 0.13, "sine", 0.12, 0.12);
      this.playTone(783.99, 0.24, "sine", 0.14, 0.24);
    },

    playTestSequence() {
      this.playTone(780, 0.12, "triangle", 0.16, 0);
      this.playTone(980, 0.14, "triangle", 0.18, 0.16);
      this.playTone(660, 0.18, "triangle", 0.16, 0.34);
    }
  };

  // Unlock AudioContext cleanly on first user interaction
  ["pointerdown", "keydown"].forEach((evt) => {
    window.addEventListener(evt, () => SoundSystem.ensureContext(), { once: true, passive: true });
  });

  // ===================================================
  // PYTHON BACKEND API CLIENT
  // ===================================================
  async function apiRequest(path, options = {}) {
    const token = localStorage.getItem("ls_auth_token") || "";
    const headers = { "Content-Type": "application/json" };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(path, {
      ...options,
      headers: { ...headers, ...(options.headers || {}) }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async function hydrateFromBackend() {
    try {
      const data = await apiRequest("/api/bootstrap");
      state.backendConnected = true;

      if (data.authenticated && data.user) {
        localStorage.setItem("ls_user", JSON.stringify(data.user));
      } else if (!data.authenticated && localStorage.getItem("ls_auth_token")) {
        localStorage.removeItem("ls_auth_token");
        localStorage.removeItem("ls_user");
      }

      if (data.profile) {
        state.profile = { ...DEFAULT_PROFILE, ...data.profile };
        state.lang = state.profile.language || state.lang;
        state.cityKey = state.profile.city_key || state.cityKey;
        applyProfileToUI(state.profile);
      }

      if (Array.isArray(data.contacts)) {
        state.contacts = data.contacts;
        saveJSON("ls_contacts", state.contacts);
      }

      if (data.location) {
        state.coords = {
          lat: data.location.lat,
          lng: data.location.lng,
          label: data.location.city_label,
          accuracyM: data.location.accuracy_m ?? null,
          source: data.location.source || "preset"
        };
        state.liveTracking = Boolean(data.location.live_tracking);
      }

      if (Array.isArray(data.activities)) {
        state.activities = data.activities;
        saveJSON("ls_activities", state.activities);
      }

      if (data.active_alert) {
        state.activeAlertId = data.active_alert.id;
      }

      const badge = document.getElementById("backendStatusBadge");
      const statusText = document.getElementById("activityStatusText");
      if (badge) badge.textContent = "PYTHON API";
      if (statusText) statusText.textContent = "Connected to Python SQLite (India IST)";

      applyLanguage(state.lang, false);
      const citySelect = document.getElementById("indiaCitySelect");
      if (citySelect && INDIA_CITIES[state.cityKey]) {
        citySelect.value = state.cityKey;
      }
      updateLocationUI();
      renderContacts();
      renderActivities();
    } catch {
      state.backendConnected = false;
      const badge = document.getElementById("backendStatusBadge");
      if (badge) badge.textContent = "OFFLINE MODE";
    }
  }

  function computeInitials(name) {
    const parts = String(name || "LS").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "LS";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function applyProfileToUI(profile) {
    const avatarEl = document.getElementById("profileAvatarCircle");
    const nameEl = document.getElementById("profileNameDisplay");
    const phoneCityEl = document.getElementById("profilePhoneCityDisplay");
    const gmailEl = document.getElementById("profileGmailDisplay");
    const bloodEl = document.getElementById("medBloodGroup");
    const vehicleEl = document.getElementById("medVehicleReg");
    const abhaEl = document.getElementById("medAbhaId");
    const allergyEl = document.getElementById("medAllergies");
    const aiToggle = document.getElementById("toggleAiDetection");
    const audioToggle = document.getElementById("toggleAudioAlert");
    const erssToggle = document.getElementById("toggleErssAuto");

    if (avatarEl) avatarEl.textContent = computeInitials(profile.full_name);
    if (nameEl) nameEl.textContent = profile.full_name;
    if (phoneCityEl) phoneCityEl.textContent = `${profile.phone} · ${profile.city_label}`;
    if (gmailEl) gmailEl.textContent = profile.gmail || "arjun.kumar@gmail.com";
    if (bloodEl) bloodEl.textContent = profile.blood_group;
    if (vehicleEl) vehicleEl.textContent = profile.vehicle_reg;
    if (abhaEl) abhaEl.textContent = profile.abha_id;
    if (allergyEl) allergyEl.textContent = profile.allergies;
    if (aiToggle) aiToggle.checked = Boolean(profile.ai_detection);
    if (audioToggle) audioToggle.checked = Boolean(profile.audio_alert);
    if (erssToggle) erssToggle.checked = Boolean(profile.erss_auto);
  }

  async function refreshActivitiesFromServer() {
    if (!state.backendConnected) return;
    try {
      const data = await apiRequest("/api/activities");
      if (Array.isArray(data.activities)) {
        state.activities = data.activities;
        saveJSON("ls_activities", state.activities);
        renderActivities();
      }
    } catch {
      // Keep local list on transient error
    }
  }

  // Helpers
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore storage errors
    }
  }

  function formatCoords(lat, lng, decimals = 4) {
    const ns = lat >= 0 ? "N" : "S";
    const ew = lng >= 0 ? "E" : "W";
    return `${Math.abs(lat).toFixed(decimals)}° ${ns}, ${Math.abs(lng).toFixed(decimals)}° ${ew}`;
  }

  function buildMapsUrl(lat, lng) {
    return `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
  }

  function buildWhatsAppUrl(phone, text) {
    const digits = String(phone || "").replace(/\D/g, "");
    const normalized = digits.length === 10 ? `91${digits}` : digits;
    if (normalized.length < 10) return null;
    return `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`;
  }

  function buildSmsUri(phone, text) {
    return `sms:${phone}?body=${encodeURIComponent(text)}`;
  }

  function isInternetAvailable() {
    return Boolean(navigator.onLine) && !state.simulateOffline;
  }

  function getEmergencyBanner(alertType = "sos") {
    const t = String(alertType || "sos").toLowerCase();
    if (t === "accident") {
      return { typeLabel: "ACCIDENT EMERGENCY", banner: "🚨⚠️🆘 DANGER - ACCIDENT EMERGENCY" };
    }
    if (t === "voice") {
      return { typeLabel: "VOICE DISTRESS SOS", banner: "🚨🆘⚠️ DANGER - VOICE DISTRESS SOS" };
    }
    return { typeLabel: "SOS EMERGENCY", banner: "🚨🆘⚠️ DANGER - SOS EMERGENCY" };
  }

  function buildLocalEmergencyMessage(headline, erssTicket = "PENDING", alertType = "sos") {
    const prof = state.profile || DEFAULT_PROFILE;
    const coordStr = formatCoords(state.coords.lat, state.coords.lng, 5);
    const mapsUrl = buildMapsUrl(state.coords.lat, state.coords.lng);
    const accNote = state.coords.accuracyM != null ? ` (±${Math.round(state.coords.accuracyM)}m GPS)` : "";
    const online = isInternetAvailable();
    const { typeLabel, banner } = getEmergencyBanner(alertType);
    const channelTag = online
      ? "Channel: WhatsApp + SMS (Online)"
      : "📵 NO INTERNET - OFFLINE SMS ALERT";

    return (
      `${banner} (Life Shield India) ⚠️🆘🚨 | ` +
      `Emergency Type: ${typeLabel} (${headline}) for ${prof.full_name} ` +
      `(Reg. Phone: ${prof.phone}). 📍 Location: ${state.coords.label} [${coordStr}]${accNote} ` +
      `- Live Map: ${mapsUrl} | Time: ${formatIST(new Date())} | ` +
      `Medical ID: Blood ${prof.blood_group}, Vehicle ${prof.vehicle_reg}, ` +
      `Allergies: ${prof.allergies} | ERSS 112 Ref: ${erssTicket} | ${channelTag}.`
    );
  }

  function formatIST(date) {
    try {
      const dateStr = new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        year: "numeric"
      }).format(date);
      const timeStr = new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
      }).format(date);
      return `${dateStr}, ${timeStr.toUpperCase()} IST`;
    } catch {
      return date.toLocaleString();
    }
  }

  function formatISTClock(date) {
    try {
      return new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        hour: "numeric",
        minute: "2-digit",
        hour12: false
      }).format(date);
    } catch {
      return "9:41";
    }
  }

  let toastTimer = null;
  function showToast(message) {
    const el = document.getElementById("appToast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3400);
  }

  function addActivity(title, danger = false, syncToServer = false) {
    state.activities.unshift({
      title,
      time: formatIST(new Date()),
      danger
    });
    if (state.activities.length > 25) state.activities.pop();
    saveJSON("ls_activities", state.activities);
    renderActivities();

    if (syncToServer && state.backendConnected) {
      apiRequest("/api/activities", {
        method: "POST",
        body: JSON.stringify({ title, danger })
      })
        .then(refreshActivitiesFromServer)
        .catch(() => {});
    }
  }

  // Screen Navigation
  function showScreen(screenName) {
    document.querySelectorAll(".app-screen").forEach((s) => {
      s.classList.toggle("active", s.id === `screen-${screenName}`);
    });

    const tabMap = {
      home: "home",
      tracking: "home",
      emergency: "alerts",
      alerts: "alerts",
      activity: "activity",
      profile: "profile"
    };
    const activeTab = tabMap[screenName] || "home";
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.screen === activeTab);
    });

    if (screenName === "tracking") {
      updateTrackingUI();
      drawIndiaMap();
    }

    if (typeof GuideController !== "undefined") {
      GuideController.onScreenChange(screenName);
    }
  }

  // Translation Engine
  function applyLanguage(langCode, persistToBackend = true) {
    const dict = window.LIFESHIELD_TRANSLATIONS[langCode] || window.LIFESHIELD_TRANSLATIONS.en;
    state.lang = langCode;
    localStorage.setItem("ls_lang", langCode);

    document.querySelectorAll("[data-i18n]").forEach((node) => {
      const key = node.getAttribute("data-i18n");
      if (dict[key]) {
        node.textContent = dict[key];
      }
    });

    const langSelect = document.getElementById("langSelect");
    const profileLangSelect = document.getElementById("profileLangSelect");
    const quickLangCode = document.getElementById("quickLangCode");
    if (langSelect) langSelect.value = langCode;
    if (profileLangSelect) profileLangSelect.value = langCode;
    if (quickLangCode) quickLangCode.textContent = dict.code || langCode.toUpperCase();

    updateContactsCountUI();

    if (persistToBackend && state.backendConnected) {
      apiRequest("/api/profile", {
        method: "PATCH",
        body: JSON.stringify({ language: langCode })
      }).catch(() => {});
    }
  }

  // ===================================================
  // HIGH-PRECISION GPS & LOCATION FINDING
  // ===================================================
  function updateLocationUI() {
    const formatted4 = formatCoords(state.coords.lat, state.coords.lng, 4);
    const formatted5 = formatCoords(state.coords.lat, state.coords.lng, 5);
    const homeCoords = document.getElementById("homeCoordsText");
    const trackingCoords = document.getElementById("trackingCoordsText");
    const trackingAcc = document.getElementById("trackingAccuracyText");
    const emergencyCoords = document.getElementById("emergencyCoordsText");
    const mapCityBadge = document.getElementById("mapCityBadge");

    if (homeCoords) homeCoords.textContent = formatted4;
    if (trackingCoords) trackingCoords.textContent = formatted5;
    if (emergencyCoords) emergencyCoords.textContent = formatted5;
    if (mapCityBadge) mapCityBadge.textContent = `${state.coords.label} · IN`;

    if (trackingAcc) {
      if (state.coords.source === "gps" && state.coords.accuracyM != null) {
        trackingAcc.textContent = `Live GPS · Accuracy ±${Math.round(state.coords.accuracyM)} m`;
      } else {
        trackingAcc.textContent = `${state.coords.label} · High-Precision Preset`;
      }
    }

    updateTrackingUI();
    drawIndiaMap();
  }

  function updateTrackingUI() {
    const tsEl = document.getElementById("trackingTimestampText");
    const stateTag = document.getElementById("trackingActiveState");
    const homeBadge = document.getElementById("homeTrackingBadge");

    if (tsEl) tsEl.textContent = formatIST(new Date());
    if (stateTag) {
      stateTag.textContent = state.liveTracking ? "Active" : "Paused";
      stateTag.style.color = state.liveTracking ? "#10d9a0" : "#94a3b8";
    }
    if (homeBadge) {
      homeBadge.classList.toggle("alert-mode", Boolean(state.emergencyTimer));
    }
  }

  function syncClock() {
    const clockEl = document.getElementById("phoneClock");
    if (clockEl) {
      clockEl.textContent = formatISTClock(new Date());
    }
  }

  async function persistLocationToServer(cityKey = null, logActivity = false) {
    if (!state.backendConnected) return;
    try {
      const data = await apiRequest("/api/location", {
        method: "POST",
        body: JSON.stringify({
          lat: state.coords.lat,
          lng: state.coords.lng,
          city_label: state.coords.label,
          city_key: cityKey,
          accuracy_m: state.coords.accuracyM,
          source: state.coords.source,
          live_tracking: state.liveTracking,
          log_activity: logActivity
        })
      });
      if (data.location) {
        state.coords.label = data.location.city_label;
        state.profile.city_label = data.location.city_label;
        applyProfileToUI(state.profile);
        updateLocationUI();
      }
      if (logActivity) refreshActivitiesFromServer();
    } catch {
      // Ignore transient network errors
    }
  }

  function stopLiveGpsWatch() {
    if (state.gpsWatchId != null && navigator.geolocation) {
      navigator.geolocation.clearWatch(state.gpsWatchId);
      state.gpsWatchId = null;
    }
  }

  function startLiveGpsWatch() {
    if (!navigator.geolocation || state.gpsWatchId != null) return;
    state.gpsWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const acc = pos.coords.accuracy;
        // Keep the tighter GPS lock when already in live GPS mode
        if (
          state.coords.source === "gps" &&
          state.coords.accuracyM != null &&
          acc > state.coords.accuracyM * 2.2
        ) {
          return;
        }
        state.coords = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          label: state.coords.source === "gps" ? state.coords.label : "Live GPS (India)",
          accuracyM: acc,
          source: "gps"
        };
        updateLocationUI();
        persistLocationToServer(null, false);
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
    );
  }

  function syncRealGPS() {
    if (!navigator.geolocation) {
      showToast("Geolocation unavailable — using India region coordinates.");
      return;
    }
    showToast("Locking high-accuracy India GPS...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.coords = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          label: "Live GPS (India)",
          accuracyM: pos.coords.accuracy,
          source: "gps"
        };
        state.liveTracking = true;
        updateLocationUI();
        startLiveGpsWatch();
        addActivity(
          `High-accuracy GPS locked (±${Math.round(pos.coords.accuracy)}m): ${formatCoords(pos.coords.latitude, pos.coords.longitude, 5)}`
        );
        persistLocationToServer(null, true);
        showToast(`GPS locked (±${Math.round(pos.coords.accuracy)}m)`);
      },
      () => {
        showToast("GPS unavailable or permission denied — keeping selected Indian city.");
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 }
    );
  }

  // ===================================================
  // EMERGENCY MESSAGE PREVIEW & QUICK SEND LINKS
  // ===================================================
  function updateNetworkChannelUI() {
    const online = isInternetAvailable();
    const pill = document.getElementById("networkChannelPill");
    const msgTitle = document.getElementById("dispatchMsgTitle");
    if (pill) {
      pill.textContent = online ? "🌐 Online · WhatsApp + SMS" : "📵 Offline · SMS Only";
      pill.classList.toggle("sent", online);
      pill.classList.toggle("offline-warn", !online);
    }
    if (msgTitle) {
      msgTitle.textContent = online ? "Alert Text (WhatsApp + SMS)" : "Offline Alert Text (SMS Only)";
    }
  }

  function buildMultiSmsUri(contacts, text) {
    const phones = (contacts || [])
      .map((c) => String(c.phone || "").trim())
      .filter((p) => p && p !== "112");
    if (phones.length === 0) return "#";
    const joined = phones.map((p) => p.replace(/\s+/g, "")).join(",");
    return `sms:${joined}?body=${encodeURIComponent(text)}`;
  }

  function updateMessageAccessBarUI() {
    const label = document.getElementById("msgAccessStatusLabel");
    const btn = document.getElementById("btnAllowAndSendMessage");
    const online = isInternetAvailable();
    const granted = PermissionsManager?.states?.messages === "granted";
    if (label) {
      label.textContent = granted
        ? (online ? "💬 Message Access Allowed ✓" : "💬 Offline SMS Access Allowed ✓")
        : "💬 Message Access Needed to Send";
    }
    if (btn) {
      btn.textContent = granted ? "Send Message Now" : "Allow & Send Message";
    }
  }

  async function shareOrSendEmergencyMessage(messageText) {
    const msg =
      messageText ||
      state.lastDispatchedMessage ||
      document.getElementById("dispatchedMessageText")?.textContent ||
      "";
    if (!msg) return;

    if (PermissionsManager.states.messages !== "granted") {
      await PermissionsManager.requestMessagesAccess();
    }

    try {
      await navigator.clipboard?.writeText(msg);
    } catch {
      // Clipboard optional
    }

    if (navigator.share) {
      try {
        await navigator.share({
          title: "🚨 Life Shield SOS Emergency Alert",
          text: msg
        });
        addActivity("Emergency message sent via device Share / Messaging app", true);
        showToast("Emergency message shared!");
        return;
      } catch (err) {
        if (err?.name === "AbortError") {
          showToast("Message share closed — tap any SMS / WhatsApp button below.");
          return;
        }
      }
    }

    const smsAllLink = document.getElementById("btnSmsAllContacts");
    const isTouchMobile =
      window.matchMedia?.("(pointer: coarse)").matches ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isTouchMobile && smsAllLink && smsAllLink.getAttribute("href")?.startsWith("sms:")) {
      smsAllLink.click();
      return;
    }

    showToast("Message access allowed & alert copied! Tap SMS All or WhatsApp below.");
  }

  function updateEmergencyMessageUI(messageText, primaryContact = null) {
    state.lastDispatchedMessage = messageText;
    const online = isInternetAvailable();
    updateNetworkChannelUI();
    updateMessageAccessBarUI();

    const msgEl = document.getElementById("dispatchedMessageText");
    const smsBtn = document.getElementById("btnSmsPrimaryContact");
    const smsAllBtn = document.getElementById("btnSmsAllContacts");
    const waBtn = document.getElementById("btnWaPrimaryContact");
    const listEl = document.getElementById("emergencyContactSendList");

    if (msgEl) msgEl.textContent = messageText;

    const validContacts = state.contacts.filter((c) => c.phone && c.phone !== "112");
    const targetContact = primaryContact || validContacts[0] || state.contacts[0];

    if (smsAllBtn) {
      if (validContacts.length > 0) {
        smsAllBtn.href = buildMultiSmsUri(validContacts, messageText);
        smsAllBtn.classList.remove("hidden");
        smsAllBtn.title = `Send SMS to all ${validContacts.length} contacts`;
      } else {
        smsAllBtn.classList.add("hidden");
      }
    }

    if (smsBtn) {
      if (targetContact) {
        smsBtn.href = buildSmsUri(targetContact.phone, messageText);
        smsBtn.title = `Send SMS to ${targetContact.name} (${targetContact.phone})`;
        smsBtn.textContent = online ? "SMS" : "Send SMS Now";
        smsBtn.classList.remove("hidden");
        smsBtn.classList.toggle("primary-channel", !online);
      } else {
        smsBtn.classList.add("hidden");
      }
    }

    if (waBtn) {
      const waUrl = targetContact ? buildWhatsAppUrl(targetContact.phone, messageText) : null;
      if (!targetContact) {
        waBtn.classList.add("hidden");
      } else if (!online) {
        waBtn.removeAttribute("href");
        waBtn.classList.remove("hidden", "primary-channel");
        waBtn.classList.add("disabled-channel");
        waBtn.textContent = "WhatsApp (Offline)";
        waBtn.title = "Internet unavailable — use SMS fallback";
      } else if (waUrl) {
        waBtn.href = waUrl;
        waBtn.classList.remove("hidden", "disabled-channel");
        waBtn.classList.add("primary-channel");
        waBtn.textContent = "WhatsApp";
        waBtn.title = `Send WhatsApp to ${targetContact.name}`;
      } else {
        waBtn.classList.add("hidden");
      }
    }

    if (listEl) {
      listEl.innerHTML = "";
      if (validContacts.length === 0) {
        const emptyRow = document.createElement("div");
        emptyRow.className = "send-contact-row";
        emptyRow.innerHTML = `<div class="send-contact-meta"><strong>No stored contacts</strong><small>Add +91 contacts in Alerts &amp; Contacts to send SMS/WhatsApp.</small></div>`;
        listEl.appendChild(emptyRow);
      }
      validContacts.forEach((contact) => {
        const row = document.createElement("div");
        row.className = "send-contact-row";

        const meta = document.createElement("div");
        meta.className = "send-contact-meta";
        const nameEl = document.createElement("strong");
        nameEl.textContent = contact.name;
        const phoneEl = document.createElement("small");
        phoneEl.textContent = `${contact.relation || "Family"} · ${contact.phone}`;
        meta.append(nameEl, phoneEl);

        const actions = document.createElement("div");
        actions.className = "send-contact-actions";

        const cSms = document.createElement("a");
        cSms.className = `mini-btn${!online ? " primary-channel" : ""}`;
        cSms.href = buildSmsUri(contact.phone, messageText);
        cSms.textContent = "Send SMS";
        actions.appendChild(cSms);

        const cWaUrl = online ? buildWhatsAppUrl(contact.phone, messageText) : null;
        if (cWaUrl) {
          const cWa = document.createElement("a");
          cWa.className = "mini-btn primary-channel";
          cWa.href = cWaUrl;
          cWa.target = "_blank";
          cWa.rel = "noopener";
          cWa.textContent = "WhatsApp";
          actions.appendChild(cWa);
        }

        row.append(meta, actions);
        listEl.appendChild(row);
      });
    }
  }

  function updateSirenMuteButtonUI() {
    const btn = document.getElementById("btnToggleMuteSiren");
    if (!btn) return;
    btn.classList.toggle("muted", state.sirenMuted);
    btn.textContent = state.sirenMuted ? "🔇 Muted" : "🔊 Siren On";
  }

  // ===================================================
  // SINGLE-CLICK SOS ALERT & AI ACCIDENT 10s COUNTDOWN
  // ===================================================
  function startSosCountdown() {
    // Run once only while an SOS / emergency alert is active
    if (state.sosSingleLock || state.emergencyDispatched || state.emergencyTimer) {
      showToast("SOS alert already triggered (1-click lock). Tap Mark Safe when safe.");
      return;
    }

    state.sosSingleLock = true;
    const sosBtn = document.getElementById("btnSosTrigger");
    if (sosBtn) sosBtn.disabled = true;

    SoundSystem.playCountdownBeep(true);
    triggerEmergencyScreen(
      "Manual SOS Triggered",
      "Single-tap SOS dispatched! Send emergency message to your contacts & 112.",
      "sos",
      { immediateDispatch: true }
    );
  }

  function resetSosCountdownUI() {
    if (state.sosTimer) {
      clearInterval(state.sosTimer);
      state.sosTimer = null;
    }
    state.sosRemaining = 15;
    state.sosSingleLock = false;
    const sosBtn = document.getElementById("btnSosTrigger");
    if (sosBtn) sosBtn.disabled = false;
    const rings = document.getElementById("sosRings");
    const textEl = document.getElementById("sosCountdownText");
    if (rings) rings.classList.remove("active-counting");
    if (textEl) textEl.textContent = "1-Tap";
  }

  async function triggerEmergencyScreen(headline, subtext, alertType = "accident", options = {}) {
    const immediateDispatch = Boolean(options.immediateDispatch);
    const accidentReport = options.accidentReport === true;
    const aiToggle = document.getElementById("toggleAiDetection");
    if (alertType === "accident" && !accidentReport && aiToggle && !aiToggle.checked) {
      showToast("Enable AI Accident Detection in Profile to run impact alerts.");
      return;
    }

    const wasLocked = state.sosSingleLock;
    resetSosCountdownUI();
    if (wasLocked || alertType === "sos") {
      state.sosSingleLock = true;
      const sosBtn = document.getElementById("btnSosTrigger");
      if (sosBtn) sosBtn.disabled = true;
    }
    vibrateDevice([200, 90, 220]);
    clearInterval(state.emergencyTimer);
    state.emergencyTimer = null;
    state.emergencyDispatched = false;
    state.liveTracking = true;
    state.emergencyRemaining = immediateDispatch ? 0 : 10;
    state.sirenMuted = false;
    state.currentAlertMeta = { headline, alertType, erssTicket: immediateDispatch ? "ERSS-IN-LOCAL" : "STANDBY-10S" };
    updateSirenMuteButtonUI();

    const headlineEl = document.getElementById("accidentHeadline");
    const subEl = document.getElementById("accidentSubtext");
    const cancelLabel = document.getElementById("cancelAlertLabel");
    const erssStatus = document.getElementById("erssDispatchStatus");
    const contactsLabel = document.getElementById("emergencyContactsLabel");
    const contactsStatus = document.getElementById("contactsDispatchStatus");

    if (headlineEl) headlineEl.textContent = headline;
    if (subEl) subEl.textContent = subtext;
    if (cancelLabel) {
      cancelLabel.textContent = immediateDispatch
        ? "Alert Dispatched — Mark Safe"
        : `Cancel Alert (${state.emergencyRemaining}s)`;
    }
    if (erssStatus) {
      erssStatus.textContent = immediateDispatch ? "Dispatching..." : `Standby (${state.emergencyRemaining}s)`;
      erssStatus.classList.remove("sent");
    }
    if (contactsLabel) {
      contactsLabel.textContent = `+91 Emergency Contacts (${state.contacts.length})`;
    }
    if (contactsStatus) {
      contactsStatus.textContent = isInternetAvailable()
        ? `Preparing WhatsApp + SMS (${state.contacts.length})...`
        : `Preparing Offline SMS (${state.contacts.length})...`;
    }

    updateLocationUI();
    startLiveGpsWatch();
    updateEmergencyMessageUI(
      buildLocalEmergencyMessage(headline, state.currentAlertMeta.erssTicket, alertType)
    );
    showScreen("emergency");
    addActivity(`${headline} (${state.profile.full_name}, ${state.profile.phone}) at ${formatCoords(state.coords.lat, state.coords.lng, 5)}`, true);
    SoundSystem.startEmergencySiren();

    const finalizeDispatch = async () => {
      state.emergencyDispatched = true;
      if (cancelLabel) cancelLabel.textContent = "Alert Dispatched — Mark Safe";

      const online = isInternetAvailable();
      let ticketLabel = "112 Dispatched ✓";
      let finalMsg = buildLocalEmergencyMessage(headline, "ERSS-IN-LOCAL", alertType);
      state.currentAlertMeta = { headline, alertType, erssTicket: "ERSS-IN-LOCAL" };

      if (state.backendConnected && state.activeAlertId && online) {
        try {
          const dispatchRes = await apiRequest(`/api/alerts/${state.activeAlertId}/dispatch`, {
            method: "POST",
            body: JSON.stringify({ has_internet: online })
          });
          if (dispatchRes.erss_ticket) {
            state.currentAlertMeta.erssTicket = dispatchRes.erss_ticket;
            ticketLabel =
              dispatchRes.erss_ticket === "PAUSED"
                ? "Paused by Setting"
                : `${dispatchRes.erss_ticket} ✓`;
          }
          if (dispatchRes.message_text) {
            finalMsg = dispatchRes.message_text;
          }
          const firstReceipt = dispatchRes.receipts?.[0];
          updateEmergencyMessageUI(finalMsg, firstReceipt || null);
          refreshActivitiesFromServer();
        } catch {
          updateEmergencyMessageUI(finalMsg);
        }
      } else {
        const erssAuto = document.getElementById("toggleErssAuto");
        if (erssAuto && !erssAuto.checked) ticketLabel = "Paused by Setting";
        else if (!online) ticketLabel = "Offline SMS Ready ✓";
        updateEmergencyMessageUI(finalMsg);
        addActivity(
          `${online ? "WhatsApp + SMS" : "Offline SMS Only"} alert ready for ${state.profile.full_name} (${state.contacts.length} contacts)`,
          true
        );
      }

      if (erssStatus) {
        erssStatus.textContent = ticketLabel;
        erssStatus.classList.add("sent");
      }
      const total = state.contacts.length;
      const unit = total === 1 ? "Contact" : "Contacts";
      if (contactsStatus) {
        contactsStatus.textContent = online
          ? `${total} ${unit} (WhatsApp + SMS) ✓`
          : `${total} ${unit} (SMS Ready) ✓`;
      }

      if (PermissionsManager.states.messages === "granted") {
        try {
          await navigator.clipboard?.writeText(finalMsg);
        } catch {
          // Optional
        }
      }

      showToast(
        online
          ? "SOS alert ready! Tap Send Message / SMS All / WhatsApp below."
          : "No Internet — Offline Emergency SMS ready with danger alert!"
      );
    };

    if (state.backendConnected) {
      try {
        let res;
        if (accidentReport && alertType === "accident") {
          res = await apiRequest("/api/accidents/report", {
            method: "POST",
            body: JSON.stringify({
              severity: "unknown",
              injuries: "unknown",
              vehicle_count: 1,
              description: subtext,
              lat: state.coords.lat,
              lng: state.coords.lng,
              city_label: state.coords.label,
              accuracy_m: state.coords.accuracyM
            })
          });
          state.activeAlertId = res.alert?.id || null;
        } else {
          res = await apiRequest("/api/alerts/trigger", {
            method: "POST",
            body: JSON.stringify({
              alert_type: alertType,
              headline,
              message: subtext,
              lat: state.coords.lat,
              lng: state.coords.lng,
              city_label: state.coords.label,
              accuracy_m: state.coords.accuracyM,
              status: "active"
            })
          });
          state.activeAlertId = res.alert?.id || null;
        }
        if (!immediateDispatch) refreshActivitiesFromServer();
      } catch {
        // Proceed smoothly even if API call fails
      }
    }

    if (immediateDispatch) {
      await finalizeDispatch();
      return;
    }

    state.emergencyTimer = setInterval(async () => {
      state.emergencyRemaining -= 1;
      if (state.emergencyRemaining > 0) {
        if (cancelLabel) cancelLabel.textContent = `Cancel Alert (${state.emergencyRemaining}s)`;
        if (erssStatus) erssStatus.textContent = `Connecting (${state.emergencyRemaining}s)`;
      } else {
        clearInterval(state.emergencyTimer);
        state.emergencyTimer = null;
        await finalizeDispatch();
      }
    }, 1000);
  }

  async function cancelOrMarkSafe(sourceMessage, useCancelEndpoint = false) {
    resetSosCountdownUI();
    SoundSystem.stopEmergencySiren();
    stopLiveGpsWatch();
    if (state.emergencyTimer) {
      clearInterval(state.emergencyTimer);
      state.emergencyTimer = null;
    }

    const alertId = state.activeAlertId;
    state.activeAlertId = null;
    state.currentAlertMeta = null;
    state.emergencyDispatched = false;
    state.liveTracking = false;
    updateTrackingUI();
    showScreen("home");
    SoundSystem.playSafeChime();
    addActivity(`${sourceMessage} (${state.profile.full_name}, ${state.profile.phone})`, false);
    showToast(sourceMessage);

    if (state.backendConnected) {
      try {
        if (useCancelEndpoint && alertId) {
          await apiRequest(`/api/alerts/${alertId}/cancel`, {
            method: "POST",
            body: JSON.stringify({ reason: sourceMessage })
          });
        } else {
          await apiRequest("/api/safe", {
            method: "POST",
            body: JSON.stringify({ message: sourceMessage })
          });
        }
        refreshActivitiesFromServer();
      } catch {
        // Keep local fallback
      }
    }
  }

  // ===================================================
  // CONTACTS & ACTIVITY RENDERERS
  // ===================================================
  function updateContactsCountUI() {
    const count = state.contacts.length;
    const homeCount = document.getElementById("homeContactsCount");
    const tabCount = document.getElementById("contactsTabCount");
    const sideBadge = document.getElementById("sideContactsBadge");
    const emLabel = document.getElementById("emergencyContactsLabel");

    if (homeCount) homeCount.textContent = `${count} ${count === 1 ? "Contact" : "Contacts"}`;
    if (tabCount) tabCount.textContent = String(count);
    if (sideBadge) sideBadge.textContent = String(count);
    if (emLabel) emLabel.textContent = `+91 Emergency Contacts (${count})`;
  }

  function renderContacts() {
    const list = document.getElementById("contactsList");
    if (!list) return;
    list.innerHTML = "";

    if (state.contacts.length === 0) {
      const emptyLi = document.createElement("li");
      emptyLi.className = "contact-item";
      emptyLi.innerHTML = `
        <div class="contact-info">
          <strong>No stored contacts saved</strong>
          <small>Only contacts you add with Add Contacts will appear here.</small>
        </div>
      `;
      list.appendChild(emptyLi);
      updateContactsCountUI();
      return;
    }

    state.contacts.forEach((c) => {
      const li = document.createElement("li");
      li.className = "contact-item";
      li.innerHTML = `
        <div class="contact-info">
          <strong>${escapeHTML(c.name)}</strong>
          <small>${escapeHTML(c.phone)} · ${escapeHTML(c.relation)}</small>
        </div>
        <div class="contact-actions">
          <span class="level-tag">${escapeHTML(c.level)}</span>
          <button type="button" class="mini-btn ping-btn">Ping</button>
          <button type="button" class="mini-btn del del-btn" aria-label="Remove">✕</button>
        </div>
      `;

      li.querySelector(".ping-btn").addEventListener("click", async () => {
        const prof = state.profile || DEFAULT_PROFILE;
        let pingMsg =
          `Life Shield Safety Check-in: Hi ${c.name} (${c.phone}), this is ${prof.full_name} ` +
          `(Reg. Phone: ${prof.phone}). My location: ${state.coords.label} ` +
          `[${formatCoords(state.coords.lat, state.coords.lng, 5)}] ${buildMapsUrl(state.coords.lat, state.coords.lng)}`;

        if (state.backendConnected) {
          try {
            const res = await apiRequest(`/api/contacts/${c.id}/ping`, {
              method: "POST",
              body: JSON.stringify({})
            });
            if (res.message_text) pingMsg = res.message_text;
            refreshActivitiesFromServer();
          } catch {
            addActivity(`Safety ping to ${c.name} (${c.phone}) from ${prof.full_name}`);
          }
        } else {
          addActivity(`Safety ping to ${c.name} (${c.phone}) from ${prof.full_name}`);
        }

        try {
          await navigator.clipboard.writeText(pingMsg);
          showToast(`Pinged ${c.name} — check-in text copied!`);
        } catch {
          showToast(`Safety check-in sent to ${c.name}`);
        }
      });

      li.querySelector(".del-btn").addEventListener("click", async () => {
        if (state.backendConnected) {
          try {
            await apiRequest(`/api/contacts/${c.id}`, { method: "DELETE" });
            refreshActivitiesFromServer();
          } catch (err) {
            showToast(err.message || "Could not remove contact");
            return;
          }
        }
        state.contacts = state.contacts.filter((item) => item.id !== c.id);
        saveJSON("ls_contacts", state.contacts);
        renderContacts();
        updateContactsCountUI();
        showToast(`Removed ${c.name}`);
      });

      list.appendChild(li);
    });

    updateContactsCountUI();
  }

  function renderActivities() {
    const list = document.getElementById("activityList");
    if (!list) return;
    list.innerHTML = "";

    if (state.activities.length === 0) {
      const empty = document.createElement("li");
      empty.className = "activity-item";
      empty.innerHTML = "<strong>No recent activity</strong><span>Events will appear here in IST.</span>";
      list.appendChild(empty);
      return;
    }

    state.activities.forEach((act) => {
      const li = document.createElement("li");
      li.className = `activity-item${act.danger ? " danger" : ""}`;
      li.innerHTML = `
        <strong>${escapeHTML(act.title)}</strong>
        <span>${escapeHTML(act.time)}</span>
      `;
      list.appendChild(li);
    });
  }

  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ===================================================
  // VOICE ACTIVATION ("Say Help me")
  // ===================================================
  function toggleVoiceActivate() {
    const card = document.getElementById("cardVoiceActivate");
    const meta = document.getElementById("voiceStatusMeta");
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (state.voiceListening) {
      state.voiceListening = false;
      if (state.recognition) {
        try { state.recognition.stop(); } catch {}
      }
      if (card) card.classList.remove("listening");
      if (meta) meta.textContent = 'Say "Help me"';
      showToast("Voice activation paused.");
      return;
    }

    if (!SpeechRec) {
      if (card) card.classList.add("listening");
      if (meta) meta.textContent = 'Heard "Help me"!';
      showToast('Voice trigger matched "Help me" — starting SOS!');
      setTimeout(() => {
        if (card) card.classList.remove("listening");
        if (meta) meta.textContent = 'Say "Help me"';
        triggerEmergencyScreen(
          'Voice SOS ("Help me")',
          "Voice distress phrase detected. Alerting contacts & 112.",
          "voice"
        );
      }, 900);
      return;
    }

    const recognition = new SpeechRec();
    recognition.lang = "en-IN";
    recognition.continuous = false;
    recognition.interimResults = true;
    state.recognition = recognition;
    state.voiceListening = true;

    if (card) card.classList.add("listening");
    if (meta) meta.textContent = 'Listening... say "Help me"';
    showToast('Listening for "Help me" or "Bachao"...');

    recognition.onresult = (event) => {
      const transcript = Array.from(event.results)
        .map((r) => r[0].transcript.toLowerCase())
        .join(" ");
      if (
        transcript.includes("help") ||
        transcript.includes("sos") ||
        transcript.includes("bachao") ||
        transcript.includes("emergency")
      ) {
        state.voiceListening = false;
        recognition.stop();
        if (card) card.classList.remove("listening");
        if (meta) meta.textContent = 'Say "Help me"';
        triggerEmergencyScreen(
          'Voice SOS ("Help me")',
          `Detected phrase: "${transcript.trim()}". Alerting contacts.`,
          "voice"
        );
      }
    };

    recognition.onerror = () => {
      state.voiceListening = false;
      if (card) card.classList.remove("listening");
      if (meta) meta.textContent = 'Say "Help me"';
      showToast("Mic unavailable — use SOS or Simulate Accident.");
    };

    recognition.onend = () => {
      if (state.voiceListening) {
        state.voiceListening = false;
        if (card) card.classList.remove("listening");
        if (meta) meta.textContent = 'Say "Help me"';
      }
    };

    try {
      recognition.start();
    } catch {
      state.voiceListening = false;
    }
  }

  // ===================================================
  // INTERACTIVE INDIA LIVE TRACKING CANVAS MAP
  // ===================================================
  function drawIndiaMap() {
    const canvas = document.getElementById("indiaMapCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    const city = INDIA_CITIES[state.cityKey] || INDIA_CITIES.vijayawada;

    ctx.save();
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = "#e8ecef";
    ctx.fillRect(0, 0, w, h);

    ctx.translate(w / 2 + state.mapPan.x, h / 2 + state.mapPan.y);
    ctx.scale(state.mapZoom, state.mapZoom);
    ctx.translate(-w / 2, -h / 2);

    ctx.fillStyle = "#cde5d0";
    ctx.fillRect(20, 45, 95, 78);
    ctx.fillRect(235, 195, 110, 90);
    ctx.fillStyle = "#dce3ea";
    ctx.fillRect(130, 35, 90, 65);
    ctx.fillRect(40, 225, 110, 80);

    ctx.beginPath();
    ctx.moveTo(-40, 360);
    ctx.bezierCurveTo(110, 325, 230, 385, 420, 330);
    ctx.lineWidth = 28;
    ctx.strokeStyle = "#b3d7f2";
    ctx.stroke();

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 5;
    for (let x = -40; x <= w + 40; x += 58) {
      ctx.beginPath();
      ctx.moveTo(x, -40);
      ctx.lineTo(x + 22, h + 40);
      ctx.stroke();
    }
    for (let y = -40; y <= h + 40; y += 54) {
      ctx.beginPath();
      ctx.moveTo(-40, y);
      ctx.lineTo(w + 40, y - 16);
      ctx.stroke();
    }

    ctx.strokeStyle = "#f9d678";
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(-20, 290);
    ctx.quadraticCurveTo(175, 220, 390, 120);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(90, -20);
    ctx.lineTo(250, 440);
    ctx.stroke();

    ctx.fillStyle = "#475569";
    ctx.font = "600 10px 'Plus Jakarta Sans', sans-serif";
    ctx.fillText(city.roads[0], 170, 155);
    ctx.fillText(city.roads[1], 48, 255);
    ctx.fillText(state.coords.source === "gps" ? state.coords.label : city.landmark, 160, 315);

    const start = { x: 142, y: 268 };
    const end = { x: 236, y: 128 };

    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(188, 206);
    ctx.lineTo(end.x, end.y);
    ctx.lineWidth = 7;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(16, 185, 129, 0.25)";
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(188, 206);
    ctx.lineTo(end.x, end.y);
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#10b981";
    ctx.stroke();

    ctx.save();
    ctx.setLineDash([7, 9]);
    ctx.lineDashOffset = -state.mapAnimPhase;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.restore();

    const pulseR = 14 + Math.sin(state.mapAnimPhase * 0.14) * 4;
    ctx.beginPath();
    ctx.arc(start.x, start.y, pulseR, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(37, 99, 235, 0.22)";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(start.x, start.y, 9, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(start.x, start.y, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = "#2563eb";
    ctx.fill();

    ctx.beginPath();
    ctx.ellipse(end.x, end.y + 3, 7, 3.2, 0, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(15, 23, 42, 0.3)";
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(end.x, end.y);
    ctx.bezierCurveTo(end.x - 14, end.y - 14, end.x - 12, end.y - 31, end.x, end.y - 31);
    ctx.bezierCurveTo(end.x + 12, end.y - 31, end.x + 14, end.y - 14, end.x, end.y);
    ctx.fillStyle = "#ef4444";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(end.x, end.y - 19, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    ctx.restore();
  }

  function initMapInteractions() {
    const canvas = document.getElementById("indiaMapCanvas");
    if (!canvas) return;
    let dragging = false;
    let lastPos = { x: 0, y: 0 };

    canvas.addEventListener("pointerdown", (e) => {
      dragging = true;
      lastPos = { x: e.clientX, y: e.clientY };
    });

    window.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      state.mapPan.x = Math.max(-90, Math.min(90, state.mapPan.x + (e.clientX - lastPos.x)));
      state.mapPan.y = Math.max(-90, Math.min(90, state.mapPan.y + (e.clientY - lastPos.y)));
      lastPos = { x: e.clientX, y: e.clientY };
      drawIndiaMap();
    });

    window.addEventListener("pointerup", () => {
      dragging = false;
    });

    document.getElementById("btnZoomIn")?.addEventListener("click", () => {
      state.mapZoom = Math.min(1.8, +(state.mapZoom + 0.18).toFixed(2));
      drawIndiaMap();
    });

    document.getElementById("btnZoomOut")?.addEventListener("click", () => {
      state.mapZoom = Math.max(0.75, +(state.mapZoom - 0.18).toFixed(2));
      drawIndiaMap();
    });

    setInterval(() => {
      const trackingActive = document.getElementById("screen-tracking")?.classList.contains("active");
      if (trackingActive) {
        state.mapAnimPhase = (state.mapAnimPhase + 1) % 1000;
        drawIndiaMap();
      }
    }, 65);
  }

  // Share Location with full registered person details
  async function shareLiveLocation() {
    const prof = state.profile || DEFAULT_PROFILE;
    const coordStr = formatCoords(state.coords.lat, state.coords.lng, 5);
    const mapsUrl = buildMapsUrl(state.coords.lat, state.coords.lng);
    const accNote = state.coords.accuracyM != null ? ` (±${Math.round(state.coords.accuracyM)}m GPS)` : "";
    const shareText =
      `Life Shield Live Location from ${prof.full_name} (Reg. Phone: ${prof.phone}): ` +
      `${state.coords.label} [${coordStr}]${accNote} — ${mapsUrl} | ${formatIST(new Date())}`;

    if (navigator.share) {
      try {
        await navigator.share({ title: "Life Shield Live Location", text: shareText, url: mapsUrl });
        addActivity(`Shared live location (${prof.full_name}, ${coordStr})`, false, true);
        return;
      } catch {
        // Fallback to clipboard
      }
    }

    try {
      await navigator.clipboard.writeText(shareText);
      showToast("Person details & live India GPS link copied!");
    } catch {
      showToast(`Live Location Ready: ${coordStr}`);
    }
    addActivity(`Live tracking link prepared (${prof.full_name}, ${coordStr})`, false, true);
  }

  // ===================================================
  // WIRE ALL EVENTS
  // ===================================================
  function bindEvents() {
    document.querySelectorAll(".nav-tab").forEach((tab) => {
      tab.addEventListener("click", () => showScreen(tab.dataset.screen));
    });

    document.querySelectorAll("[data-nav='home']").forEach((btn) => {
      btn.addEventListener("click", () => showScreen("home"));
    });

    document.getElementById("cardMyLocation")?.addEventListener("click", () => {
      state.liveTracking = true;
      persistLocationToServer(null, false);
      showScreen("tracking");
    });
    document.getElementById("cardContacts")?.addEventListener("click", () => showScreen("alerts"));
    document.getElementById("cardVoiceActivate")?.addEventListener("click", toggleVoiceActivate);
    document.getElementById("cardImSafe")?.addEventListener("click", () => {
      cancelOrMarkSafe("Marked I'm Safe — Live tracking stopped", false);
    });

    document.getElementById("btnSosTrigger")?.addEventListener("click", startSosCountdown);
    document.getElementById("btnCancelEmergencyAlert")?.addEventListener("click", () => {
      const msg = state.emergencyDispatched
        ? "Marked Safe after alert dispatch"
        : "Emergency Alert cancelled by user";
      cancelOrMarkSafe(msg, !state.emergencyDispatched);
    });

    // Siren mute toggle & copy alert message
    document.getElementById("btnToggleMuteSiren")?.addEventListener("click", () => {
      state.sirenMuted = !state.sirenMuted;
      updateSirenMuteButtonUI();
      if (state.sirenMuted) {
        SoundSystem.stopEmergencySiren();
        showToast("Emergency siren muted");
      } else {
        SoundSystem.startEmergencySiren();
        showToast("Emergency siren unmuted");
      }
    });

    document.getElementById("btnCopyAlertMsg")?.addEventListener("click", async () => {
      const text = state.lastDispatchedMessage || document.getElementById("dispatchedMessageText")?.textContent || "";
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        showToast("Emergency message with person details copied!");
      } catch {
        showToast("Ready to send via SMS / WhatsApp");
      }
    });

    document.getElementById("btnAllowAndSendMessage")?.addEventListener("click", () => {
      shareOrSendEmergencyMessage();
    });

    document.getElementById("btnBackFromTracking")?.addEventListener("click", () => showScreen("home"));
    document.getElementById("btnRefreshTracking")?.addEventListener("click", () => {
      state.mapPan = { x: 0, y: 0 };
      state.mapZoom = 1;
      updateLocationUI();
      persistLocationToServer(null, false);
      showToast("Live location refreshed (IST)");
    });
    document.getElementById("btnShareLocation")?.addEventListener("click", shareLiveLocation);
    document.getElementById("btnTrackingUseGps")?.addEventListener("click", syncRealGPS);

    document.getElementById("btnSimAccident")?.addEventListener("click", () => {
      triggerEmergencyScreen("Possible Accident Detected", "Alert sent to your emergency contacts.", "accident");
    });
    document.getElementById("btnMobileTestAccident")?.addEventListener("click", () => {
      triggerEmergencyScreen("Possible Accident Detected", "Alert sent to your emergency contacts.", "accident");
    });
    document.getElementById("cardReportAccident")?.addEventListener("click", () => {
      triggerEmergencyScreen(
        "Accident Reported",
        "Accident details recorded. Sharing live location and emergency alert.",
        "accident",
        { accidentReport: true }
      );
    });
    document.getElementById("btnOpenTrackingSide")?.addEventListener("click", () => {
      state.liveTracking = true;
      persistLocationToServer(null, false);
      showScreen("tracking");
    });
    document.getElementById("btnInstantAlertSide")?.addEventListener("click", () => {
      showScreen("home");
      startSosCountdown();
    });
    document.getElementById("btnContactsSide")?.addEventListener("click", () => showScreen("alerts"));

    document.getElementById("langSelect")?.addEventListener("change", (e) => applyLanguage(e.target.value, true));
    document.getElementById("profileLangSelect")?.addEventListener("change", (e) => applyLanguage(e.target.value, true));
    document.getElementById("btnQuickLang")?.addEventListener("click", () => {
      const order = ["en", "hi", "te", "ta", "kn"];
      const next = order[(order.indexOf(state.lang) + 1) % order.length];
      applyLanguage(next, true);
      showToast(`Language switched to ${next.toUpperCase()}`);
    });

    // Sound test button & Profile toggles
    document.getElementById("btnTestSound")?.addEventListener("click", () => {
      SoundSystem.playTestSequence();
      showToast("Playing Life Shield emergency beep sequence");
    });

    const handleNetworkStateChange = () => {
      updateNetworkChannelUI();
      if (state.currentAlertMeta) {
        const refreshedMsg = buildLocalEmergencyMessage(
          state.currentAlertMeta.headline,
          state.currentAlertMeta.erssTicket,
          state.currentAlertMeta.alertType
        );
        updateEmergencyMessageUI(refreshedMsg);
      }
    };

    window.addEventListener("online", handleNetworkStateChange);
    window.addEventListener("offline", handleNetworkStateChange);

    document.getElementById("toggleOfflineFallback")?.addEventListener("change", (e) => {
      state.simulateOffline = e.target.checked;
      handleNetworkStateChange();
      showToast(
        state.simulateOffline
          ? "Offline mode active — Emergency alerts will use SMS Only"
          : "Online mode active — Default WhatsApp + SMS enabled"
      );
    });

    document.getElementById("btnLogoutAccount")?.addEventListener("click", async () => {
      const token = localStorage.getItem("ls_auth_token") || "";
      if (state.backendConnected && token) {
        try {
          await apiRequest("/api/auth/logout", {
            method: "POST",
            body: JSON.stringify({ token })
          });
        } catch {
          // Proceed with local sign out
        }
      }
      localStorage.removeItem("ls_auth_token");
      localStorage.removeItem("ls_user");
      localStorage.removeItem("ls_contacts");
      localStorage.removeItem("ls_activities");
      window.location.href = "login.html?mode=login";
    });

    const syncToggle = (elId, field) => {
      document.getElementById(elId)?.addEventListener("change", (e) => {
        if (state.profile) state.profile[field] = e.target.checked;
        if (field === "audio_alert" && !e.target.checked) {
          SoundSystem.stopEmergencySiren();
        }
        if (!state.backendConnected) return;
        apiRequest("/api/profile", {
          method: "PATCH",
          body: JSON.stringify({ [field]: e.target.checked })
        }).catch(() => {});
      });
    };
    syncToggle("toggleAiDetection", "ai_detection");
    syncToggle("toggleAudioAlert", "audio_alert");
    syncToggle("toggleErssAuto", "erss_auto");

    // Editable Registered Profile Form + Blood Group Suggestion Chips
    const editForm = document.getElementById("editProfileForm");
    const syncBloodChipSelection = (val) => {
      document.querySelectorAll("#bloodGroupChips .blood-chip").forEach((chip) => {
        chip.classList.toggle("selected", chip.dataset.blood.toLowerCase() === String(val || "").trim().toLowerCase());
      });
    };

    document.querySelectorAll("#bloodGroupChips .blood-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const bloodInput = document.getElementById("profBloodInput");
        if (bloodInput) {
          bloodInput.value = chip.dataset.blood;
          syncBloodChipSelection(chip.dataset.blood);
          GuideController.onBloodSelected(chip.dataset.blood);
        }
      });
    });

    document.getElementById("profBloodInput")?.addEventListener("input", (e) => {
      syncBloodChipSelection(e.target.value);
    });

    document.getElementById("btnEditProfile")?.addEventListener("click", () => {
      if (!editForm) return;
      document.getElementById("profFullNameInput").value = state.profile.full_name;
      document.getElementById("profPhoneInput").value = state.profile.phone;
      document.getElementById("profBloodInput").value = state.profile.blood_group;
      document.getElementById("profVehicleInput").value = state.profile.vehicle_reg;
      document.getElementById("profAbhaInput").value = state.profile.abha_id;
      document.getElementById("profAllergiesInput").value = state.profile.allergies;
      syncBloodChipSelection(state.profile.blood_group);
      editForm.classList.remove("hidden");
      GuideController.onEditOpened();
    });
    document.getElementById("btnCancelEditProfile")?.addEventListener("click", () => {
      editForm?.classList.add("hidden");
    });
    editForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const updated = {
        full_name: document.getElementById("profFullNameInput").value.trim(),
        phone: document.getElementById("profPhoneInput").value.trim(),
        blood_group: document.getElementById("profBloodInput").value.trim(),
        vehicle_reg: document.getElementById("profVehicleInput").value.trim(),
        abha_id: document.getElementById("profAbhaInput").value.trim(),
        allergies: document.getElementById("profAllergiesInput").value.trim()
      };
      if (!updated.full_name || !updated.phone) return;

      if (state.backendConnected) {
        try {
          const res = await apiRequest("/api/profile", {
            method: "PATCH",
            body: JSON.stringify(updated)
          });
          state.profile = { ...state.profile, ...res.profile };
          refreshActivitiesFromServer();
        } catch (err) {
          showToast(err.message || "Failed to update registered details");
          return;
        }
      } else {
        state.profile = { ...state.profile, ...updated };
        addActivity(`Updated registered profile: ${updated.full_name} (${updated.phone})`);
      }

      applyProfileToUI(state.profile);
      editForm.classList.add("hidden");
      showToast(`Saved registered profile for ${state.profile.full_name}`);
      GuideController.onProfileSaved();
    });

    const citySelect = document.getElementById("indiaCitySelect");
    if (citySelect) {
      citySelect.value = state.cityKey;
      citySelect.addEventListener("change", (e) => {
        const key = e.target.value;
        const c = INDIA_CITIES[key];
        if (!c) return;
        stopLiveGpsWatch();
        state.cityKey = key;
        localStorage.setItem("ls_city", key);
        state.coords = { lat: c.lat, lng: c.lng, label: c.name, accuracyM: null, source: "preset" };
        state.mapPan = { x: 0, y: 0 };
        updateLocationUI();
        addActivity(`Switched India region to ${c.name}`);
        persistLocationToServer(key, true);
        showToast(`Location set to ${c.name}`);
      });
    }
    document.getElementById("btnUseRealGps")?.addEventListener("click", syncRealGPS);

    const drawer = document.getElementById("appDrawer");
    const closeDrawer = () => drawer?.classList.add("hidden");
    document.getElementById("btnMenuDrawer")?.addEventListener("click", () => drawer?.classList.remove("hidden"));
    document.getElementById("btnCloseDrawer")?.addEventListener("click", closeDrawer);
    document.getElementById("drawerBackdrop")?.addEventListener("click", closeDrawer);

    document.getElementById("drawerSimAccident")?.addEventListener("click", () => {
      closeDrawer();
      triggerEmergencyScreen("Possible Accident Detected", "Alert sent to your emergency contacts.", "accident");
    });
    document.getElementById("drawerLiveTracking")?.addEventListener("click", () => {
      closeDrawer();
      showScreen("tracking");
    });
    document.getElementById("drawerVoiceTest")?.addEventListener("click", () => {
      closeDrawer();
      toggleVoiceActivate();
    });
    document.getElementById("drawerGpsSync")?.addEventListener("click", () => {
      closeDrawer();
      syncRealGPS();
    });
    document.getElementById("drawerOpenPermissions")?.addEventListener("click", () => {
      closeDrawer();
      PermissionsManager.openModal();
    });
    document.getElementById("drawerStartGuide")?.addEventListener("click", () => {
      closeDrawer();
      showScreen("home");
      GuideController.start();
    });

    const contactForm = document.getElementById("addContactForm");
    const contactPhoneInput = document.getElementById("contactPhoneInput");
    const contactPhoneWarning = document.getElementById("contactPhoneWarning");
    const contactDigitCounter = document.getElementById("contactDigitCounter");
    const contactPhoneWrap = contactPhoneInput?.closest(".phone-prefix-wrap");

    const validateIndiaContactPhone = (rawVal) => {
      let cleaned = String(rawVal || "").trim();
      if (cleaned.startsWith("+91")) {
        cleaned = cleaned.slice(3).trim();
      }
      const digits = cleaned.replace(/\D/g, "");
      if (digits.length > 10) {
        return {
          valid: false,
          digits,
          error: `Warning: Phone number has ${digits.length} digits. Only 10 digits allowed after +91.`
        };
      }
      if (digits.length < 10) {
        return {
          valid: false,
          digits,
          error: `Enter exactly 10 digits after +91 (${digits.length}/10 entered).`
        };
      }
      return {
        valid: true,
        digits,
        formatted: `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`
      };
    };

    const resetContactPhoneFeedback = () => {
      if (contactDigitCounter) {
        contactDigitCounter.textContent = "0 / 10";
        contactDigitCounter.classList.remove("valid", "over");
      }
      contactPhoneWarning?.classList.add("hidden");
      contactPhoneWrap?.classList.remove("invalid");
    };

    contactPhoneInput?.addEventListener("input", () => {
      const check = validateIndiaContactPhone(contactPhoneInput.value);
      const len = check.digits.length;
      if (contactDigitCounter) {
        contactDigitCounter.textContent = `${len} / 10`;
        contactDigitCounter.classList.toggle("valid", len === 10);
        contactDigitCounter.classList.toggle("over", len > 10);
      }
      if (len > 10) {
        if (contactPhoneWarning) {
          contactPhoneWarning.textContent = check.error;
          contactPhoneWarning.classList.remove("hidden");
        }
        contactPhoneWrap?.classList.add("invalid");
      } else {
        contactPhoneWarning?.classList.add("hidden");
        contactPhoneWrap?.classList.remove("invalid");
      }
    });

    document.getElementById("btnToggleAddContact")?.addEventListener("click", () => {
      contactForm?.classList.toggle("hidden");
      if (contactForm?.classList.contains("hidden")) {
        resetContactPhoneFeedback();
      }
      GuideController.onAddContactClicked();
    });
    document.getElementById("btnCancelAddContact")?.addEventListener("click", () => {
      contactForm?.reset();
      resetContactPhoneFeedback();
      contactForm?.classList.add("hidden");
    });
    contactForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("contactNameInput").value.trim();
      const rawPhone = contactPhoneInput.value.trim();
      const relation = document.getElementById("contactRelationInput").value;
      const level = document.getElementById("contactLevelInput").value;
      if (!name || !rawPhone) return;

      const phoneCheck = validateIndiaContactPhone(rawPhone);
      if (!phoneCheck.valid) {
        if (contactPhoneWarning) {
          contactPhoneWarning.textContent = phoneCheck.error;
          contactPhoneWarning.classList.remove("hidden");
        }
        contactPhoneWrap?.classList.add("invalid");
        showToast(phoneCheck.error);
        contactPhoneInput.focus();
        return;
      }

      const phone = phoneCheck.formatted;

      if (state.backendConnected) {
        try {
          const data = await apiRequest("/api/contacts", {
            method: "POST",
            body: JSON.stringify({ name, phone, relation, level })
          });
          state.contacts.push(data.contact);
          refreshActivitiesFromServer();
        } catch (err) {
          if (contactPhoneWarning) {
            contactPhoneWarning.textContent = err.message || "Failed to save contact";
            contactPhoneWarning.classList.remove("hidden");
          }
          showToast(err.message || "Failed to save contact");
          return;
        }
      } else {
        state.contacts.push({ id: Date.now(), name, phone, relation, level });
        addActivity(`Added emergency contact: ${name} (${phone})`);
      }

      saveJSON("ls_contacts", state.contacts);
      renderContacts();
      contactForm.reset();
      resetContactPhoneFeedback();
      contactForm.classList.add("hidden");
      showToast(`Added ${name} (${phone}) to Emergency Contacts`);
    });

    // India National Helplines -> Paste onto Dialpad + Copy + tel:
    const dialpadModal = document.getElementById("dialpadModal");
    const dialpadDisplay = document.getElementById("dialpadDisplay");
    const dialpadServiceLabel = document.getElementById("dialpadServiceLabel");
    const dialpadCallBtn = document.getElementById("dialpadCallBtn");

    const syncDialpadCallHref = () => {
      if (!dialpadDisplay || !dialpadCallBtn) return;
      const num = dialpadDisplay.value.trim() || "112";
      dialpadCallBtn.href = `tel:${num}`;
      dialpadCallBtn.textContent = `📞 Call ${num}`;
    };

    const openDialpadWithNumber = async (num, label = "Emergency Helpline") => {
      if (dialpadDisplay) dialpadDisplay.value = num;
      if (dialpadServiceLabel) {
        dialpadServiceLabel.textContent = `${label} (${num}) — Pasted to Dialpad`;
      }
      syncDialpadCallHref();
      dialpadModal?.classList.remove("hidden");
      SoundSystem.playTone(697, 0.09, "sine", 0.1, 0);

      try {
        await navigator.clipboard.writeText(num);
        showToast(`Pasted ${num} (${label}) to dialpad & copied!`);
      } catch {
        showToast(`Pasted ${num} (${label}) to dialpad!`);
      }
      addActivity(`Helpline ${num} (${label}) pasted to dialpad`, false, true);
    };

    document.querySelectorAll(".helpline-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const num = chip.dataset.helpline || chip.querySelector("strong")?.textContent.trim() || "112";
        const label = chip.dataset.helplineLabel || chip.querySelector("span")?.textContent.trim() || "Helpline";
        openDialpadWithNumber(num, label);
      });
    });

    const closeDialpad = () => dialpadModal?.classList.add("hidden");
    document.getElementById("btnCloseDialpad")?.addEventListener("click", closeDialpad);
    document.getElementById("dialpadBackdrop")?.addEventListener("click", closeDialpad);
    dialpadDisplay?.addEventListener("input", syncDialpadCallHref);

    document.querySelectorAll("#dialpadKeys .dial-key").forEach((keyBtn) => {
      keyBtn.addEventListener("click", () => {
        if (!dialpadDisplay) return;
        dialpadDisplay.value += keyBtn.dataset.digit || "";
        syncDialpadCallHref();
        vibrateDevice(18);
        SoundSystem.playTone(770, 0.06, "sine", 0.08, 0);
      });
    });

    document.getElementById("btnDialpadBackspace")?.addEventListener("click", () => {
      if (!dialpadDisplay) return;
      dialpadDisplay.value = dialpadDisplay.value.slice(0, -1);
      syncDialpadCallHref();
    });

    document.getElementById("btnDialpadClear")?.addEventListener("click", () => {
      if (!dialpadDisplay) return;
      dialpadDisplay.value = "";
      syncDialpadCallHref();
    });

    document.getElementById("btnDialpadCopy")?.addEventListener("click", async () => {
      const val = dialpadDisplay?.value.trim();
      if (!val) return;
      try {
        await navigator.clipboard.writeText(val);
        showToast(`Copied ${val} to clipboard`);
      } catch {
        showToast(`Number ready: ${val}`);
      }
    });

    document.getElementById("btnClearActivity")?.addEventListener("click", async () => {
      if (state.backendConnected) {
        try {
          await apiRequest("/api/activities", { method: "DELETE" });
        } catch {
          // Ignore error
        }
      }
      state.activities = [];
      saveJSON("ls_activities", state.activities);
      renderActivities();
      showToast("Activity log cleared");
    });
  }

  // ===================================================
  // DEVICE PERMISSIONS MANAGER (Location, Mic, Camera, Messages)
  // ===================================================
  const PermissionsManager = {
    states: {
      location: "prompt",
      microphone: "prompt",
      camera: "prompt",
      messages: localStorage.getItem("ls_msg_access") === "granted" ? "granted" : "prompt"
    },

    setBadge(kind, status) {
      this.states[kind] = status;
      const labels = {
        granted: "Allowed",
        prompt: "Ask / Needed",
        denied: "Blocked",
        unavailable: "Unavailable"
      };
      document.querySelectorAll(`[data-perm-status="${kind}"]`).forEach((el) => {
        el.textContent = labels[status] || "Ask / Needed";
        el.classList.remove("granted", "prompt", "denied");
        if (status === "granted") el.classList.add("granted");
        else if (status === "denied") el.classList.add("denied");
        else el.classList.add("prompt");
      });
      document.querySelectorAll(`[data-req-perm="${kind}"]`).forEach((btn) => {
        btn.textContent = status === "granted" ? "Allowed ✓" : "Allow";
      });
    },

    async querySingle(permName) {
      if (!navigator.permissions?.query) return "prompt";
      try {
        const res = await navigator.permissions.query({ name: permName });
        res.onchange = () => this.refreshStates();
        return res.state;
      } catch {
        return null;
      }
    },

    async refreshStates() {
      const geoState = await this.querySingle("geolocation");
      this.setBadge("location", navigator.geolocation ? geoState || "prompt" : "unavailable");

      const micState = await this.querySingle("microphone");
      this.setBadge(
        "microphone",
        navigator.mediaDevices?.getUserMedia ? micState || this.states.microphone : "unavailable"
      );

      const camState = await this.querySingle("camera");
      this.setBadge(
        "camera",
        navigator.mediaDevices?.getUserMedia ? camState || this.states.camera : "unavailable"
      );

      const savedMsg = localStorage.getItem("ls_msg_access") === "granted" ? "granted" : "prompt";
      this.setBadge("messages", savedMsg);
      updateMessageAccessBarUI();
    },

    async requestMessagesAccess() {
      localStorage.setItem("ls_msg_access", "granted");
      this.setBadge("messages", "granted");
      updateMessageAccessBarUI();
      addActivity("Message & SMS sending access allowed", false, true);
      showToast("Message access allowed! You can now send SOS SMS & WhatsApp alerts.");
      return "granted";
    },

    requestLocation() {
      return new Promise((resolve) => {
        if (!navigator.geolocation) {
          this.setBadge("location", "unavailable");
          showToast("Location hardware/API unavailable in this browser.");
          resolve("unavailable");
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            this.setBadge("location", "granted");
            state.coords = {
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              label: "Live GPS (India)",
              accuracyM: pos.coords.accuracy,
              source: "gps"
            };
            updateLocationUI();
            persistLocationToServer(null, true);
            addActivity(`Location permission granted (±${Math.round(pos.coords.accuracy)}m)`, false, true);
            showToast("Location (GPS) permission allowed!");
            resolve("granted");
          },
          (err) => {
            const status = err?.code === 1 ? "denied" : "prompt";
            this.setBadge("location", status);
            showToast(
              status === "denied"
                ? "Location blocked — allow it in browser site settings."
                : "Could not lock GPS fix right now."
            );
            resolve(status);
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
        );
      });
    },

    async requestMedia(kind) {
      if (!navigator.mediaDevices?.getUserMedia) {
        this.setBadge(kind, "unavailable");
        showToast(`${kind === "microphone" ? "Microphone" : "Camera"} API unavailable.`);
        return "unavailable";
      }
      const constraints =
        kind === "microphone"
          ? { audio: true }
          : { video: { facingMode: "environment" } };
      try {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        stream.getTracks().forEach((track) => track.stop());
        this.setBadge(kind, "granted");
        const label = kind === "microphone" ? "Microphone" : "Camera";
        addActivity(`${label} permission allowed`, false, true);
        showToast(`${label} permission allowed!`);
        return "granted";
      } catch (err) {
        const name = err?.name || "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError") {
          this.setBadge(kind, "denied");
          showToast(`${kind === "microphone" ? "Microphone" : "Camera"} blocked in site settings.`);
          return "denied";
        }
        if (name === "NotFoundError" || name === "DevicesNotFoundError") {
          this.setBadge(kind, "unavailable");
          showToast(`No ${kind} hardware detected on this device.`);
          return "unavailable";
        }
        this.setBadge(kind, "prompt");
        showToast(`Could not access ${kind}: ${name || "check device"}`);
        return "prompt";
      }
    },

    async requestPermission(kind) {
      if (kind === "location") return this.requestLocation();
      if (kind === "microphone" || kind === "camera") return this.requestMedia(kind);
      if (kind === "messages") return this.requestMessagesAccess();
      return "unavailable";
    },

    async requestAll() {
      const loc = await this.requestLocation();
      const mic = await this.requestMedia("microphone");
      const cam = await this.requestMedia("camera");
      const msg = await this.requestMessagesAccess();
      const grantedCount = [loc, mic, cam, msg].filter((s) => s === "granted").length;
      showToast(`Permissions checked: ${grantedCount}/4 allowed.`);
    },

    openModal() {
      this.refreshStates();
      document.getElementById("permissionsModal")?.classList.remove("hidden");
    },

    closeModal() {
      document.getElementById("permissionsModal")?.classList.add("hidden");
    },

    bind() {
      document.getElementById("btnProfileOpenPermModal")?.addEventListener("click", () => this.openModal());
      document.getElementById("btnClosePermissions")?.addEventListener("click", () => this.closeModal());
      document.getElementById("permissionsBackdrop")?.addEventListener("click", () => this.closeModal());
      document.getElementById("btnPermDone")?.addEventListener("click", () => this.closeModal());

      document.getElementById("btnAllowAllPermsProfile")?.addEventListener("click", () => this.requestAll());
      document.getElementById("btnAllowAllPermsModal")?.addEventListener("click", () => this.requestAll());

      document.querySelectorAll("[data-req-perm]").forEach((btn) => {
        btn.addEventListener("click", () => this.requestPermission(btn.dataset.reqPerm));
      });

      this.refreshStates();
    }
  };

  // ===================================================
  // 3D ANIMATED REALISTIC PANDA ONBOARDING GUIDE
  // ===================================================
  const GuideController = {
    step: null,
    action: "jump",
    highlightedEl: null,
    danceTimer: null,

    steps: {
      point_profile: {
        selector: '.nav-tab[data-screen="profile"]',
        message: "Tap Profile to set up your Medical ID!",
        placement: "above-right",
        action: "jump"
      },
      point_edit_profile: {
        selector: "#btnEditProfile",
        message: "Tap Edit to fill your name, phone & blood group!",
        placement: "left",
        action: "jump"
      },
      fill_profile_wait: {
        selector: '#editProfileForm button[type="submit"]',
        message: "Pick your Blood Group & fill examples, then tap Save!",
        placement: "below",
        action: "eat"
      },
      point_home: {
        selector: '.nav-tab[data-screen="home"]',
        message: "Saved! Now tap Home to continue!",
        placement: "above-left",
        action: "jump"
      },
      point_contacts: {
        selector: "#cardContacts",
        message: "Tap Contacts to open your SOS list!",
        placement: "above",
        action: "jump"
      },
      point_add_contact: {
        selector: "#btnToggleAddContact",
        message: "Tap Add Contacts to add a family emergency contact!",
        placement: "below-right",
        action: "jump"
      }
    },

    start() {
      localStorage.removeItem("ls_start_guide");
      clearTimeout(this.danceTimer);
      this.setStep("point_profile");
    },

    stop(markDone = true) {
      clearTimeout(this.danceTimer);
      this.step = null;
      this.clearHighlight();
      document.getElementById("guideCompanion")?.classList.add("hidden");
      if (markDone) {
        localStorage.setItem("ls_onboarding_done", "1");
      }
    },

    clearHighlight() {
      if (this.highlightedEl) {
        this.highlightedEl.classList.remove("guide-target-ring");
        this.highlightedEl = null;
      }
    },

    setAction(actionName, announce = false) {
      const valid = ["jump", "eat", "dance"].includes(actionName) ? actionName : "jump";
      this.action = valid;
      const pandaWrap = document.getElementById("panda3dWrap");
      if (pandaWrap) {
        pandaWrap.classList.remove("action-jump", "action-eat", "action-dance");
        pandaWrap.classList.add(`action-${valid}`);
      }
      document.querySelectorAll(".panda-act-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.pandaAction === valid);
      });
      if (announce) {
        const captions = {
          jump: "Boing! Panda jumping on button!",
          eat: "Nom nom! Panda eating sugarcane!",
          dance: "Yay! Panda happy dance!"
        };
        showToast(captions[valid]);
      }
    },

    cycleAction() {
      const order = ["jump", "eat", "dance"];
      const next = order[(order.indexOf(this.action) + 1) % order.length];
      this.setAction(next, true);
    },

    setStep(stepName) {
      const cfg = this.steps[stepName];
      if (!cfg) {
        this.stop(true);
        return;
      }
      this.step = stepName;
      this.setAction(cfg.action || "jump", false);
      const msgEl = document.getElementById("guideMessageText");
      if (msgEl) msgEl.textContent = cfg.message;
      requestAnimationFrame(() => this.positionAtCurrentTarget());
    },

    positionAtCurrentTarget() {
      if (!this.step) return;
      const cfg = this.steps[this.step];
      const companion = document.getElementById("guideCompanion");
      const pandaWrap = document.getElementById("panda3dWrap");
      const target = document.querySelector(cfg.selector);

      if (!companion || !target || target.offsetParent === null) {
        companion?.classList.add("hidden");
        return;
      }

      this.clearHighlight();
      target.classList.add("guide-target-ring");
      this.highlightedEl = target;

      companion.classList.remove("hidden");

      if (cfg.placement === "below") {
        target.scrollIntoView({ block: "center" });
      }

      const rect = target.getBoundingClientRect();
      const compRect = companion.getBoundingClientRect();
      const compW = compRect.width || 220;
      const compH = compRect.height || 144;

      let left = rect.left + rect.width / 2 - compW / 2;
      let top = rect.top - compH + 6;

      if (cfg.placement === "left") {
        left = rect.left - compW + 16;
        top = rect.top + rect.height / 2 - compH / 2 - 6;
      } else if (cfg.placement === "below") {
        left = rect.left + rect.width / 2 - compW / 2;
        top = rect.bottom + 6;
      } else if (cfg.placement === "below-right") {
        left = rect.right - compW + 4;
        top = rect.bottom + 8;
      } else if (cfg.placement === "above-right") {
        left = rect.right - compW + 10;
        top = rect.top - compH + 6;
      } else if (cfg.placement === "above-left") {
        left = rect.left - 8;
        top = rect.top - compH + 6;
      }

      // Clamp cleanly inside viewport
      left = Math.max(10, Math.min(window.innerWidth - compW - 10, left));
      top = Math.max(10, Math.min(window.innerHeight - compH - 10, top));

      companion.style.left = `${Math.round(left)}px`;
      companion.style.top = `${Math.round(top)}px`;
    },

    onScreenChange(screenName) {
      if (!this.step) return;
      if (this.step === "point_profile" && screenName === "profile") {
        setTimeout(() => this.setStep("point_edit_profile"), 160);
      } else if (this.step === "point_home" && screenName === "home") {
        setTimeout(() => this.setStep("point_contacts"), 160);
      } else if (this.step === "point_contacts" && screenName === "alerts") {
        setTimeout(() => this.setStep("point_add_contact"), 160);
      } else {
        setTimeout(() => this.positionAtCurrentTarget(), 160);
      }
    },

    onEditOpened() {
      if (this.step === "point_edit_profile") {
        setTimeout(() => this.setStep("fill_profile_wait"), 120);
      }
    },

    onBloodSelected(bloodLabel) {
      if (this.step === "fill_profile_wait") {
        const msgEl = document.getElementById("guideMessageText");
        if (msgEl) msgEl.textContent = `${bloodLabel} selected! Now tap Save Details!`;
        requestAnimationFrame(() => this.positionAtCurrentTarget());
      }
    },

    onProfileSaved() {
      if (this.step === "fill_profile_wait" || this.step === "point_edit_profile") {
        this.setAction("dance", false);
        const msgEl = document.getElementById("guideMessageText");
        if (msgEl) msgEl.textContent = "Yay! Saved! *happy panda dance*";
        clearTimeout(this.danceTimer);
        this.danceTimer = setTimeout(() => {
          if (this.step === "fill_profile_wait" || this.step === "point_edit_profile") {
            this.setStep("point_home");
          }
        }, 950);
      }
    },

    onAddContactClicked() {
      if (this.step === "point_add_contact") {
        this.setAction("dance", false);
        const msgEl = document.getElementById("guideMessageText");
        if (msgEl) msgEl.textContent = "Woohoo! Setup complete! 🎵";
        clearTimeout(this.danceTimer);
        this.danceTimer = setTimeout(() => {
          this.stop(true);
          showToast("Setup guide complete! Fill your +91 contact details anytime.");
        }, 1250);
      }
    }
  };

  function vibrateDevice(pattern) {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try {
        navigator.vibrate(pattern);
      } catch {
        // Ignore on unsupported contexts
      }
    }
  }

  // ===================================================
  // MOBILE PWA INSTALL, OFFLINE CACHE & CRASH SENSORS
  // ===================================================
  const MobileAppManager = {
    deferredPrompt: null,
    motionEnabled: false,
    lastCrashMs: 0,
    motionHandler: null,

    isStandalone() {
      return (
        window.matchMedia?.("(display-mode: standalone)").matches ||
        window.navigator.standalone === true
      );
    },

    updateInstallUI() {
      const badge = document.getElementById("pwaInstallBadge");
      const btn = document.getElementById("btnInstallAppProfile");
      const drawerBtn = document.getElementById("drawerInstallApp");
      const note = document.getElementById("pwaInstallNote");

      if (this.isStandalone()) {
        if (badge) {
          badge.textContent = "Installed ✓";
          badge.className = "perm-badge granted";
        }
        if (btn) btn.textContent = "Installed";
        if (drawerBtn) drawerBtn.textContent = "📱 Running as Installed App ✓";
        if (note) note.textContent = "Running in standalone Mobile App mode with offline SMS cache.";
        return;
      }

      if (this.deferredPrompt) {
        if (badge) {
          badge.textContent = "Ready to Install";
          badge.className = "perm-badge granted";
        }
        if (btn) btn.textContent = "Install Now";
        if (drawerBtn) drawerBtn.textContent = "📲 Install Mobile App (1-Tap)";
      } else {
        if (badge) {
          badge.textContent = "Web App";
          badge.className = "perm-badge prompt";
        }
        if (btn) btn.textContent = "Install App";
        if (drawerBtn) drawerBtn.textContent = "📲 Install Mobile App (PWA)";
      }
    },

    openInstallGuide() {
      const modal = document.getElementById("installGuideModal");
      const hint = document.getElementById("installOriginHint");
      if (hint) {
        const isLocal = location.hostname === "localhost" || location.hostname === "127.0.0.1";
        if (location.protocol === "http:" && !isLocal) {
          hint.textContent =
            "On HTTP LAN IP, use Safari Share → Add to Home Screen (iPhone) or Chrome menu → Add to Home screen (Android). Native Chrome 1-tap install activates automatically on HTTPS or localhost.";
        } else {
          hint.textContent =
            "Use Chrome menu → Install Life Shield or Safari Share → Add to Home Screen to launch full-screen offline.";
        }
      }
      modal?.classList.remove("hidden");
    },

    closeInstallGuide() {
      document.getElementById("installGuideModal")?.classList.add("hidden");
    },

    async promptInstall() {
      if (this.isStandalone()) {
        showToast("Life Shield is already running as an installed mobile app!");
        return;
      }
      if (this.deferredPrompt) {
        try {
          this.deferredPrompt.prompt();
          const result = await this.deferredPrompt.userChoice;
          if (result?.outcome === "accepted") {
            showToast("Installing Life Shield to your Home Screen...");
          }
          this.deferredPrompt = null;
          this.updateInstallUI();
          return;
        } catch {
          // Fall back to instructions modal
        }
      }
      this.openInstallGuide();
    },

    updateMotionUI() {
      const badge = document.getElementById("motionSensorBadge");
      const btn = document.getElementById("btnEnableMotionSensor");
      if (!badge || !btn) return;
      if (this.motionEnabled) {
        badge.textContent = "Active";
        badge.className = "perm-badge granted";
        btn.textContent = "Disable";
      } else {
        badge.textContent = "Standby";
        badge.className = "perm-badge";
        btn.textContent = "Enable";
      }
    },

    async toggleMotionSensor() {
      if (this.motionEnabled) {
        if (this.motionHandler) {
          window.removeEventListener("devicemotion", this.motionHandler);
        }
        this.motionEnabled = false;
        this.updateMotionUI();
        showToast("Phone crash motion sensor paused.");
        return;
      }

      if (typeof DeviceMotionEvent === "undefined") {
        showToast("Accelerometer sensors require a mobile device.");
        return;
      }

      if (typeof DeviceMotionEvent.requestPermission === "function") {
        try {
          const perm = await DeviceMotionEvent.requestPermission();
          if (perm !== "granted") {
            showToast("Motion permission denied. Allow Motion & Orientation in settings.");
            return;
          }
        } catch {
          showToast("Motion permission prompt was dismissed.");
          return;
        }
      }

      this.motionHandler = (event) => {
        const acc = event.accelerationIncludingGravity || event.acceleration;
        if (!acc) return;
        const mag = Math.hypot(acc.x || 0, acc.y || 0, acc.z || 0);
        // Sudden >27 m/s² (~2.75g) spike triggers auto-countdown unless recently triggered
        const now = Date.now();
        if (mag > 27.0 && now - this.lastCrashMs > 20000 && !state.emergencyTimer) {
          this.lastCrashMs = now;
          vibrateDevice([250, 100, 250]);
          triggerEmergencyScreen(
            "Possible Accident Detected (Phone Sensor)",
            `High G-force impact (${(mag / 9.81).toFixed(1)}g) detected. Alerting contacts.`,
            "accident"
          );
        }
      };

      window.addEventListener("devicemotion", this.motionHandler);
      this.motionEnabled = true;
      this.updateMotionUI();
      showToast("Phone impact sensor active! Monitors >2.7g crash forces.");
    },

    registerServiceWorker() {
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker
          .register("sw.js", { scope: "/" })
          .catch(() => {
            // Silent fallback when unavailable
          });
      }
    },

    bind() {
      this.registerServiceWorker();
      this.updateInstallUI();
      this.updateMotionUI();

      window.addEventListener("beforeinstallprompt", (e) => {
        e.preventDefault();
        this.deferredPrompt = e;
        this.updateInstallUI();
      });

      window.addEventListener("appinstalled", () => {
        this.deferredPrompt = null;
        this.updateInstallUI();
        showToast("Life Shield installed on your device!");
      });

      document.getElementById("btnInstallAppProfile")?.addEventListener("click", () => {
        this.promptInstall();
      });
      document.getElementById("drawerInstallApp")?.addEventListener("click", () => {
        document.getElementById("appDrawer")?.classList.add("hidden");
        this.promptInstall();
      });
      document.getElementById("btnEnableMotionSensor")?.addEventListener("click", () => {
        this.toggleMotionSensor();
      });
      document.getElementById("btnCloseInstallGuide")?.addEventListener("click", () => {
        this.closeInstallGuide();
      });
      document.getElementById("btnInstallGuideOk")?.addEventListener("click", () => {
        this.closeInstallGuide();
      });
      document.getElementById("installGuideBackdrop")?.addEventListener("click", () => {
        this.closeInstallGuide();
      });
    },
  };

  // Initialize
  function init() {
    applyProfileToUI(state.profile);
    applyLanguage(state.lang, false);
    updateLocationUI();
    renderContacts();
    renderActivities();
    syncClock();
    setInterval(syncClock, 15000);
    initMapInteractions();
    bindEvents();
    PermissionsManager.bind();
    MobileAppManager.bind();
    hydrateFromBackend();

    document.getElementById("panda3dWrap")?.addEventListener("click", () => {
      GuideController.cycleAction();
    });
    document.querySelectorAll(".panda-act-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        GuideController.setAction(btn.dataset.pandaAction, true);
      });
    });
    window.addEventListener("resize", () => GuideController.positionAtCurrentTarget());
    document.querySelectorAll(".app-screen").forEach((scr) => {
      scr.addEventListener("scroll", () => GuideController.positionAtCurrentTarget(), { passive: true });
    });

    const params = new URLSearchParams(window.location.search);
    const reqScreen = params.get("screen");
    if (reqScreen && ["home", "tracking", "alerts", "activity", "profile"].includes(reqScreen)) {
      showScreen(reqScreen);
    }
    if (params.get("action") === "sos") {
      setTimeout(() => startSosCountdown(), 240);
    }

    const shouldStartGuide =
      params.get("guide") === "1" ||
      localStorage.getItem("ls_start_guide") === "1" ||
      !localStorage.getItem("ls_onboarding_done");
    if (shouldStartGuide) {
      setTimeout(() => GuideController.start(), 320);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
