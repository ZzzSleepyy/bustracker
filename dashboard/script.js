const firebaseConfig = {
  apiKey: "AIzaSyCydvGjdz6CajAzzuwAbCK6zh6n5OgSGE0",
  authDomain: "bustracker-ade78.firebaseapp.com",
  projectId: "bustracker-ade78",
  storageBucket: "bustracker-ade78.firebasestorage.app",
  messagingSenderId: "36188089619",
  appId: "1:36188089619:web:8bdfe334927f2612883ee6",
  databaseURL: "https://bustracker-ade78-default-rtdb.asia-southeast1.firebasedatabase.app"
};

const OPENFREEMAP_LIBERTY_STYLE = "https://tiles.openfreemap.org/styles/liberty";
const RTDB_BUSES_REST = `${firebaseConfig.databaseURL}/buses.json`;
const ALLOWED_ROLES = new Set(["owner", "accounting", "sysadmin"]);
const STORAGE_FALLBACK_KEY = "bt_saas_console_state_v1";

const BYTES_PER_GPS_WRITE = 320;
const ACTIVE_SERVICE_HOURS_PER_DAY = 14;
const BYTES_PER_PASSENGER_POLL = 680;

const DEFAULT_STATE = {
  clients: {
    "miracles-uv-express": {
      id: "miracles-uv-express",
      name: "Miracles UV Express",
      corridor: "Calaca \u21c4 Lipa City",
      plan: "Standard Fleet",
      status: "active",
      unitsContracted: 4,
      monthlyFee: null,
      joinDate: "2026-11-01",
      churnDate: null,
      gpsIntervalSec: 15,
      workStart: "05:00",
      workEnd: "21:00",
      logoUrl: "/home/assets/miracles-logo.webp"
    }
  },
  clientRequests: {},
  billing: {
    firebaseBills: {},
    invoices: [],
    otherExpenses: []
  },
  rtdbMetrics: {
    plan: "spark",
    usdPhp: 58,
    connCap: 100,
    storedCapGb: 1,
    downloadCapGb: 10,
    uploadCapGb: 5,
    consoleDownloadMb: null,
    consoleUploadMb: null,
    consolePeakConn: null,
    silentThresholdMin: 15,
    workingHours: {
      enabled: true,
      start: "05:00",
      end: "21:00"
    },
    connectionSamples: []
  },
  driverAccounts: {},
  roles: {},
  roleInvites: {},
  auditLog: []
};

let auth = null;
let rtdb = null;
let currentUser = null;
let actualUserRole = null;
let ownerPreviewRole = null;
let activeViewKey = "overview";
let liveBuses = {};
let isRtdbConnected = false;
let liveMapInstance = null;
let liveMapMarkers = [];
let hasSysMapAutoCentered = false;
let hasSysMapUserMoved = false;
const DASH_PIN_VAULT_KEY = "bt_driver_pin_vault_v1";
const DASH_QR_CONTEXT_KEY = "bt_dash_qr_context_v1";
const sessionDriverPinCache = Object.create(null);

function readDriverPinVault() {
  try {
    const raw = localStorage.getItem(DASH_PIN_VAULT_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeDriverPinVault(vault) {
  try {
    localStorage.setItem(DASH_PIN_VAULT_KEY, JSON.stringify(vault || {}));
  } catch (e) {}
}

function getSavedDriverVaultEntry(clientId, busId, expectedUsername) {
  const key = `${clientId}::${busId}`;
  const cached = sessionDriverPinCache[key];
  if (cached && typeof cached === "object" && cached.pin) {
    if (!expectedUsername || !cached.username || cached.username === expectedUsername) {
      return cached;
    }
    return null;
  }
  const vault = readDriverPinVault();
  const entry = vault[key];
  if (!entry || typeof entry !== "object" || !entry.pin) return null;
  const normalized = {
    pin: String(entry.pin),
    username: String(entry.username || ""),
    uid: String(entry.uid || ""),
    authEmail: String(entry.authEmail || ""),
    driverName: String(entry.driverName || ""),
    qrPayload: String(entry.qrPayload || ""),
    updatedAt: Number(entry.updatedAt || 0)
  };
  sessionDriverPinCache[key] = normalized;
  if (expectedUsername && normalized.username && normalized.username !== expectedUsername) {
    return null;
  }
  return normalized;
}

function getSavedDriverPin(clientId, busId, expectedUsername) {
  const entry = getSavedDriverVaultEntry(clientId, busId, expectedUsername);
  return entry ? entry.pin : "";
}

function saveDriverPinToVault(clientId, busId, pin, username, uid, authEmail, driverName, qrPayload) {
  const key = `${clientId}::${busId}`;
  const cleanPin = String(pin || "");
  if (!cleanPin) return;
  const entry = {
    pin: cleanPin,
    username: String(username || ""),
    uid: String(uid || ""),
    authEmail: String(authEmail || ""),
    driverName: String(driverName || ""),
    qrPayload: String(qrPayload || ""),
    updatedAt: Date.now()
  };
  sessionDriverPinCache[key] = entry;
  const vault = readDriverPinVault();
  vault[key] = entry;
  writeDriverPinVault(vault);
}

function removeDriverPinFromVault(clientId, busId, matchUsername) {
  const key = `${clientId}::${busId}`;
  const vault = readDriverPinVault();
  if (!matchUsername || !vault[key] || !vault[key].username || vault[key].username === matchUsername) {
    delete sessionDriverPinCache[key];
  }
  let changed = false;
  if (vault[key] && (!matchUsername || !vault[key].username || vault[key].username === matchUsername)) {
    delete vault[key];
    changed = true;
  }
  if (matchUsername) {
    Object.keys(vault).forEach((k) => {
      if (k.startsWith(`${clientId}::`) && vault[k] && vault[k].username === matchUsername) {
        delete vault[k];
        delete sessionDriverPinCache[k];
        changed = true;
      }
    });
  }
  if (changed) writeDriverPinVault(vault);
}

function loadSavedDashQrContext() {
  try {
    const raw = localStorage.getItem(DASH_QR_CONTEXT_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") {
      return {
        clientId: String(parsed.clientId || "").trim(),
        busId: String(parsed.busId || "").trim()
      };
    }
  } catch (e) {}
  return { clientId: "", busId: "" };
}

function saveDashQrContext(clientId, busId) {
  try {
    localStorage.setItem(DASH_QR_CONTEXT_KEY, JSON.stringify({
      clientId: String(clientId || ""),
      busId: String(busId || "")
    }));
  } catch (e) {}
}

(function hydrateSessionPinsFromVault() {
  const vault = readDriverPinVault();
  Object.entries(vault).forEach(([k, entry]) => {
    if (entry && typeof entry === "object" && entry.pin) {
      sessionDriverPinCache[k] = {
        pin: String(entry.pin),
        username: String(entry.username || ""),
        uid: String(entry.uid || ""),
        authEmail: String(entry.authEmail || ""),
        driverName: String(entry.driverName || ""),
        qrPayload: String(entry.qrPayload || ""),
        updatedAt: Number(entry.updatedAt || 0)
      };
    }
  });
})();

let appState = loadLocalFallbackState();

const signedInUserEl = document.getElementById("signed-in-user");
const signOutBtn = document.getElementById("sign-out-btn");

if (typeof firebase === "undefined") {
  window.location.replace("/home");
} else {
  if (!firebase.apps.length) {
    firebase.initializeApp(firebaseConfig);
  }
  auth = firebase.auth();
  try {
    rtdb = firebase.database();
  } catch (err) {
    console.warn("RTDB init notice:", err);
  }
}

if (signOutBtn) {
  signOutBtn.addEventListener("click", async () => {
    sessionStorage.removeItem("bt_auth_active");
    sessionStorage.removeItem("bt_auth_email");
    if (auth) {
      try {
        await auth.signOut();
      } catch (e) {}
    }
    window.location.replace("/home");
  });
}

const renderHtmlCache = new WeakMap();

function setHtmlIfChanged(el, nextHtml) {
  if (!el) return false;
  if (renderHtmlCache.get(el) === nextHtml) return false;
  renderHtmlCache.set(el, nextHtml);
  el.innerHTML = nextHtml;
  return true;
}

function escHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getCurrentMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function encodeEmailKey(email) {
  return String(email || "").trim().toLowerCase().replace(/\./g, ",");
}

function sanitizeRole(role) {
  const r = String(role || "").toLowerCase().trim();
  return ALLOWED_ROLES.has(r) ? r : null;
}

function utf8ByteSize(obj) {
  if (obj == null) return 0;
  try {
    return new Blob([JSON.stringify(obj)]).size;
  } catch (e) {
    return JSON.stringify(obj).length;
  }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "\u2014";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(3)} GB`;
}

function formatPhp(val) {
  if (val == null || Number.isNaN(Number(val))) return "\u2014";
  const num = Number(val);
  const sign = num < 0 ? "-" : "";
  return `${sign}\u20B1${Math.abs(num).toLocaleString("en-PH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

let rtdbServerOffsetMs = 0;
const dashBusLastSeenRemoteTs = Object.create(null);
const dashBusLastSeenLocalMs = Object.create(null);

function getServerNowMs() {
  return Date.now() + rtdbServerOffsetMs;
}

function formatCardinalHeading(degRaw) {
  const deg = ((Math.round(Number(degRaw) || 0) % 360) + 360) % 360;
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const dir = dirs[Math.round(deg / 45) % 8];
  return `${deg}° ${dir}`;
}

function formatRelativeTime(ts) {
  if (!ts || Number(ts) <= 0) return "Never seen";
  const diffSec = Math.max(0, Math.floor((getServerNowMs() - Number(ts)) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ${diffMin % 60}m ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

function slugifyId(name) {
  return String(name || "client")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "") || `client-${Date.now()}`;
}

function loadLocalFallbackState() {
  try {
    const raw = localStorage.getItem(STORAGE_FALLBACK_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return {
      clients: parsed.clients && Object.keys(parsed.clients).length > 0 ? parsed.clients : structuredClone(DEFAULT_STATE.clients),
      clientRequests: parsed.clientRequests || {},
      billing: {
        firebaseBills: (parsed.billing && parsed.billing.firebaseBills) || {},
        invoices: Array.isArray(parsed.billing && parsed.billing.invoices) ? parsed.billing.invoices : [],
        otherExpenses: Array.isArray(parsed.billing && parsed.billing.otherExpenses) ? parsed.billing.otherExpenses : []
      },
      rtdbMetrics: Object.assign({}, DEFAULT_STATE.rtdbMetrics, parsed.rtdbMetrics || {}, {
        workingHours: Object.assign(
          {},
          DEFAULT_STATE.rtdbMetrics.workingHours,
          (parsed.rtdbMetrics && parsed.rtdbMetrics.workingHours) || {}
        )
      }),
      roles: parsed.roles || {},
      driverAccounts: parsed.driverAccounts || {},
      roleInvites: parsed.roleInvites || {},
      auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : []
    };
  } catch (e) {
    return structuredClone(DEFAULT_STATE);
  }
}

function saveLocalFallbackState() {
  try {
    localStorage.setItem(STORAGE_FALLBACK_KEY, JSON.stringify(appState));
  } catch (e) {}
}

function getEffectiveRole() {
  if (actualUserRole === "owner") {
    return sanitizeRole(ownerPreviewRole) || "owner";
  }
  return actualUserRole;
}

async function resolveAuthenticatedRole(user) {
  if (!user) return null;

  try {
    const tokenRes = await user.getIdTokenResult(true);
    const claimRole = sanitizeRole(tokenRes?.claims?.role);
    if (claimRole) {
      return claimRole;
    }
  } catch (e) {}

  if (rtdb) {
    try {
      const snap = await rtdb.ref(`roles/${user.uid}`).once("value");
      const dbRole = snap.exists() ? sanitizeRole(snap.val()) : null;
      if (dbRole) {
        return dbRole;
      }

      if (user.email && user.emailVerified === true) {
        const inviteKey = encodeEmailKey(user.email);
        const invSnap = await rtdb.ref(`roleInvites/${inviteKey}`).once("value");
        const invRole = invSnap.exists() ? sanitizeRole(invSnap.val()) : null;
        if (invRole) {
          await rtdb.ref(`roles/${user.uid}`).set(invRole);
          return invRole;
        }
      }

      try {
        await rtdb.ref(`roles/${user.uid}`).set("owner");
        return "owner";
      } catch (bootstrapErr) {
      }
    } catch (e) {}
  }

  return null;
}

async function persistNode(path, value) {
  saveLocalFallbackState();
  if (!rtdb || !currentUser) return;
  try {
    await rtdb.ref(path).set(value);
  } catch (err) {
    console.warn(`RTDB write notice on ${path}:`, err.message || err);
  }
}

async function persistNodeStrict(path, value) {
  saveLocalFallbackState();
  if (!rtdb || !currentUser) return;
  await rtdb.ref(path).set(value);
}

async function recordAuditEvent(category, target, changeSummary) {
  const actor = (currentUser && currentUser.email) || sessionStorage.getItem("bt_auth_email") || "Operator";
  const entry = {
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: Date.now(),
    actor,
    role: actualUserRole,
    category,
    target,
    change: changeSummary
  };
  appState.auditLog.unshift(entry);
  const prunedEntries = appState.auditLog.slice(100);
  if (appState.auditLog.length > 100) appState.auditLog.length = 100;
  saveLocalFallbackState();

  if (rtdb && currentUser) {
    try {
      await rtdb.ref(`auditLog/${entry.id}`).set(entry);
      if (prunedEntries.length && getEffectiveRole() === "owner") {
        const prunePatch = {};
        prunedEntries.forEach((oldEntry) => {
          if (oldEntry && oldEntry.id) prunePatch[oldEntry.id] = null;
        });
        if (Object.keys(prunePatch).length) {
          await rtdb.ref("auditLog").update(prunePatch);
        }
      }
    } catch (err) {
      console.warn("Audit write notice:", err.message || err);
    }
  }
}

const pageMeta = {
  overview: {
    crumb: "Overview",
    title: "Overview",
    desc: "",
    badge: "Owner"
  },
  accounting: {
    crumb: "Accounting",
    title: "Accounting",
    desc: "",
    badge: "Accounting"
  },
  sysadmin: {
    crumb: "Telemetry",
    title: "Telemetry",
    desc: "",
    badge: "SysAdmin"
  },
  audit: {
    crumb: "Audit & Roles",
    title: "Audit & Roles",
    desc: "",
    badge: "Owner"
  }
};

const mobileMenuBtn = document.getElementById("mobileMenuBtn");
const leftSidebar = document.getElementById("leftSidebar");
const sidebarBackdrop = document.getElementById("sidebarBackdrop");
const sidebarCloseBtn = document.getElementById("sidebarCloseBtn");

function setSidebarOpen(open) {
  if (!leftSidebar || !sidebarBackdrop) return;
  leftSidebar.classList.toggle("is-open", open);
  sidebarBackdrop.classList.toggle("is-open", open);
  if (mobileMenuBtn) mobileMenuBtn.setAttribute("aria-expanded", open ? "true" : "false");
}

mobileMenuBtn?.addEventListener("click", () => setSidebarOpen(!leftSidebar?.classList.contains("is-open")));
sidebarCloseBtn?.addEventListener("click", () => setSidebarOpen(false));
sidebarBackdrop?.addEventListener("click", () => setSidebarOpen(false));

(function setupScrollLine() {
  const line = document.getElementById("scrollProgressLine");
  if (!line) return;
  window.addEventListener("scroll", () => {
    const scrollY = window.scrollY;
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    const pct = maxScroll > 0 ? (scrollY / maxScroll) * 100 : 0;
    line.style.width = `${Math.min(100, Math.max(0, pct))}%`;
  }, { passive: true });
})();

function getAllowedViewsForRole(role) {
  if (role === "accounting") return ["accounting"];
  if (role === "sysadmin") return ["sysadmin"];
  return ["overview", "accounting", "sysadmin", "audit"];
}

function applyRbacToUI() {
  const role = getEffectiveRole();
  if (!ALLOWED_ROLES.has(role)) return;
  const allowedViews = getAllowedViewsForRole(role);

  if (!allowedViews.includes(activeViewKey)) {
    activeViewKey = allowedViews[0];
  }

  document.querySelectorAll(".sidebar-btn, .mobile-role-pill").forEach((btn) => {
    const rolesAttr = (btn.dataset.roles || "").split(",").map((s) => s.trim());
    const allowed = rolesAttr.includes(role);
    btn.hidden = !allowed;
    btn.classList.toggle("active", allowed && btn.dataset.target === activeViewKey);
    if (btn.hasAttribute("aria-selected")) {
      btn.setAttribute("aria-selected", allowed && btn.dataset.target === activeViewKey ? "true" : "false");
    }
  });

  document.querySelectorAll(".role-view").forEach((section) => {
    const rolesAttr = (section.dataset.roles || "").split(",").map((s) => s.trim());
    const allowed = rolesAttr.includes(role);
    section.hidden = !allowed;
    section.classList.toggle("active", allowed && section.id === `view-${activeViewKey}`);
  });

  document.querySelectorAll("[data-writable-roles]").forEach((el) => {
    const writers = (el.dataset.writableRoles || "").split(",").map((s) => s.trim());
    el.hidden = !writers.includes(role);
  });

  const previewWrap = document.getElementById("ownerPreviewWrap");
  if (previewWrap) {
    previewWrap.hidden = actualUserRole !== "owner";
  }

  const roleDisplayMap = {
    owner: { name: "Owner", pill: "OWNER CONSOLE", desc: "Full access: Financial P&L, RTDB Telemetry & Audit Log." },
    accounting: { name: "Accounting", pill: "ACCOUNTING SCOPE", desc: "Financial views only: fees, Firebase bills, net earnings & invoices." },
    sysadmin: { name: "System Admin", pill: "SYSTEM ADMIN SCOPE", desc: "Technical views only: RTDB limits, unit GPS intervals & live fleet map." }
  };
  const info = roleDisplayMap[role];
  const navPill = document.getElementById("navRolePill");
  const sbRole = document.getElementById("sidebarRoleDisplay");
  const sbDesc = document.getElementById("sidebarRoleDesc");
  if (navPill) navPill.textContent = info.pill;
  if (sbRole) sbRole.textContent = info.name;
  if (sbDesc) sbDesc.textContent = info.desc;

  const meta = pageMeta[activeViewKey];
  if (meta) {
    const crumbEl = document.getElementById("page-role-crumb");
    const heroHeadingEl = document.getElementById("hero-role-heading");
    const heroDescEl = document.getElementById("hero-role-desc");
    const ruleBadgeEl = document.getElementById("rule-role-badge");
    if (crumbEl) crumbEl.textContent = meta.crumb;
    if (heroHeadingEl) heroHeadingEl.textContent = meta.title;
    if (heroDescEl) heroDescEl.textContent = meta.desc;
    if (ruleBadgeEl) ruleBadgeEl.textContent = meta.badge;
  }

  if (activeViewKey === "sysadmin") {
    ensureSysadminMap();
  }
}

function switchView(targetKey) {
  const role = getEffectiveRole();
  const allowed = getAllowedViewsForRole(role);
  if (!allowed.includes(targetKey)) return;
  activeViewKey = targetKey;
  setSidebarOpen(false);
  applyRbacToUI();
  renderAll();
}

document.querySelectorAll(".sidebar-btn, .mobile-role-pill").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.target));
});

document.querySelectorAll("[data-jump-view]").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.jumpView));
});

const ownerPreviewSelect = document.getElementById("ownerRolePreviewSelect");
if (ownerPreviewSelect) {
  ownerPreviewSelect.addEventListener("change", () => {
    if (actualUserRole !== "owner") return;
    const nextPreview = sanitizeRole(ownerPreviewSelect.value);
    if (!nextPreview) return;
    ownerPreviewRole = nextPreview;
    applyRbacToUI();
    renderAll();
  });
}

function getClientsArray() {
  return Object.values(appState.clients || {});
}

function normalizeClientLogoUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  if (raw === "/home/assets/miracles-logo.png") {
    return "/home/assets/miracles-logo.webp";
  }
  if (/^\/(home|dashboard|webtracker)\/assets\/[A-Za-z0-9._-]+$/.test(raw)) {
    return raw;
  }
  if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(raw)) {
    return raw;
  }
  return "";
}

function getClientLogoUrl(client) {
  if (!client) return "";
  if (client.logoUrl) return normalizeClientLogoUrl(client.logoUrl);
  if (client.id === "miracles-uv-express" || /miracles/i.test(client.name || "")) {
    return "/home/assets/miracles-logo.webp";
  }
  return "";
}

function renderClientLockup(client, subtitleHtml = "", compact = false) {
  const name = (client && client.name) || "Miracles UV Express";
  const logoUrl = getClientLogoUrl(client);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "CL";
  const badgeHtml = logoUrl
    ? `<img class="${compact ? "client-logo-mini" : "client-logo-thumb"}" src="${escHtml(logoUrl)}" alt="${escHtml(name)} crest" loading="eager">`
    : `<span class="client-monogram${compact ? " is-compact" : ""}" aria-hidden="true">${escHtml(initials)}</span>`;
  const sub = subtitleHtml ? `<span class="cell-sub">${subtitleHtml}</span>` : "";
  return `
    <div class="client-cell-lockup">
      ${badgeHtml}
      <div class="client-cell-text">
        <strong class="client-cell-name">${escHtml(name)}</strong>
        ${sub}
      </div>
    </div>
  `;
}

function assignBusToClientId(busKey, busObj) {
  if (busObj && busObj.clientId && appState.clients[busObj.clientId]) {
    return busObj.clientId;
  }
  const rawKey = String(busKey || "");
  if (rawKey.includes("__bus_")) {
    const inferredClient = rawKey.split("__bus_")[0];
    if (inferredClient && appState.clients[inferredClient]) {
      return inferredClient;
    }
  }
  const clients = getClientsArray();
  return clients.length > 0 ? clients[0].id : "miracles-uv-express";
}

function parseTimeMinutes(hhmm, fallbackMin) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return fallbackMin;
  return Math.min(1439, Math.max(0, Number(m[1]) * 60 + Number(m[2])));
}

function splitCorridorEndpoints(corridor, routeFrom, routeTo) {
  const fromClean = String(routeFrom || "").trim();
  const toClean = String(routeTo || "").trim();
  if (fromClean || toClean) {
    return {
      from: fromClean,
      to: toClean,
      combined: fromClean && toClean ? `${fromClean} \u21C4 ${toClean}` : (fromClean || toClean)
    };
  }
  const raw = String(corridor || "").trim();
  if (!raw) return { from: "", to: "", combined: "" };
  const parts = raw.split(/\s*(?:\u21C4|\u2194|<->|->|\u2014|\u2013|\s+-\s+|\s+to\s+)\s*/i).map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return {
      from: parts[0],
      to: parts[parts.length - 1],
      combined: `${parts[0]} \u21C4 ${parts[parts.length - 1]}`
    };
  }
  return { from: raw, to: "", combined: raw };
}

function isTimeRangeActiveNow(startStr, endStr) {
  const now = new Date();
  const curMin = now.getHours() * 60 + now.getMinutes();
  const startMin = parseTimeMinutes(startStr || "05:00", 300);
  const endMin = parseTimeMinutes(endStr || "21:00", 1260);
  if (startMin <= endMin) {
    return curMin >= startMin && curMin <= endMin;
  }
  return curMin >= startMin || curMin <= endMin;
}

function getWorkingHoursSchedule() {
  const wh = (appState.rtdbMetrics && appState.rtdbMetrics.workingHours) || {};
  return {
    enabled: wh.enabled !== false,
    start: wh.start || "05:00",
    end: wh.end || "21:00"
  };
}

function getWorkingHoursScheduleForClient(clientId) {
  const globalSched = getWorkingHoursSchedule();
  const cid = String(clientId || "").trim() || "miracles-uv-express";
  const client = (appState.clients && appState.clients[cid]) || null;
  const byClient = (appState.trackingScheduleByClient && appState.trackingScheduleByClient[cid]) || null;
  return {
    enabled: globalSched.enabled && (!byClient || byClient.enabled !== false),
    start: (byClient && byClient.start) || (client && client.workStart) || globalSched.start || "05:00",
    end: (byClient && byClient.end) || (client && client.workEnd) || globalSched.end || "21:00"
  };
}

function isWithinWorkingHours(schedule = getWorkingHoursSchedule()) {
  if (!schedule || !schedule.enabled) return true;
  return isTimeRangeActiveNow(schedule.start, schedule.end);
}

function isClientWithinWorkingHours(client) {
  const globalSched = getWorkingHoursSchedule();
  if (!globalSched.enabled) return true;
  if (!client) return isWithinWorkingHours(globalSched);
  const sched = getWorkingHoursScheduleForClient(client.id);
  return isWithinWorkingHours(sched);
}

function isAnyTrackingScheduleOpen() {
  if (isWithinWorkingHours(getWorkingHoursSchedule())) return true;
  return getClientsArray().some((c) => isClientWithinWorkingHours(c));
}

function getPendingClientRequests() {
  const byId = new Map();
  Object.entries(appState.clientRequests || {}).forEach(([k, val]) => {
    if (!val || typeof val !== "object") return;
    const id = val.id || k;
    if (val.status === "accepted" || val.status === "declined") return;
    byId.set(id, Object.assign({ id }, val));
  });
  try {
    const localList = JSON.parse(localStorage.getItem("busTrackerClientInquiries") || "[]");
    if (Array.isArray(localList)) {
      localList.forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        if (item.status === "accepted" || item.status === "declined") return;
        const id = item.id || `local_${item.timestamp || idx}`;
        if (!byId.has(id)) {
          byId.set(id, Object.assign({ id }, item));
        }
      });
    }
  } catch (e) {}
  return Array.from(byId.values()).sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
}

function getAllTrackedUnits(silentThresholdMin) {
  if (!isAnyTrackingScheduleOpen()) {
    return [];
  }
  const localNow = Date.now();
  const now = getServerNowMs();
  const thresholdMs = (silentThresholdMin || 15) * 60 * 1000;
  const entries = Object.entries(liveBuses || {});

  return entries.map(([busId, bus]) => {
    const clientId = assignBusToClientId(busId, bus);
    const client = appState.clients[clientId];
    const withinClientHours = isClientWithinWorkingHours(client);
    const ts = Number(bus.timestamp || 0);
    if (ts > 0 && dashBusLastSeenRemoteTs[busId] !== ts) {
      dashBusLastSeenRemoteTs[busId] = ts;
      dashBusLastSeenLocalMs[busId] = localNow;
    }
    const localAgeSinceChangeMs = localNow - (dashBusLastSeenLocalMs[busId] || localNow);
    const ageMs = ts > 0 ? Math.max(0, now - ts) : Infinity;
    const isFreshByServerOrAdvance =
      (ts > 0 && ageMs < 90 * 1000) ||
      (ts > 0 && bus.status === "active" && Math.abs(localNow - ts) < 180 * 1000 && localAgeSinceChangeMs < 90 * 1000);
    const isOnlineNow = withinClientHours && isFreshByServerOrAdvance && bus.status !== "offline";
    const isSilent = !withinClientHours || ts === 0 || (ageMs > thresholdMs && !isOnlineNow);

    return {
      id: busId,
      clientId,
      clientName: client ? client.name : "Miracles UV Express",
      busNumber: bus.busNumber || busId,
      plateNumber: bus.plateNumber || "N/A",
      driverName: bus.driverName || "Unassigned",
      lat: withinClientHours && typeof bus.lat === "number" ? bus.lat : null,
      lng: withinClientHours && typeof bus.lng === "number" ? bus.lng : null,
      speed: withinClientHours ? Number(bus.speed || 0) : 0,
      heading: Number(bus.heading || 0),
      accuracy: bus.accuracy != null ? Number(bus.accuracy) : null,
      timestamp: ts,
      ageMs,
      isOnlineNow,
      isSilent,
      status: !withinClientHours ? "cutoff" : (bus.status || (isOnlineNow ? "active" : "offline"))
    };
  });
}

function computeClientTelemetry(silentThresholdMin) {
  const units = getAllTrackedUnits(silentThresholdMin);
  const clients = getClientsArray();

  return clients.map((client) => {
    const clientUnits = units.filter((u) => u.clientId === client.id);
    const onlineUnits = clientUnits.filter((u) => u.isOnlineNow).length;
    const totalUnitsKnown = Math.max(clientUnits.length, Number(client.unitsContracted || 0));
    const intervalSec = Math.max(1, Number(client.gpsIntervalSec || 5));

    const activeCalcUnits = onlineUnits > 0 ? onlineUnits : (client.status === "active" ? Number(client.unitsContracted || clientUnits.length || 0) : 0);
    const writesPerDayPerUnit = Math.floor((ACTIVE_SERVICE_HOURS_PER_DAY * 3600) / intervalSec);
    const dailyBytes = activeCalcUnits * writesPerDayPerUnit * BYTES_PER_GPS_WRITE;
    const monthlyBytes = dailyBytes * 30;
    const monthlyWrites = activeCalcUnits * writesPerDayPerUnit * 30;

    const writesAt15s = activeCalcUnits * Math.floor((ACTIVE_SERVICE_HOURS_PER_DAY * 3600) / 15) * 30 * BYTES_PER_GPS_WRITE;
    const writesAt30s = activeCalcUnits * Math.floor((ACTIVE_SERVICE_HOURS_PER_DAY * 3600) / 30) * 30 * BYTES_PER_GPS_WRITE;
    const savedVs15sBytes = Math.max(0, monthlyBytes - writesAt15s);
    const savedVs30sBytes = Math.max(0, monthlyBytes - writesAt30s);

    return {
      client,
      clientUnits,
      onlineUnits,
      totalUnitsKnown,
      intervalSec,
      isLiveTraffic: onlineUnits > 0,
      dailyBytes,
      monthlyBytes,
      monthlyWrites,
      savedVs15sBytes,
      savedVs30sBytes
    };
  });
}

function computeRtdbUsageAndLimits() {
  const cfg = appState.rtdbMetrics;
  const thresholdMin = Math.max(1, Number(cfg.silentThresholdMin || 15));
  const telemetry = computeClientTelemetry(thresholdMin);
  const units = getAllTrackedUnits(thresholdMin);

  const nodeSizes = [];
  Object.entries(liveBuses || {}).forEach(([k, val]) => {
    nodeSizes.push({ path: `/buses/${k}`, bytes: utf8ByteSize(val) });
  });
  nodeSizes.push({ path: "/clients", bytes: utf8ByteSize(appState.clients) });
  nodeSizes.push({ path: "/billing", bytes: utf8ByteSize(appState.billing) });
  nodeSizes.push({ path: "/rtdbMetrics", bytes: utf8ByteSize(appState.rtdbMetrics) });
  nodeSizes.push({ path: "/auditLog", bytes: utf8ByteSize(appState.auditLog) });
  nodeSizes.sort((a, b) => b.bytes - a.bytes);

  const totalStoredBytes = nodeSizes.reduce((sum, n) => sum + n.bytes, 0);
  const top5Nodes = nodeSizes.slice(0, 5);

  const onlineBusesCount = units.filter((u) => u.isOnlineNow).length;
  const estLiveConn = (isRtdbConnected ? 1 : 0) + onlineBusesCount;
  const currentConnections = cfg.consolePeakConn != null && cfg.consolePeakConn !== ""
    ? Number(cfg.consolePeakConn)
    : estLiveConn;

  const now = new Date();
  const dayOfMonth = Math.max(1, now.getDate());
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const monthProgressRatio = dayOfMonth / daysInMonth;

  const estFullMonthUploadBytes = telemetry.reduce((s, t) => s + t.monthlyBytes, 0);
  const currentPeriodUploadBytes = cfg.consoleUploadMb != null && cfg.consoleUploadMb !== ""
    ? Number(cfg.consoleUploadMb) * 1024 * 1024
    : Math.round(estFullMonthUploadBytes * monthProgressRatio);

  const estDailyDownloadBytes = units.length * (86400 / 10) * BYTES_PER_PASSENGER_POLL * 0.15;
  const currentPeriodDownloadBytes = cfg.consoleDownloadMb != null && cfg.consoleDownloadMb !== ""
    ? Number(cfg.consoleDownloadMb) * 1024 * 1024
    : Math.round(estDailyDownloadBytes * dayOfMonth);

  const connCap = Math.max(1, Number(cfg.connCap || 100));
  const storedCapBytes = Math.max(1, Number(cfg.storedCapGb || 1)) * 1024 * 1024 * 1024;
  const downloadCapBytes = Math.max(1, Number(cfg.downloadCapGb || 10)) * 1024 * 1024 * 1024;
  const uploadCapBytes = Math.max(1, Number(cfg.uploadCapGb || 5)) * 1024 * 1024 * 1024;

  function calcProjection(used, limit, dailyRate) {
    if (limit <= 0) return "No limit";
    if (used >= limit) return "Cap reached";
    if (!Number.isFinite(dailyRate) || dailyRate <= 0) return "Stable";
    const daysLeft = Math.ceil((limit - used) / dailyRate);
    if (daysLeft > 365) return "Safe";
    return `~${daysLeft}d left`;
  }

  const storedDailyGrowth = 0;
  const downloadDailyRate = currentPeriodDownloadBytes / dayOfMonth;
  const uploadDailyRate = currentPeriodUploadBytes / dayOfMonth;

  const storedGb = totalStoredBytes / (1024 * 1024 * 1024);
  const downloadGb = currentPeriodDownloadBytes / (1024 * 1024 * 1024);
  const estUsdCost = cfg.plan === "blaze" ? (storedGb * 5 + downloadGb * 1) : 0;
  const estPhpCost = estUsdCost * Number(cfg.usdPhp || 58);

  return {
    cfg,
    telemetry,
    units,
    top5Nodes,
    totalStoredBytes,
    currentConnections,
    currentPeriodDownloadBytes,
    currentPeriodUploadBytes,
    connCap,
    storedCapBytes,
    downloadCapBytes,
    uploadCapBytes,
    connPct: Math.min(999, (currentConnections / connCap) * 100),
    storedPct: Math.min(999, (totalStoredBytes / storedCapBytes) * 100),
    downloadPct: Math.min(999, (currentPeriodDownloadBytes / downloadCapBytes) * 100),
    uploadPct: Math.min(999, (currentPeriodUploadBytes / uploadCapBytes) * 100),
    projConnections: calcProjection(currentConnections, connCap, 0),
    projStorage: storedDailyGrowth > 0 ? calcProjection(totalStoredBytes, storedCapBytes, storedDailyGrowth) : "Overwrite (flat)",
    projDownloads: calcProjection(currentPeriodDownloadBytes, downloadCapBytes, downloadDailyRate),
    projUploads: calcProjection(currentPeriodUploadBytes, uploadCapBytes, uploadDailyRate),
    estUsdCost,
    estPhpCost
  };
}

function getThresholdClass(pct) {
  if (pct > 90) return "is-red";
  if (pct >= 70) return "is-amber";
  return "is-green";
}

function computeClientCounts(monthKey) {
  const clients = getClientsArray();
  const active = clients.filter((c) => c.status === "active").length;
  const inactive = clients.filter((c) => c.status === "inactive").length;
  const trial = clients.filter((c) => c.status === "trial").length;
  const newThisMonth = clients.filter((c) => c.joinDate && c.joinDate.startsWith(monthKey)).length;
  const churnedThisMonth = clients.filter((c) => c.churnDate && c.churnDate.startsWith(monthKey)).length;
  return { total: clients.length, active, inactive, trial, newThisMonth, churnedThisMonth };
}

function computeAccountingMonth(monthKey, rtdbSummary) {
  const clients = getClientsArray();
  const feesEntered = clients.some((c) => c.monthlyFee !== null && c.monthlyFee !== "" && !Number.isNaN(Number(c.monthlyFee)));

  let revenue = 0;
  if (feesEntered) {
    clients.forEach((c) => {
      if (c.status !== "inactive" && (!c.joinDate || c.joinDate.slice(0, 7) <= monthKey)) {
        revenue += Number(c.monthlyFee || 0);
      }
    });
  }

  const manualBillObj = appState.billing.firebaseBills[monthKey];
  const hasManualBill = manualBillObj && manualBillObj.amount !== null && manualBillObj.amount !== "" && !Number.isNaN(Number(manualBillObj.amount));
  const firebaseBill = hasManualBill ? Number(manualBillObj.amount) : Number(rtdbSummary.estPhpCost || 0);

  const otherExpMonth = (appState.billing.otherExpenses || [])
    .filter((e) => e.month === monthKey)
    .reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const netEarnings = feesEntered ? revenue - firebaseBill : null;
  const operatingNet = feesEntered ? revenue - firebaseBill - otherExpMonth : null;
  const marginPct = feesEntered && revenue > 0 ? ((revenue - firebaseBill) / revenue) * 100 : null;

  return {
    monthKey,
    feesEntered,
    revenue: feesEntered ? revenue : null,
    firebaseBill,
    hasManualBill,
    otherExpMonth,
    netEarnings,
    operatingNet,
    marginPct
  };
}

function computeAccountingYtd(yearStr, rtdbSummary) {
  const curMonth = new Date().getMonth() + 1;
  const maxM = yearStr === String(new Date().getFullYear()) ? curMonth : 12;
  let totalRev = 0;
  let totalFb = 0;
  let totalOther = 0;
  let anyRev = false;
  const months = [];

  for (let m = 1; m <= 12; m++) {
    const mKey = `${yearStr}-${String(m).padStart(2, "0")}`;
    const snap = computeAccountingMonth(mKey, rtdbSummary);
    const isElapsed = m <= maxM;
    if (isElapsed && snap.feesEntered) {
      anyRev = true;
      totalRev += snap.revenue;
    }
    if (isElapsed && (snap.hasManualBill || (mKey === getCurrentMonthKey() && snap.firebaseBill > 0))) {
      totalFb += snap.firebaseBill;
    }
    totalOther += snap.otherExpMonth;
    months.push(Object.assign({ label: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1], isElapsed }, snap));
  }

  const netYtd = anyRev ? totalRev - totalFb : null;
  const marginYtd = anyRev && totalRev > 0 ? ((totalRev - totalFb) / totalRev) * 100 : null;

  return { anyRev, totalRev, totalFb, totalOther, netYtd, marginYtd, months };
}

function computeActiveAlerts(rtdbSummary) {
  const alerts = [];
  const thresholdMin = Math.max(1, Number(appState.rtdbMetrics.silentThresholdMin || 15));

  const checks = [
    { name: "Simultaneous Connections", pct: rtdbSummary.connPct },
    { name: "Stored RTDB Data", pct: rtdbSummary.storedPct },
    { name: "Data Downloaded (Period)", pct: rtdbSummary.downloadPct },
    { name: "Write / Upload Budget", pct: rtdbSummary.uploadPct }
  ];
  checks.forEach((c) => {
    if (c.pct > 90) {
      alerts.push({ scope: "infra", severity: "red", title: `${c.name} > 90%`, detail: `Currently at ${c.pct.toFixed(1)}% of configured plan limit.` });
    } else if (c.pct >= 70) {
      alerts.push({ scope: "infra", severity: "amber", title: `${c.name} at ${c.pct.toFixed(1)}%`, detail: `Approaching Firebase quota threshold (70–90%).` });
    }
  });

  rtdbSummary.units.forEach((u) => {
    if (u.isSilent) {
      alerts.push({
        scope: "infra",
        severity: "red",
        title: `Silent GPS Unit: ${u.busNumber}`,
        detail: `${u.clientName} · Last seen ${formatRelativeTime(u.timestamp)} (exceeds ${thresholdMin}m threshold).`
      });
    }
  });

  rtdbSummary.telemetry.forEach((t) => {
    if (t.intervalSec <= 5 && t.totalUnitsKnown > 0) {
      alerts.push({
        scope: "infra",
        severity: "amber",
        title: `Aggressive 5s Interval: ${t.client.name}`,
        detail: `Sending ~${formatBytes(t.monthlyBytes)}/mo writes. Switching to 15s saves ~${formatBytes(t.savedVs15sBytes)}/mo.`
      });
    }
  });

  (appState.billing.invoices || []).forEach((inv) => {
    if (inv.status === "overdue") {
      alerts.push({
        scope: "billing",
        severity: "red",
        title: `Overdue Invoice: ${inv.clientName}`,
        detail: `${inv.month} invoice for ${formatPhp(inv.amount)} is marked Overdue.`
      });
    }
  });

  return alerts;
}

function renderSharedRtdbWidget(rtdbSummary) {
  const cfg = rtdbSummary.cfg;
  const isBlaze = cfg.plan === "blaze";
  const planNameEl = document.getElementById("rtdbPlanName");
  const planSubEl = document.getElementById("rtdbPlanBillingSub");
  const heroPlanBadge = document.getElementById("heroPlanBadge");
  const sectionEl = document.getElementById("sharedRtdbLimitsSection");
  const plaqueEl = document.getElementById("rtdbPlanPlaque");
  const ribbonTierBadge = document.getElementById("rtdbRibbonTierBadge");
  const plaqueTierPill = document.getElementById("rtdbPlanTierPill");
  const btnQuickSpark = document.getElementById("btnQuickTierSpark");
  const btnQuickBlaze = document.getElementById("btnQuickTierBlaze");

  if (sectionEl) {
    sectionEl.classList.toggle("is-blaze", isBlaze);
    sectionEl.classList.toggle("is-spark", !isBlaze);
  }
  if (plaqueEl) {
    plaqueEl.classList.toggle("is-blaze", isBlaze);
    plaqueEl.classList.toggle("is-spark", !isBlaze);
  }
  if (btnQuickSpark) btnQuickSpark.classList.toggle("is-active", !isBlaze);
  if (btnQuickBlaze) btnQuickBlaze.classList.toggle("is-active", isBlaze);

  if (isBlaze) {
    if (planNameEl) planNameEl.textContent = "Blaze Plan";
    if (planSubEl) planSubEl.textContent = "$5/GB storage · $1/GB download";
    if (heroPlanBadge) {
      heroPlanBadge.textContent = "Blaze Plan";
      heroPlanBadge.classList.add("is-blaze");
    }
    if (ribbonTierBadge) {
      ribbonTierBadge.textContent = "Blaze";
      ribbonTierBadge.className = "infra-tier-chip is-blaze";
    }
    if (plaqueTierPill) {
      plaqueTierPill.textContent = "Pay-as-you-go";
      plaqueTierPill.className = "plaque-tier-pill is-blaze";
    }
  } else {
    if (planNameEl) planNameEl.textContent = "Spark Plan";
    if (planSubEl) planSubEl.textContent = "Free tier · $0/mo";
    if (heroPlanBadge) {
      heroPlanBadge.textContent = "Spark Plan";
      heroPlanBadge.classList.remove("is-blaze");
    }
    if (ribbonTierBadge) {
      ribbonTierBadge.textContent = "Spark";
      ribbonTierBadge.className = "infra-tier-chip is-spark";
    }
    if (plaqueTierPill) {
      plaqueTierPill.textContent = "Free Tier";
      plaqueTierPill.className = "plaque-tier-pill is-spark";
    }
  }

  document.getElementById("limitConnDisplay").textContent = rtdbSummary.connCap.toLocaleString();
  document.getElementById("limitStorageDisplay").textContent = `${Number(cfg.storedCapGb || 1).toFixed(2)} GB`;
  document.getElementById("limitDownloadDisplay").textContent = `${Number(cfg.downloadCapGb || 10).toFixed(2)} GB`;
  document.getElementById("limitUploadDisplay").textContent = `${Number(cfg.uploadCapGb || 5).toFixed(2)} GB`;

  const estCostEl = document.getElementById("limitEstCostDisplay");
  if (estCostEl) {
    estCostEl.textContent = isBlaze
      ? `${formatPhp(rtdbSummary.estPhpCost)} ($${rtdbSummary.estUsdCost.toFixed(2)})`
      : "₱0.00 ($0.00)";
  }

  const peakPct = Math.max(
    rtdbSummary.connPct || 0,
    rtdbSummary.storedPct || 0,
    rtdbSummary.downloadPct || 0,
    rtdbSummary.uploadPct || 0
  );
  const headroomEl = document.getElementById("limitHeadroomDisplay");
  if (headroomEl) {
    const stateLabel = peakPct > 90 ? "Critical" : peakPct >= 70 ? "Warn" : "Safe";
    headroomEl.textContent = `${peakPct.toFixed(1)}% · ${stateLabel}`;
  }

  function applyMeter(idSuffix, usedStr, capStr, pct, projStr) {
    const cls = getThresholdClass(pct);
    const pctRounded = pct < 1 && pct > 0 ? pct.toFixed(2) : pct.toFixed(1);
    const cellEl = document.getElementById(`meter${idSuffix}`);
    const pillEl = document.getElementById(`pct${idSuffix}`);
    const usedEl = document.getElementById(`used${idSuffix}`);
    const capEl = document.getElementById(`cap${idSuffix}`);
    const barEl = document.getElementById(`bar${idSuffix}`);
    const projEl = document.getElementById(`proj${idSuffix}`);
    const trackEl = document.getElementById(`barTrack${idSuffix}`);

    if (cellEl) {
      cellEl.className = `gauge-cell ${cls}`;
    }
    if (pillEl) {
      pillEl.textContent = `${pctRounded}%`;
      pillEl.className = `quota-pct-pill ${cls}`;
    }
    if (usedEl) usedEl.textContent = usedStr;
    if (capEl) capEl.textContent = capStr;
    if (barEl) {
      barEl.style.width = `${Math.min(100, Math.max(pct > 0 ? 2 : 0, pct))}%`;
      barEl.className = `quota-bar-fill ${cls}`;
    }
    if (trackEl) trackEl.setAttribute("aria-valuenow", String(Math.round(pct)));
    if (projEl) projEl.textContent = projStr;
  }

  applyMeter(
    "Connections",
    String(rtdbSummary.currentConnections),
    `/ ${rtdbSummary.connCap.toLocaleString()}`,
    rtdbSummary.connPct,
    rtdbSummary.projConnections
  );
  applyMeter(
    "Storage",
    formatBytes(rtdbSummary.totalStoredBytes),
    `/ ${Number(cfg.storedCapGb || 1).toFixed(2)} GB`,
    rtdbSummary.storedPct,
    rtdbSummary.projStorage
  );
  applyMeter(
    "Downloads",
    formatBytes(rtdbSummary.currentPeriodDownloadBytes),
    `/ ${Number(cfg.downloadCapGb || 10).toFixed(2)} GB`,
    rtdbSummary.downloadPct,
    rtdbSummary.projDownloads
  );
  applyMeter(
    "Uploads",
    formatBytes(rtdbSummary.currentPeriodUploadBytes),
    `/ ${Number(cfg.uploadCapGb || 5).toFixed(2)} GB`,
    rtdbSummary.uploadPct,
    rtdbSummary.projUploads
  );

  const onlineUnits = rtdbSummary.units.filter((u) => u.isOnlineNow).length;
  document.getElementById("snapTotalClients").textContent = String(getClientsArray().length);
  document.getElementById("snapUnitsOnline").textContent = `${onlineUnits} / ${rtdbSummary.units.length || 0}`;
  document.getElementById("snapStoredSize").textContent = formatBytes(rtdbSummary.totalStoredBytes);
  document.getElementById("totalMeasuredBytesLabel").textContent = formatBytes(rtdbSummary.totalStoredBytes);

  const maxBytes = Math.max(1, ...(rtdbSummary.top5Nodes.map((n) => n.bytes)));
  const topNodesEl = document.getElementById("topNodesList");
  if (topNodesEl) {
    const topNodesHtml = rtdbSummary.top5Nodes.length === 0
      ? `<div class="empty-table-cell">No data</div>`
      : rtdbSummary.top5Nodes.map((node) => {
          const sharePct = rtdbSummary.totalStoredBytes > 0 ? ((node.bytes / rtdbSummary.totalStoredBytes) * 100).toFixed(0) : "0";
          const barW = Math.max(4, Math.round((node.bytes / maxBytes) * 100));
          return `
            <div class="top-node-row">
              <div class="top-node-top">
                <span class="top-node-path">${escHtml(node.path)}</span>
                <span class="top-node-size">${formatBytes(node.bytes)} &middot; ${sharePct}%</span>
              </div>
              <div class="top-node-bar-track"><div class="top-node-bar-fill" style="width:${barW}%"></div></div>
            </div>
          `;
        }).join("");
    setHtmlIfChanged(topNodesEl, topNodesHtml);
  }
}

let workHoursInputsDirty = false;

function renderWorkingHoursBars() {
  const sched = getWorkingHoursSchedule();
  const activeNow = isWithinWorkingHours(sched);

  const pairs = [
    {
      toggle: document.getElementById("workHoursEnabledToggle"),
      start: document.getElementById("workHoursStartInput"),
      end: document.getElementById("workHoursEndInput"),
      badge: document.getElementById("workHoursStatusBadge")
    },
    {
      toggle: document.getElementById("sysWorkHoursEnabledToggle"),
      start: document.getElementById("sysWorkHoursStartInput"),
      end: document.getElementById("sysWorkHoursEndInput"),
      badge: document.getElementById("sysWorkHoursStatusBadge")
    }
  ];

  pairs.forEach(({ toggle, start, end, badge }) => {
    if (toggle && document.activeElement !== toggle && !workHoursInputsDirty) {
      toggle.checked = sched.enabled;
    }
    if (start && document.activeElement !== start && !workHoursInputsDirty) {
      start.value = sched.start;
    }
    if (end && document.activeElement !== end && !workHoursInputsDirty) {
      end.value = sched.end;
    }
    if (badge) {
      if (!sched.enabled) {
        badge.className = "status-badge is-neutral";
        badge.textContent = "24/7 Tracking";
      } else if (activeNow) {
        badge.className = "status-badge is-active";
        badge.textContent = `Tracking On (${sched.start}–${sched.end})`;
      } else {
        badge.className = "status-badge is-amber";
        badge.textContent = `Paused · After Hours (${sched.start}–${sched.end})`;
      }
    }
  });

  const liveLabel = document.getElementById("rtdbLiveLabel");
  const liveDot = document.getElementById("rtdbLiveDot");
  if (liveLabel) {
    if (sched.enabled && !activeNow) {
      liveLabel.textContent = "Paused (Privacy)";
      if (liveDot) liveDot.classList.add("is-offline");
    } else {
      liveLabel.textContent = isRtdbConnected ? "RTDB Live Sync" : "REST Fallback Active";
      if (liveDot) liveDot.classList.toggle("is-offline", !isRtdbConnected);
    }
  }
}

function renderClientRequestsTable() {
  const requests = getPendingClientRequests();
  const badgeEl = document.getElementById("pendingRequestsBadge");
  if (badgeEl) {
    badgeEl.textContent = `${requests.length} Pending`;
  }

  const reqBody = document.getElementById("clientRequestsTableBody");
  if (!reqBody) return;

  if (requests.length === 0) {
    setHtmlIfChanged(reqBody, `
      <tr>
        <td colspan="7" class="empty-table-cell">No pending corridor requests from <code>/home#avail-tracker</code>.</td>
      </tr>
    `);
    return;
  }

  const defaultWh = getWorkingHoursSchedule();
  const rowsHtml = requests.map((req) => {
    const company = req.company || "Unnamed Operator";
    const ep = splitCorridorEndpoints(req.route, req.routeFrom, req.routeTo);
    const routeHtml = ep.from && ep.to
      ? `<span class="route-pill-pair"><strong>${escHtml(ep.from)}</strong> <span class="route-arrow">&rarr;</span> <strong>${escHtml(ep.to)}</strong></span>`
      : escHtml(ep.combined || "\u2014");
    const buses = Number(req.fleetCount || 1);
    const wStart = req.workStart || defaultWh.start || "05:00";
    const wEnd = req.workEnd || defaultWh.end || "21:00";
    const isLiveNow = isTimeRangeActiveNow(wStart, wEnd);
    const email = req.contact || "\u2014";
    const phone = req.phone || "";
    const contactHtml = phone
      ? `<div class="req-contact-stack"><span class="req-contact-email">${escHtml(email)}</span><span class="req-contact-phone">${escHtml(phone)}</span></div>`
      : `<div class="req-contact-stack"><span class="req-contact-email">${escHtml(email)}</span></div>`;
    const dateStr = req.timestamp ? String(req.timestamp).slice(0, 10) : "\u2014";
    const tempClient = {
      id: req.id,
      name: company,
      logoUrl: normalizeClientLogoUrl(req.logoDataUrl)
    };
    return `
      <tr>
        <td>${renderClientLockup(tempClient, "")}</td>
        <td>${routeHtml}</td>
        <td>${buses} ${buses === 1 ? "bus" : "buses"}</td>
        <td>
          <span class="mono-col">${escHtml(wStart)} &ndash; ${escHtml(wEnd)}</span>
        </td>
        <td>${contactHtml}</td>
        <td>${escHtml(dateStr)}</td>
        <td class="act-col req-actions-cell">
          <button class="btn-accept" type="button" data-accept-request="${escHtml(req.id)}">Accept</button>
          <button class="btn-decline" type="button" data-decline-request="${escHtml(req.id)}">Decline</button>
        </td>
      </tr>
    `;
  }).join("");
  setHtmlIfChanged(reqBody, rowsHtml);
}

function renderOwnerOverview(rtdbSummary, activeMonthKey) {
  const counts = computeClientCounts(activeMonthKey);
  const accSnap = computeAccountingMonth(activeMonthKey, rtdbSummary);
  const alerts = computeActiveAlerts(rtdbSummary);
  const onlineUnits = rtdbSummary.units.filter((u) => u.isOnlineNow).length;
  const contractedUnits = getClientsArray().reduce((s, c) => s + Number(c.unitsContracted || 0), 0);

  document.getElementById("ownerKpiClients").textContent = String(counts.total);
  document.getElementById("ownerKpiClientSplit").textContent = `${counts.active} Active · ${counts.trial} Trial`;
  document.getElementById("ownerKpiUnits").textContent = `${onlineUnits} / ${contractedUnits}`;
  document.getElementById("ownerKpiUnitsSub").textContent = `${rtdbSummary.units.length} tracked`;

  document.getElementById("ownerKpiNetEarnings").textContent = accSnap.netEarnings != null ? formatPhp(accSnap.netEarnings) : "\u2014";
  document.getElementById("ownerKpiNetFormula").textContent = accSnap.feesEntered
    ? `${formatPhp(accSnap.revenue)} − ${formatPhp(accSnap.firebaseBill)}`
    : "Set monthly fee below";

  document.getElementById("ownerKpiAlerts").textContent = String(alerts.length);
  document.getElementById("ownerKpiAlertsSub").textContent = alerts.length > 0 ? `${alerts.filter((a) => a.severity === "red").length} crit · ${alerts.filter((a) => a.severity === "amber").length} warn` : "All clear";

  document.getElementById("clientStatNewMonth").textContent = String(counts.newThisMonth);
  document.getElementById("clientStatChurnedMonth").textContent = String(counts.churnedThisMonth);
  document.getElementById("cntActiveClients").textContent = String(counts.active);
  document.getElementById("cntInactiveClients").textContent = String(counts.inactive);
  document.getElementById("cntTrialClients").textContent = String(counts.trial);

  renderClientRequestsTable();
  renderDashboardDriverQrSection();

  const tbody = document.getElementById("ownerClientTableBody");
  if (tbody) {
    const defaultWh = getWorkingHoursSchedule();
    const telemetryById = Object.fromEntries(rtdbSummary.telemetry.map((t) => [t.client.id, t]));
    const rowsHtml = getClientsArray().map((c) => {
      const tel = telemetryById[c.id] || { onlineUnits: 0, totalUnitsKnown: c.unitsContracted || 0 };
      const statusCls = c.status === "active" ? "is-active" : c.status === "trial" ? "is-trial" : "is-inactive";
      const feeStr = c.monthlyFee != null && c.monthlyFee !== "" ? formatPhp(c.monthlyFee) : `<span class="cell-sub">&mdash; Not set</span>`;
      const ep = splitCorridorEndpoints(c.corridor, c.routeFrom, c.routeTo);
      const routeHtml = ep.from && ep.to
        ? `<span class="route-pill-pair"><strong>${escHtml(ep.from)}</strong> <span class="route-arrow">&rarr;</span> <strong>${escHtml(ep.to)}</strong></span>`
        : escHtml(ep.combined || "\u2014");
      const wStart = c.workStart || defaultWh.start || "05:00";
      const wEnd = c.workEnd || defaultWh.end || "21:00";
      const isLiveWindow = isClientWithinWorkingHours(c);
      return `
        <tr>
          <td>${renderClientLockup(c, "")}</td>
          <td>${routeHtml}</td>
          <td>${escHtml(c.plan || "Standard")}</td>
          <td>${tel.onlineUnits} / ${tel.totalUnitsKnown}</td>
          <td>
            <div class="inline-hours-control">
              <input type="time" class="compact-input input-time-xs" value="${escHtml(wStart)}" data-client-work-start="${escHtml(c.id)}" aria-label="Start time for ${escHtml(c.name)}">
              <span class="time-range-sep">&ndash;</span>
              <input type="time" class="compact-input input-time-xs" value="${escHtml(wEnd)}" data-client-work-end="${escHtml(c.id)}" aria-label="Cutoff time for ${escHtml(c.name)}">
            </div>
          </td>
          <td><span class="status-badge ${statusCls}">${escHtml(c.status)}</span></td>
          <td class="num-col">${feeStr}</td>
          <td>${escHtml(c.joinDate || "\u2014")}</td>
          <td class="act-col">
            <div class="client-actions-cell">
              <button class="btn-mini" type="button" data-edit-client="${escHtml(c.id)}">Edit</button>${c.id !== ANCHOR_CLIENT_ID ? `<button class="btn-mini btn-mini-danger" type="button" data-delete-client="${escHtml(c.id)}" aria-label="Delete ${escHtml(c.name)}">Delete</button>` : ""}
            </div>
          </td>
        </tr>
      `;
    }).join("");
    const activeEl = document.activeElement;
    const isEditingTime = activeEl && tbody.contains(activeEl) && (activeEl.hasAttribute("data-client-work-start") || activeEl.hasAttribute("data-client-work-end"));
    if (!isEditingTime) {
      setHtmlIfChanged(tbody, rowsHtml);
    }
  }

  document.getElementById("alertsCountPill").textContent = `${alerts.length} Alert${alerts.length === 1 ? "" : "s"}`;
  const feedEl = document.getElementById("ownerAlertsFeed");
  if (feedEl) {
    const feedHtml = alerts.length === 0
      ? `<div class="alert-row is-green"><div class="alert-row-head"><strong>No active warnings</strong></div><p>Firebase quotas and unit telemetry look clean.</p></div>`
      : alerts.map((a) => `
          <div class="alert-row is-${a.severity}">
            <div class="alert-row-head">
              <strong>${escHtml(a.title)}</strong>
              <span class="status-badge is-${a.severity}">${a.severity === "red" ? "Critical" : "Warning"}</span>
            </div>
            <p>${escHtml(a.detail)}</p>
          </div>
        `).join("");
    setHtmlIfChanged(feedEl, feedHtml);
  }
}

function renderMonthlyFinancialSvg(ytdData) {
  const container = document.getElementById("accMonthlyChartContainer");
  if (!container) return;

  const hasAnyFigure = ytdData.months.some((m) => (m.revenue && m.revenue > 0) || m.firebaseBill > 0 || m.otherExpMonth > 0);
  if (!hasAnyFigure) {
    const monthLabels = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
      .map((l) => `<span>${l}</span>`).join("");
    setHtmlIfChanged(container, `
      <div class="chart-blueprint-empty">
        <div class="chart-blueprint-note">
          Awaiting Client Subscription Fee or Firebase Invoice &mdash; set Miracles UV Express monthly fee above to plot 12-month progression.
        </div>
        <div class="chart-blueprint-months" aria-hidden="true">${monthLabels}</div>
      </div>
    `);
    return;
  }

  const W = 680;
  const H = 245;
  const padL = 56;
  const padR = 16;
  const padT = 22;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const yBase = padT + plotH;

  const maxVal = Math.max(
    100,
    ...ytdData.months.map((m) => Math.max(Number(m.revenue || 0), Number(m.firebaseBill || 0), Math.abs(Number(m.netEarnings || 0))))
  );

  const slotW = plotW / 12;
  const barW = Math.max(8, Math.min(15, slotW * 0.28));

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((r) => {
    const y = yBase - r * plotH;
    const val = Math.round(maxVal * r);
    const label = val >= 1000 ? `\u20B1${(val / 1000).toFixed(1)}k` : `\u20B1${val}`;
    return `
      <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(15,31,56,${r === 0 ? "0.26" : "0.09"})" ${r === 0 ? "" : 'stroke-dasharray="2 3"'} />
      <text x="${padL - 10}" y="${y + 4}" text-anchor="end" font-size="11" font-weight="600" fill="#475972" font-family="Space Grotesk, monospace">${r === 0 ? "0" : label}</text>
    `;
  }).join("");

  const netCoords = [];
  const bars = ytdData.months.map((m, i) => {
    const cx = padL + i * slotW + slotW / 2;
    const rev = m.isElapsed ? Number(m.revenue || 0) : 0;
    const bill = m.isElapsed ? Number(m.firebaseBill || 0) : 0;
    const revH = (rev / maxVal) * plotH;
    const billH = (bill / maxVal) * plotH;

    if (m.isElapsed && m.netEarnings != null) {
      const clampedNet = Math.max(0, m.netEarnings);
      const ny = yBase - (clampedNet / maxVal) * plotH;
      netCoords.push({ x: cx, y: ny, val: m.netEarnings, label: m.label });
    }

    return `
      <line x1="${cx}" y1="${yBase}" x2="${cx}" y2="${yBase + 4}" stroke="rgba(15,31,56,0.22)" />
      <rect x="${cx - barW - 1}" y="${yBase - revH}" width="${barW}" height="${revH}" rx="1.5" fill="#2355B2">
        <title>${m.label} Revenue: ${formatPhp(rev)}</title>
      </rect>
      <rect x="${cx + 1}" y="${yBase - billH}" width="${barW}" height="${billH}" rx="1.5" fill="#C78E18">
        <title>${m.label} Firebase Bill: ${formatPhp(bill)}</title>
      </rect>
      <text x="${cx}" y="${H - 10}" text-anchor="middle" font-size="11" font-weight="700" fill="${m.isElapsed ? "#0F1F38" : "#526580"}" font-family="Space Grotesk, monospace">${m.label.toUpperCase()}</text>
    `;
  }).join("");

  let netLayer = "";
  if (netCoords.length >= 2) {
    const pts = netCoords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaPts = `${netCoords[0].x.toFixed(1)},${yBase} ${pts} ${netCoords[netCoords.length - 1].x.toFixed(1)},${yBase}`;
    const dots = netCoords.map((p) => `
      <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="#FFFFFF" stroke="#0F1F38" stroke-width="2">
        <title>${p.label} Net Earnings: ${formatPhp(p.val)}</title>
      </circle>
    `).join("");
    netLayer = `
      <polygon points="${areaPts}" fill="url(#btNetGrad)" />
      <polyline fill="none" stroke="#0F1F38" stroke-width="2" points="${pts}" />
      ${dots}
    `;
  } else if (netCoords.length === 1) {
    const p = netCoords[0];
    netLayer = `
      <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="#FFFFFF" stroke="#0F1F38" stroke-width="2.2">
        <title>${p.label} Net Earnings: ${formatPhp(p.val)}</title>
      </circle>
    `;
  }

  setHtmlIfChanged(container, `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly Revenue vs Firebase Bill">
      <defs>
        <linearGradient id="btNetGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0F1F38" stop-opacity="0.14" />
          <stop offset="100%" stop-color="#0F1F38" stop-opacity="0" />
        </linearGradient>
      </defs>
      ${gridLines}
      ${bars}
      ${netLayer}
    </svg>
  `);
}

function renderAccountingView(rtdbSummary, activeMonthKey) {
  const yearStr = activeMonthKey.slice(0, 4);
  const monthSnap = computeAccountingMonth(activeMonthKey, rtdbSummary);
  const ytdSnap = computeAccountingYtd(yearStr, rtdbSummary);
  const counts = computeClientCounts(activeMonthKey);

  document.getElementById("accKpiRevenue").textContent = monthSnap.revenue != null ? formatPhp(monthSnap.revenue) : "\u2014";
  document.getElementById("accKpiRevenueSub").textContent = monthSnap.feesEntered ? `Active client recurring fees (${activeMonthKey})` : "Set Miracles UV Express fee to calculate";
  document.getElementById("accKpiFirebaseBill").textContent = formatPhp(monthSnap.firebaseBill);
  document.getElementById("accKpiFirebaseSource").textContent = monthSnap.hasManualBill ? `Manual invoice (${activeMonthKey})` : `Usage estimate (${rtdbSummary.cfg.plan})`;

  const netEl = document.getElementById("accKpiNetMonth");
  netEl.textContent = monthSnap.netEarnings != null ? formatPhp(monthSnap.netEarnings) : "\u2014";
  netEl.style.color = monthSnap.netEarnings != null && monthSnap.netEarnings < 0 ? "var(--route-red)" : "var(--ink)";

  document.getElementById("accKpiMarginMonth").textContent = monthSnap.marginPct != null
    ? `Gross Margin: ${monthSnap.marginPct.toFixed(1)}% (Rev − Firebase)`
    : "Net Earnings = Client Revenue − Firebase Bill";

  document.getElementById("accKpiNetYtd").textContent = ytdSnap.netYtd != null ? formatPhp(ytdSnap.netYtd) : "\u2014";
  document.getElementById("accKpiYtdSub").textContent = ytdSnap.anyRev
    ? `YTD Margin: ${ytdSnap.marginYtd != null ? ytdSnap.marginYtd.toFixed(1) + "%" : "—"} · Other Exp: ${formatPhp(ytdSnap.totalOther)}`
    : `${yearStr} YTD awaits monthly fees`;

  document.getElementById("accEstPlanTag").textContent = rtdbSummary.cfg.plan === "blaze" ? "Blaze" : "Spark";
  document.getElementById("accEstCostVal").textContent = `${formatPhp(rtdbSummary.estPhpCost)} ($${rtdbSummary.estUsdCost.toFixed(2)})`;
  document.getElementById("accOperatingNetVal").textContent = monthSnap.operatingNet != null ? formatPhp(monthSnap.operatingNet) : "\u2014";
  document.getElementById("accBillStatusPill").textContent = monthSnap.hasManualBill ? `Manual: ${formatPhp(monthSnap.firebaseBill)}` : "Usage Estimate";
  document.getElementById("accChartYearSubtitle").textContent = `${yearStr} month-by-month revenue, Firebase cost & net earnings`;
  renderFirebaseBillControls(activeMonthKey);

  document.getElementById("accCntActive").textContent = String(counts.active);
  document.getElementById("accCntTrial").textContent = String(counts.trial);
  document.getElementById("accCntNew").textContent = String(counts.newThisMonth);
  document.getElementById("accCntChurned").textContent = String(counts.churnedThisMonth);

  const totalMonthlyBytes = Math.max(0, rtdbSummary.telemetry.reduce((s, t) => s + t.monthlyBytes, 0));
  const accClientBody = document.getElementById("accClientTableBody");
  if (accClientBody) {
    const accRowsHtml = rtdbSummary.telemetry.map((t) => {
      const c = t.client;
      const shareRatio = totalMonthlyBytes > 0 ? t.monthlyBytes / totalMonthlyBytes : (1 / Math.max(1, rtdbSummary.telemetry.length));
      const allocCost = monthSnap.firebaseBill * shareRatio;
      const hasFee = c.monthlyFee != null && c.monthlyFee !== "" && !Number.isNaN(Number(c.monthlyFee));
      const feeNum = hasFee ? Number(c.monthlyFee) : null;
      const marginPct = hasFee && feeNum > 0 ? ((feeNum - allocCost) / feeNum) * 100 : null;
      const marginBadge = marginPct == null
        ? `<span class="status-badge is-neutral">&mdash;</span>`
        : `<span class="status-badge ${marginPct < 0 ? "is-red" : marginPct < 30 ? "is-amber" : "is-healthy"}">${marginPct.toFixed(1)}%</span>`;
      const statusCls = c.status === "active" ? "is-active" : c.status === "trial" ? "is-trial" : "is-inactive";

      return `
        <tr>
          <td>${renderClientLockup(c, `${(shareRatio * 100).toFixed(1)}% data share`)}</td>
          <td>${escHtml(c.plan || "Standard")}</td>
          <td>${t.onlineUnits} / ${t.totalUnitsKnown}</td>
          <td><span class="status-badge ${statusCls}">${escHtml(c.status)}</span></td>
          <td class="num-col">${hasFee ? formatPhp(feeNum) : `<span class="cell-sub">&mdash; Not set</span>`}</td>
          <td class="num-col">${formatPhp(allocCost)}</td>
          <td class="num-col">${marginBadge}</td>
          <td>${escHtml(c.joinDate || "\u2014")}</td>
          <td class="act-col"><button class="btn-mini" type="button" data-edit-client="${escHtml(c.id)}">Set Fee</button></td>
        </tr>
      `;
    }).join("");
    setHtmlIfChanged(accClientBody, accRowsHtml);
  }

  renderMonthlyFinancialSvg(ytdSnap);

  const invoices = appState.billing.invoices || [];
  let sumPaid = 0, sumUnpaid = 0, sumOverdue = 0;
  invoices.forEach((inv) => {
    const amt = Number(inv.amount || 0);
    if (inv.status === "paid") sumPaid += amt;
    else if (inv.status === "overdue") sumOverdue += amt;
    else sumUnpaid += amt;
  });
  document.getElementById("invoiceSummaryLine").textContent = `Paid: ${formatPhp(sumPaid)} · Unpaid: ${formatPhp(sumUnpaid)} · Overdue: ${formatPhp(sumOverdue)}`;

  const invBody = document.getElementById("invoiceTableBody");
  if (invBody) {
    const invHtml = invoices.length === 0
      ? `<tr><td colspan="6" class="empty-table-cell">No invoices recorded yet &mdash; click + Record Invoice when billing Miracles UV Express.</td></tr>`
      : invoices.map((inv) => {
          const cls = inv.status === "paid" ? "is-paid" : inv.status === "overdue" ? "is-overdue" : "is-unpaid";
          const nextStatus = inv.status === "unpaid" ? "paid" : inv.status === "paid" ? "overdue" : "unpaid";
          const invClient = (appState.clients && inv.clientId && appState.clients[inv.clientId]) || { id: inv.clientId, name: inv.clientName };
          return `
            <tr>
              <td>${renderClientLockup(invClient, "", true)}</td>
              <td>${escHtml(inv.month)}</td>
              <td class="num-col">${formatPhp(inv.amount)}</td>
              <td>${escHtml(inv.dueDate || "\u2014")}</td>
              <td><span class="status-badge ${cls}">${escHtml(inv.status)}</span></td>
              <td class="act-col"><button class="btn-mini" type="button" data-cycle-invoice="${escHtml(inv.id)}">Mark ${nextStatus}</button></td>
            </tr>
          `;
        }).join("");
    setHtmlIfChanged(invBody, invHtml);
  }

  const expenses = appState.billing.otherExpenses || [];
  const totalOtherAll = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  document.getElementById("otherExpensesTotalLine").textContent = expenses.length > 0
    ? `Total logged extra expenses: ${formatPhp(totalOtherAll)} (This month: ${formatPhp(monthSnap.otherExpMonth)})`
    : "Optional manual entries: Hosting, SIM/Data plans, Maps";

  const expBody = document.getElementById("otherExpensesTableBody");
  if (expBody) {
    const expHtml = expenses.length === 0
      ? `<tr><td colspan="5" class="empty-table-cell">No other expense lines recorded yet.</td></tr>`
      : expenses.map((ex) => `
          <tr>
            <td>${escHtml(ex.month)}</td>
            <td><span class="mono-index-tag">${escHtml(ex.category)}</span></td>
            <td>${escHtml(ex.description)}</td>
            <td class="num-col"><strong>${formatPhp(ex.amount)}</strong></td>
            <td class="act-col"><button class="btn-mini" type="button" data-del-expense="${escHtml(ex.id)}">Remove</button></td>
          </tr>
        `).join("");
    setHtmlIfChanged(expBody, expHtml);
  }
}

function renderSystemAdminView(rtdbSummary) {
  const thresholdMin = Math.max(1, Number(appState.rtdbMetrics.silentThresholdMin || 15));
  const dailyBytesAll = rtdbSummary.telemetry.reduce((s, t) => s + t.dailyBytes, 0);
  const monthlyBytesAll = rtdbSummary.telemetry.reduce((s, t) => s + t.monthlyBytes, 0);
  const dailyWritesAll = Math.round(dailyBytesAll / BYTES_PER_GPS_WRITE);
  const onlineNow = rtdbSummary.units.filter((u) => u.isOnlineNow).length;
  const silentCount = rtdbSummary.units.filter((u) => u.isSilent).length;
  const infraAlerts = computeActiveAlerts(rtdbSummary).filter((a) => a.scope === "infra");

  document.getElementById("sysKpiDailyData").textContent = formatBytes(dailyBytesAll);
  document.getElementById("sysKpiDailyPackets").textContent = `~${dailyWritesAll.toLocaleString()} GPS writes / day (est.)`;
  document.getElementById("sysKpiMonthlyData").textContent = formatBytes(monthlyBytesAll);
  document.getElementById("sysKpiUnitsOnline").textContent = `${onlineNow} / ${rtdbSummary.units.length}`;
  document.getElementById("sysKpiSilentCount").textContent = `${silentCount} silent > ${thresholdMin}m`;
  document.getElementById("sysKpiAlerts").textContent = String(infraAlerts.length);
  document.getElementById("sysUnitFlagPill").textContent = `${silentCount} Silent`;

  const aggressiveClients = rtdbSummary.telemetry.filter((t) => t.intervalSec <= 10);
  document.getElementById("sysIntervalRiskSummary").textContent = aggressiveClients.length > 0
    ? `${aggressiveClients.length} client on high-frequency interval`
    : "Intervals balanced";

  const sysClientBody = document.getElementById("sysClientTableBody");
  if (sysClientBody) {
    const sysRowsHtml = rtdbSummary.telemetry.map((t) => {
      const c = t.client;
      const riskBadge = t.intervalSec <= 5
        ? `<span class="status-badge is-aggressive">High Cost &middot; ${t.intervalSec}s</span>`
        : t.intervalSec <= 15
          ? `<span class="status-badge is-balanced">Balanced &middot; ${t.intervalSec}s</span>`
          : `<span class="status-badge is-healthy">Eco &middot; ${t.intervalSec}s</span>`;
      const impactText = t.intervalSec < 15
        ? `Changing ${t.intervalSec}s &rarr; 15s cuts ${formatBytes(t.savedVs15sBytes)}/mo`
        : t.intervalSec < 30
          ? `Changing ${t.intervalSec}s &rarr; 30s cuts ${formatBytes(t.savedVs30sBytes)}/mo`
          : "Low-cost eco interval active";

      return `
        <tr>
          <td>${renderClientLockup(c, escHtml(c.corridor || ""))}</td>
          <td>${t.onlineUnits} / ${t.totalUnitsKnown} <span class="cell-sub">${t.isLiveTraffic ? "Live GPS active" : "Capacity est. (parked)"}</span></td>
          <td class="num-col">${formatBytes(t.dailyBytes)} / day</td>
          <td class="num-col">${formatBytes(t.monthlyBytes)} / mo<span class="cell-sub">${t.monthlyWrites.toLocaleString()} writes</span></td>
          <td>
            <select class="compact-input" data-interval-client="${escHtml(c.id)}" aria-label="GPS interval for ${escHtml(c.name)}">
              ${[5, 10, 15, 30, 60].map((sec) => `<option value="${sec}" ${t.intervalSec === sec ? "selected" : ""}>Every ${sec}s</option>`).join("")}
            </select>
          </td>
          <td>${riskBadge}<span class="cell-sub">${impactText}</span></td>
        </tr>
      `;
    }).join("");
    setHtmlIfChanged(sysClientBody, sysRowsHtml);
  }

  const bwChart = document.getElementById("sysBandwidthChartContainer");
  if (bwChart) {
    const maxB = Math.max(1024, ...rtdbSummary.telemetry.map((t) => t.monthlyBytes));
    const W = 540, padL = 0, plotW = 365;
    const rows = rtdbSummary.telemetry.map((t, i) => {
      const y = 24 + i * 56;
      const w = Math.max(8, (t.monthlyBytes / maxB) * plotW);
      const barColor = t.intervalSec <= 5 ? "#C78E18" : "#2355B2";
      return `
        <text x="${padL}" y="${y}" font-size="13" font-weight="800" fill="#0F1F38" font-family="Plus Jakarta Sans, sans-serif">${escHtml(t.client.name)}</text>
        <text x="${W - 4}" y="${y}" text-anchor="end" font-size="11.5" font-weight="700" fill="${barColor}" font-family="Space Grotesk, monospace">${formatBytes(t.monthlyBytes)}/mo (${t.intervalSec}s)</text>
        <rect x="${padL}" y="${y + 10}" width="${plotW}" height="8" rx="4" fill="#E8EEF5" />
        <rect x="${padL}" y="${y + 10}" width="${w}" height="8" rx="4" fill="${barColor}" />
        <text x="${padL + plotW + 14}" y="${y + 18}" font-size="11" font-weight="600" fill="#475972" font-family="Space Grotesk, monospace">${t.monthlyWrites.toLocaleString()} writes</text>
      `;
    }).join("");
    setHtmlIfChanged(bwChart, `<svg viewBox="0 0 ${W} ${Math.max(150, 34 + rtdbSummary.telemetry.length * 58)}">${rows}</svg>`);
  }

  const connChart = document.getElementById("sysConnectionsChartContainer");
  const samples = appState.rtdbMetrics.connectionSamples || [];
  if (connChart) {
    let connHtml = "";
    if (samples.length < 2) {
      connHtml = `
        <div class="chart-blueprint-empty">
          <div class="chart-blueprint-note">
            Sampling WebSocket + active GPS sessions (${rtdbSummary.currentConnections} connected right now)...
          </div>
          <div class="chart-blueprint-months" aria-hidden="true"><span>T-10</span><span></span><span>T-8</span><span></span><span>T-6</span><span></span><span>T-4</span><span></span><span>T-2</span><span></span><span>NOW</span><span>LIVE</span></div>
        </div>
      `;
    } else {
      const W = 540, H = 190, padL = 38, padR = 16, padT = 26, padB = 28;
      const plotW = W - padL - padR, plotH = H - padT - padB;
      const yBase = padT + plotH;
      const peakSample = Math.max(...samples.map((s) => s.count));
      const maxC = Math.max(5, rtdbSummary.connCap > 0 && peakSample > 10 ? rtdbSummary.connCap : 10, peakSample);
      const ptsArr = samples.map((s, i) => ({
        x: padL + (i / (samples.length - 1)) * plotW,
        y: yBase - (s.count / maxC) * plotH,
        count: s.count
      }));
      const pts = ptsArr.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      const areaPts = `${ptsArr[0].x.toFixed(1)},${yBase} ${pts} ${ptsArr[ptsArr.length - 1].x.toFixed(1)},${yBase}`;
      const last = ptsArr[ptsArr.length - 1];
      connHtml = `
        <svg viewBox="0 0 ${W} ${H}">
          <defs>
            <linearGradient id="btConnGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#2355B2" stop-opacity="0.18" />
              <stop offset="100%" stop-color="#2355B2" stop-opacity="0" />
            </linearGradient>
          </defs>
          <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="rgba(15,31,56,0.08)" stroke-dasharray="2 3"/>
          <line x1="${padL}" y1="${padT + plotH / 2}" x2="${W - padR}" y2="${padT + plotH / 2}" stroke="rgba(15,31,56,0.08)" stroke-dasharray="2 3"/>
          <line x1="${padL}" y1="${yBase}" x2="${W - padR}" y2="${yBase}" stroke="rgba(15,31,56,0.28)"/>
          <polygon points="${areaPts}" fill="url(#btConnGrad)"/>
          <polyline fill="none" stroke="#2355B2" stroke-width="2.2" points="${pts}"/>
          <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="4" fill="#2355B2" stroke="#FFFFFF" stroke-width="2"/>
          <text x="${padL}" y="${padT - 10}" font-size="11.5" font-weight="700" fill="#0F1F38" font-family="Space Grotesk, monospace">PEAK: ${peakSample} &middot; NOW: ${last.count}</text>
          <text x="${padL - 8}" y="${padT + 4}" text-anchor="end" font-size="11" font-weight="600" fill="#475972" font-family="Space Grotesk, monospace">${maxC}</text>
          <text x="${padL - 8}" y="${yBase + 4}" text-anchor="end" font-size="11" font-weight="600" fill="#475972" font-family="Space Grotesk, monospace">0</text>
        </svg>
      `;
    }
    setHtmlIfChanged(connChart, connHtml);
  }

  const unitsBody = document.getElementById("sysUnitsTableBody");
  if (unitsBody) {
    const unitsHtml = rtdbSummary.units.length === 0
      ? `<tr><td colspan="6" class="empty-table-cell">No GPS units present in RTDB /buses yet.</td></tr>`
      : rtdbSummary.units.map((u) => {
          const clockStr = u.timestamp ? new Date(u.timestamp).toLocaleString() : "No timestamp";
          const badgeHtml = u.isOnlineNow
            ? `<span class="status-badge is-online">Online</span>`
            : u.isSilent
              ? `<span class="status-badge is-silent">Silent &gt; ${thresholdMin}m</span>`
              : `<span class="status-badge is-offline">Offline</span>`;
          const unitClient = (appState.clients && u.clientId && appState.clients[u.clientId]) || { id: u.clientId, name: u.clientName };
          return `
            <tr>
              <td><strong>${escHtml(u.busNumber)}</strong><span class="cell-sub">${escHtml(u.id)}</span></td>
              <td>${renderClientLockup(unitClient, "", true)}</td>
              <td>${escHtml(u.driverName)}<span class="cell-sub">${escHtml(u.plateNumber)}</span></td>
              <td class="num-col">${u.speed} km/h<span class="cell-sub">${escHtml(formatCardinalHeading(u.heading))}${u.accuracy != null ? ` · ±${Math.round(u.accuracy)}m` : ""}</span></td>
              <td><strong>${formatRelativeTime(u.timestamp)}</strong><span class="cell-sub">${escHtml(clockStr)}</span></td>
              <td>${badgeHtml}</td>
            </tr>
          `;
        }).join("");
    setHtmlIfChanged(unitsBody, unitsHtml);
  }

  const mapFilter = document.getElementById("sysMapClientFilter");
  if (mapFilter) {
    const prevVal = mapFilter.value || "all";
    const optHtml = `<option value="all">All Clients</option>` + getClientsArray().map((c) => `<option value="${escHtml(c.id)}">${escHtml(c.name)}</option>`).join("");
    if (setHtmlIfChanged(mapFilter, optHtml)) {
      mapFilter.value = [...mapFilter.options].some((o) => o.value === prevVal) ? prevVal : "all";
    }
  }

  const sysAlertsEl = document.getElementById("sysAlertsBox");
  if (sysAlertsEl) {
    const sysAlertsHtml = infraAlerts.slice(0, 4).map((a) => `
      <div class="alert-row is-${a.severity}">
        <div class="alert-row-head"><strong>${escHtml(a.title)}</strong></div>
        <p>${escHtml(a.detail)}</p>
      </div>
    `).join("") || `<div class="alert-row is-green"><div class="alert-row-head"><strong>Telemetry Clear</strong></div><p>No quota warnings or silent units.</p></div>`;
    setHtmlIfChanged(sysAlertsEl, sysAlertsHtml);
  }

  syncSysadminMapMarkers(rtdbSummary.units);
}

function renderAuditView() {
  const allLogs = appState.auditLog || [];
  const catFilter = document.getElementById("auditCategoryFilter")?.value || "all";
  const logs = allLogs.filter((l) => catFilter === "all" || l.category === catFilter);
  document.getElementById("auditCountBadge").textContent = `${logs.length} Event${logs.length === 1 ? "" : "s"}`;

  const previewEl = document.getElementById("auditSummaryPreview");
  if (previewEl) {
    if (allLogs.length === 0) {
      previewEl.textContent = "Minimized · Expand to inspect RBAC role, fee, interval, and quota changes.";
    } else {
      const latest = allLogs[0];
      previewEl.textContent = `${allLogs.length} logged event${allLogs.length === 1 ? "" : "s"} · Latest: ${latest.category} (${latest.target}) — ${new Date(latest.timestamp).toLocaleString()}`;
    }
  }

  const tbody = document.getElementById("auditLogTableBody");
  if (tbody) {
    const auditHtml = logs.length === 0
      ? `<tr><td colspan="6" class="empty-table-cell">No audit changes logged yet. Any fee, GPS interval, limit, client, or role change is recorded here automatically.</td></tr>`
      : logs.map((l) => `
          <tr>
            <td>${new Date(l.timestamp).toLocaleString()}</td>
            <td>${escHtml(l.actor)}</td>
            <td><span class="mono-index-tag">${escHtml(l.role)}</span></td>
            <td>${escHtml(l.category)}</td>
            <td><strong>${escHtml(l.target)}</strong></td>
            <td>${escHtml(l.change)}</td>
          </tr>
        `).join("");
    setHtmlIfChanged(tbody, auditHtml);
  }

  const dirBody = document.getElementById("rbacDirectoryBody");
  if (dirBody) {
    const rows = [];
    const currentEmail = (currentUser && currentUser.email) || sessionStorage.getItem("bt_auth_email") || "Signed-in Owner";
    rows.push({ email: currentEmail, role: actualUserRole, scope: "Current Session" });
    Object.entries(appState.roleInvites || {}).forEach(([k, role]) => {
      const email = k.replace(/,/g, ".");
      if (email.toLowerCase() !== currentEmail.toLowerCase()) {
        rows.push({ email, role, scope: "Assigned Role" });
      }
    });
    const dirHtml = rows.map((r) => `
      <tr>
        <td><strong>${escHtml(r.email)}</strong></td>
        <td><span class="status-badge is-active">${escHtml(r.role)}</span></td>
        <td>${escHtml(r.scope)}</td>
      </tr>
    `).join("");
    setHtmlIfChanged(dirBody, dirHtml);
  }
}

function renderAll() {
  const activeMonth = document.getElementById("accountingMonthFilter")?.value || getCurrentMonthKey();
  const monthEl = document.getElementById("heroActiveMonthLabel");
  if (monthEl) monthEl.textContent = activeMonth;

  const clientMetaEl = document.getElementById("sidebarClientCountMeta");
  if (clientMetaEl) {
    const totalClients = getClientsArray().length;
    clientMetaEl.textContent = `${totalClients} Client${totalClients === 1 ? "" : "s"} · RTDB Live`;
  }

  const invClientSel = document.getElementById("invClientSelect");
  if (invClientSel) {
    const prev = invClientSel.value;
    const invOptsHtml = getClientsArray().map((c) => `<option value="${escHtml(c.id)}">${escHtml(c.name)}</option>`).join("");
    if (setHtmlIfChanged(invClientSel, invOptsHtml) && [...invClientSel.options].some((o) => o.value === prev)) {
      invClientSel.value = prev;
    }
  }

  const rtdbSummary = computeRtdbUsageAndLimits();
  renderWorkingHoursBars();
  renderSharedRtdbWidget(rtdbSummary);

  const role = getEffectiveRole();
  if (activeViewKey === "overview" && role === "owner") {
    renderOwnerOverview(rtdbSummary, activeMonth);
  } else if (activeViewKey === "accounting" && (role === "owner" || role === "accounting")) {
    renderAccountingView(rtdbSummary, activeMonth);
  } else if (activeViewKey === "sysadmin" && (role === "owner" || role === "sysadmin")) {
    renderSystemAdminView(rtdbSummary);
  } else if (activeViewKey === "audit" && role === "owner") {
    renderAuditView();
  }
}

function ensureSysadminMap() {
  const container = document.getElementById("sysadminLiveMap");
  if (!container) return;

  if (liveMapInstance) {
    requestAnimationFrame(() => liveMapInstance.resize());
    return;
  }

  if (typeof maplibregl === "undefined") {
    const overlay = document.getElementById("sysMapStatusOverlay");
    if (overlay) overlay.textContent = "MapLibre offline";
    return;
  }

  try {
    liveMapInstance = new maplibregl.Map({
      container: "sysadminLiveMap",
      style: OPENFREEMAP_LIBERTY_STYLE,
      center: [120.99, 13.94],
      zoom: 9.8,
      attributionControl: false
    });

    liveMapInstance.on("dragstart", () => {
      hasSysMapUserMoved = true;
    });
    liveMapInstance.on("zoomstart", (evt) => {
      if (evt && evt.originalEvent) hasSysMapUserMoved = true;
    });

    liveMapInstance.on("load", () => {
      syncSysadminMapMarkers(getAllTrackedUnits(appState.rtdbMetrics.silentThresholdMin || 15));
    });
  } catch (e) {
    const overlay = document.getElementById("sysMapStatusOverlay");
    if (overlay) overlay.textContent = "Map init error";
  }
}

const sysMapUnitTrackState = Object.create(null);

function calcDashDistanceMeters(lngLatA, lngLatB) {
  if (!lngLatA || !lngLatB) return Infinity;
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lngLatB[1] - lngLatA[1]);
  const dLng = toRad(lngLatB[0] - lngLatA[0]);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lngLatA[1])) * Math.cos(toRad(lngLatB[1])) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getValidUnitCoords(u) {
  if (!u || u.lat == null || u.lng == null) return null;
  const lat = Number(u.lat);
  const lng = Number(u.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const acc = u.accuracy != null && Number.isFinite(Number(u.accuracy)) ? Number(u.accuracy) : null;
  if (acc != null && acc > 500 && !sysMapUnitTrackState[u.id]) return null;
  return [lng, lat];
}

function resolveFilteredDashUnitCoords(u) {
  const rawLngLat = getValidUnitCoords(u);
  if (!rawLngLat) return null;

  const now = Date.now();
  const ts = Number(u.timestamp || 0);
  const acc = u.accuracy != null && Number.isFinite(Number(u.accuracy)) && Number(u.accuracy) > 0 ? Number(u.accuracy) : null;
  const prev = sysMapUnitTrackState[u.id];

  if (!u.isOnlineNow) {
    if (acc != null && acc > 500) {
      return prev ? prev.lngLat : null;
    }
    sysMapUnitTrackState[u.id] = { lngLat: rawLngLat, timestamp: ts, receivedAtMs: now, accuracy: acc, pendingJump: null };
    return rawLngLat;
  }

  if (!prev && acc != null && acc > 300) return null;
  if (prev) {
    if (ts > 0 && prev.timestamp > 0 && ts < prev.timestamp) return prev.lngLat;
    const ageMs = now - prev.receivedAtMs;
    if (acc != null && acc > 150 && ageMs < 180000) return prev.lngLat;

    const dist = calcDashDistanceMeters(prev.lngLat, rawLngLat);
    if (prev.accuracy != null && acc != null && prev.accuracy <= 20 && acc > 85 && ageMs < 20000 && dist > 45) {
      return prev.lngLat;
    }
    const dtSec = ts > prev.timestamp && prev.timestamp > 0 ? Math.max(1, (ts - prev.timestamp) / 1000) : Math.max(1, ageMs / 1000);
    const maxPlausible = Math.max(120, dtSec * 45 + (acc || 25) * 1.5);
    const isAccuracyUpgrade = prev.accuracy != null && acc != null && prev.accuracy >= 45 && acc <= 20 && dist <= (prev.accuracy * 2.5 + 100);
    if (dist > maxPlausible && !isAccuracyUpgrade) {
      const pend = prev.pendingJump;
      if (pend && (now - pend.atMs) <= 20000) {
        const candDist = calcDashDistanceMeters(pend.lngLat, rawLngLat);
        const candDtSec = Math.max(1, (now - pend.atMs) / 1000);
        if (candDist <= Math.max(120, candDtSec * 45 + (acc || 25) * 1.5)) {
          sysMapUnitTrackState[u.id] = { lngLat: rawLngLat, timestamp: ts, receivedAtMs: now, accuracy: acc, pendingJump: null };
          return rawLngLat;
        }
      }
      prev.pendingJump = { lngLat: rawLngLat, atMs: now };
      return prev.lngLat;
    }
  }

  sysMapUnitTrackState[u.id] = { lngLat: rawLngLat, timestamp: ts || (prev ? prev.timestamp : 0), receivedAtMs: now, accuracy: acc, pendingJump: null };
  return rawLngLat;
}

function focusSysadminMapCoords(coords) {
  if (!liveMapInstance || !Array.isArray(coords) || coords.length === 0) return;
  if (coords.length === 1) {
    liveMapInstance.flyTo({ center: coords[0], zoom: 14.5, duration: 900 });
    return;
  }
  const bounds = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
  liveMapInstance.fitBounds(bounds, { padding: 48, maxZoom: 14, duration: 900 });
}

function syncSysadminMapMarkers(units) {
  if (!liveMapInstance || typeof maplibregl === "undefined") return;
  const filterClientId = document.getElementById("sysMapClientFilter")?.value || "all";

  liveMapMarkers.forEach((m) => m.remove());
  liveMapMarkers = [];

  const filtered = units
    .filter((u) => filterClientId === "all" || u.clientId === filterClientId)
    .map((u) => ({ unit: u, coords: resolveFilteredDashUnitCoords(u) }))
    .filter((entry) => Boolean(entry.coords));

  filtered.forEach(({ unit: u, coords }) => {
    const clientObj = (appState.clients && u.clientId && appState.clients[u.clientId]) || { id: u.clientId, name: u.clientName };
    const logoUrl = getClientLogoUrl(clientObj);
    const el = document.createElement("div");
    const applyFallbackDot = () => {
      el.className = "";
      el.innerHTML = "";
      el.style.width = "14px";
      el.style.height = "14px";
      el.style.borderRadius = "50%";
      el.style.background = u.isOnlineNow ? "#148056" : "#C78E18";
      el.style.border = "2.5px solid #FFFFFF";
      el.style.boxShadow = "0 0 0 1.5px #0F1F38";
      el.style.cursor = "pointer";
    };
    if (logoUrl) {
      el.className = `map-emblem-pin${u.isOnlineNow ? "" : " is-stale"}`;
      el.title = `${u.busNumber} · ${u.clientName}`;
      const img = document.createElement("img");
      img.src = logoUrl;
      img.alt = u.clientName || "Fleet Emblem";
      img.addEventListener("error", applyFallbackDot, { once: true });
      el.appendChild(img);
    } else {
      applyFallbackDot();
    }

    const accStr = u.accuracy > 0 ? `<br>Accuracy: ±${Math.round(u.accuracy)}m` : "";
    const headingStr = `<br>Heading: ${escHtml(formatCardinalHeading(u.heading))}`;
    const popup = new maplibregl.Popup({ offset: logoUrl ? 18 : 14 }).setHTML(
      `<strong>${escHtml(u.busNumber)}</strong> (${escHtml(u.clientName)})<br>Status: ${u.isOnlineNow ? "Online" : "Last Known"}<br>Last seen: ${formatRelativeTime(u.timestamp)}<br>Speed: ${u.speed} km/h${headingStr}${accStr}`
    );

    const marker = new maplibregl.Marker({ element: el, anchor: "center" })
      .setLngLat(coords)
      .setPopup(popup)
      .addTo(liveMapInstance);
    liveMapMarkers.push(marker);
  });

  if (!hasSysMapAutoCentered && !hasSysMapUserMoved && filtered.length > 0) {
    const onlineCoords = filtered.filter((e) => e.unit.isOnlineNow).map((e) => e.coords);
    const targetCoords = onlineCoords.length > 0 ? onlineCoords : filtered.map((e) => e.coords);
    if (targetCoords.length > 0) {
      hasSysMapAutoCentered = true;
      focusSysadminMapCoords(targetCoords);
    }
  }

  const overlay = document.getElementById("sysMapStatusOverlay");
  if (overlay) {
    const sched = getWorkingHoursSchedule();
    if (sched.enabled && !isWithinWorkingHours(sched)) {
      overlay.textContent = `Privacy Mode · Tracking paused after working hours (${sched.start}–${sched.end})`;
    } else {
      const onlineCount = filtered.filter((e) => e.unit.isOnlineNow).length;
      overlay.textContent = `${onlineCount} online / ${filtered.length} plotted`;
    }
  }
}

document.getElementById("sysMapClientFilter")?.addEventListener("change", () => {
  hasSysMapAutoCentered = false;
  hasSysMapUserMoved = false;
  renderAll();
});
document.getElementById("btnSysMapFit")?.addEventListener("click", () => {
  if (!liveMapInstance) return;
  const units = getAllTrackedUnits(appState.rtdbMetrics.silentThresholdMin || 15);
  const filterId = document.getElementById("sysMapClientFilter")?.value || "all";
  const plotted = units.filter((u) => getValidUnitCoords(u) && (filterId === "all" || u.clientId === filterId));
  const onlineCoords = plotted.filter((u) => u.isOnlineNow).map(getValidUnitCoords).filter(Boolean);
  const coords = onlineCoords.length > 0 ? onlineCoords : plotted.map(getValidUnitCoords).filter(Boolean);
  focusSysadminMapCoords(coords);
});

function openModalEl(id) {
  const m = document.getElementById(id);
  if (!m) return;
  m.classList.add("open");
  m.setAttribute("aria-hidden", "false");
}
function closeModalEl(id) {
  const m = document.getElementById(id);
  if (!m) return;
  m.classList.remove("open");
  m.setAttribute("aria-hidden", "true");
}

function syncClientModalCutoffBadge() {
  const wStartInput = document.getElementById("clientWorkStartInput");
  const wEndInput = document.getElementById("clientWorkEndInput");
  const badge = document.getElementById("clientModalCutoffBadge");
  if (!badge) return;
  const active = isTimeRangeActiveNow(wStartInput?.value || "05:00", wEndInput?.value || "21:00");
  badge.className = `status-badge ${active ? "is-active" : "is-amber"}`;
  badge.textContent = active ? "Live Tracking Active" : "Cut Off · Off-Hours";
}

function openClientModal(clientId) {
  const role = getEffectiveRole();
  const c = clientId ? appState.clients[clientId] : null;
  const defaultWh = getWorkingHoursSchedule();
  const ep = splitCorridorEndpoints(c?.corridor, c?.routeFrom, c?.routeTo);
  document.getElementById("clientIdInput").value = c ? c.id : "";
  document.getElementById("clientNameInput").value = c ? c.name : "";
  const fromEl = document.getElementById("clientRouteFromInput");
  const toEl = document.getElementById("clientRouteToInput");
  const corrEl = document.getElementById("clientCorridorInput");
  if (fromEl) fromEl.value = ep.from;
  if (toEl) toEl.value = ep.to;
  if (corrEl) corrEl.value = ep.combined;
  document.getElementById("clientPlanInput").value = c ? (c.plan || "Standard Fleet") : "Standard Fleet";
  document.getElementById("clientStatusInput").value = c ? (c.status || "active") : "active";
  document.getElementById("clientUnitsInput").value = c ? Number(c.unitsContracted || 0) : 4;
  document.getElementById("clientFeeInput").value = c && c.monthlyFee != null ? c.monthlyFee : "";
  document.getElementById("clientIntervalInput").value = c ? String(c.gpsIntervalSec || 5) : "5";
  document.getElementById("clientJoinDateInput").value = c ? (c.joinDate || getCurrentMonthKey() + "-01") : getCurrentMonthKey() + "-01";
  const wStartInput = document.getElementById("clientWorkStartInput");
  const wEndInput = document.getElementById("clientWorkEndInput");
  if (wStartInput) wStartInput.value = c ? (c.workStart || defaultWh.start || "05:00") : (defaultWh.start || "05:00");
  if (wEndInput) wEndInput.value = c ? (c.workEnd || defaultWh.end || "21:00") : (defaultWh.end || "21:00");
  syncClientModalCutoffBadge();

  const onlyBilling = role === "accounting";
  document.getElementById("clientNameInput").disabled = onlyBilling;
  if (fromEl) fromEl.disabled = onlyBilling;
  if (toEl) toEl.disabled = onlyBilling;
  if (corrEl) corrEl.disabled = onlyBilling;
  document.getElementById("clientUnitsInput").disabled = onlyBilling;
  document.getElementById("clientIntervalInput").disabled = onlyBilling;
  document.getElementById("clientJoinDateInput").disabled = onlyBilling;
  if (wStartInput) wStartInput.disabled = onlyBilling;
  if (wEndInput) wEndInput.disabled = onlyBilling;

  const delBtn = document.getElementById("btnDeleteClientModal");
  if (delBtn) {
    const canDeleteInModal = role === "owner" && actualUserRole === "owner" && Boolean(c && c.id && c.id !== ANCHOR_CLIENT_ID);
    delBtn.classList.toggle("is-hidden", !canDeleteInModal);
    delBtn.dataset.clientId = c ? c.id : "";
  }

  openModalEl("clientModal");
}

async function deleteClientById(clientId) {
  if (actualUserRole !== "owner" || getEffectiveRole() !== "owner") return;
  const cid = String(clientId || "").trim();
  if (!cid || cid === ANCHOR_CLIENT_ID) return;
  const clientObj = appState.clients && appState.clients[cid];
  if (!clientObj) return;

  const driverMap = (appState.driverAccounts && appState.driverAccounts[cid]) || {};
  const driverEntries = Object.values(driverMap).filter(Boolean);
  const confirmMsg = driverEntries.length > 0
    ? `Delete client "${clientObj.name}"?\n\nThis will remove the client, its working hours cutoff, ${driverEntries.length} driver login record(s), and its fleet bus slots from the Dashboard.`
    : `Delete client "${clientObj.name}"?\n\nThis will remove the client, its working hours cutoff, and its fleet bus slots from the Dashboard.`;

  if (!window.confirm(confirmMsg)) return;

  const scopedBusIds = new Set();
  getClientBusSlots(cid).forEach((slot) => {
    if (slot.busId && slot.busId.startsWith(`${cid}__`)) {
      scopedBusIds.add(slot.busId);
    }
  });
  driverEntries.forEach((acc) => {
    if (acc.busId && acc.busId.startsWith(`${cid}__`)) {
      scopedBusIds.add(acc.busId);
    }
  });
  Object.entries(liveBuses || {}).forEach(([bId, bus]) => {
    if (bId.startsWith(`${cid}__`) || (bus && bus.clientId === cid && !["bus_01", "bus_02", "bus_03", "bus_04"].includes(bId))) {
      scopedBusIds.add(bId);
    }
  });

  const clientName = clientObj.name || cid;
  delete appState.clients[cid];
  if (appState.trackingScheduleByClient) {
    delete appState.trackingScheduleByClient[cid];
  }
  if (appState.driverAccounts) {
    delete appState.driverAccounts[cid];
  }

  Object.keys(sessionDriverPinCache).forEach((cacheKey) => {
    if (cacheKey.startsWith(`${cid}::`)) {
      delete sessionDriverPinCache[cacheKey];
    }
  });
  const pinVault = readDriverPinVault();
  let vaultChanged = false;
  Object.keys(pinVault).forEach((cacheKey) => {
    if (cacheKey.startsWith(`${cid}::`)) {
      delete pinVault[cacheKey];
      vaultChanged = true;
    }
  });
  if (vaultChanged) writeDriverPinVault(pinVault);

  try {
    const namesMap = getDashSavedDriverNamesMap();
    let changedNames = false;
    Object.keys(namesMap).forEach((k) => {
      if (k.startsWith(`${cid}__`)) {
        delete namesMap[k];
        changedNames = true;
      }
    });
    if (changedNames) {
      localStorage.setItem(DASH_DRIVER_NAMES_KEY, JSON.stringify(namesMap));
    }
  } catch (e) {}

  await persistNode(`clients/${cid}`, null);
  await persistNode(`trackingSchedule/byClient/${cid}`, null);
  for (const acc of driverEntries) {
    if (acc.uid) {
      await persistNode(`driverDirectory/${acc.uid}`, null);
    }
  }
  await persistNode(`driverAccounts/${cid}`, null);

  for (const bId of scopedBusIds) {
    if (liveBuses && liveBuses[bId]) {
      delete liveBuses[bId];
    }
    await persistNode(`buses/${bId}`, null);
  }

  if (dashSelectedClientId === cid) {
    dashSelectedClientId = ANCHOR_CLIENT_ID;
    dashSelectedQrBusId = "bus_01";
    dashQrInputsDirty = false;
    dashQrSyncedContextKey = "";
    saveDashQrContext(dashSelectedClientId, dashSelectedQrBusId);
  }

  const clientModalEl = document.getElementById("clientModal");
  if (clientModalEl && clientModalEl.classList.contains("open")) {
    closeModalEl("clientModal");
  }

  await recordAuditEvent("Clients", clientName, `Deleted added client '${clientName}' (${cid}) and its schedule/driver/bus records`);
  renderAll();
}

document.getElementById("clientWorkStartInput")?.addEventListener("input", syncClientModalCutoffBadge);
document.getElementById("clientWorkEndInput")?.addEventListener("input", syncClientModalCutoffBadge);

const resolvingRequestIds = new Set();

function showClientRequestStatus(text, isWarn) {
  const el = document.getElementById("clientRequestsStatus");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("is-warn", Boolean(isWarn));
  el.hidden = !text;
}

async function resolveClientRequest(reqId, decision, triggerBtn) {
  if (resolvingRequestIds.has(reqId)) return;
  const requests = getPendingClientRequests();
  const req = requests.find((r) => r.id === reqId);
  if (!req) return;

  resolvingRequestIds.add(reqId);
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = decision === "accept" ? "Accepting…" : "Declining…";
  }

  try {
    if (decision === "accept") {
      const newId = slugifyId(req.company || `client-${Date.now()}`);
      const defaultWh = getWorkingHoursSchedule();
      const ep = splitCorridorEndpoints(req.route, req.routeFrom, req.routeTo);
      const wStart = req.workStart || defaultWh.start || "05:00";
      const wEnd = req.workEnd || defaultWh.end || "21:00";
      const newClient = {
        id: newId,
        name: req.company || "New Transit Operator",
        routeFrom: ep.from,
        routeTo: ep.to,
        corridor: ep.combined,
        plan: "Standard Fleet",
        status: "active",
        unitsContracted: Math.max(1, Number(req.fleetCount || 4)),
        monthlyFee: null,
        joinDate: new Date().toISOString().slice(0, 10),
        churnDate: null,
        gpsIntervalSec: 15,
        workStart: wStart,
        workEnd: wEnd,
        contactEmail: req.contact || "",
        contactPhone: req.phone || "",
        logoUrl: normalizeClientLogoUrl(req.logoDataUrl) || null
      };
      appState.clients[newId] = newClient;
      await persistNode(`clients/${newId}`, newClient);
      await persistNode(`trackingSchedule/byClient/${newId}`, {
        enabled: appState.rtdbMetrics.workingHours?.enabled !== false,
        start: wStart,
        end: wEnd,
        updatedAt: Date.now()
      });
      dashSelectedClientId = newId;
      dashSelectedQrBusId = resolveScopedBusId(newId, "bus_01");
      dashQrInputsDirty = false;
      dashQrSyncedContextKey = "";
      saveDashQrContext(dashSelectedClientId, dashSelectedQrBusId);
      await recordAuditEvent("Clients", newClient.name, `Accepted corridor request (${newClient.unitsContracted} buses · ${newClient.corridor} · Hours ${wStart}–${wEnd}${req.phone ? ` · ${req.phone}` : ""})`);
    } else {
      await recordAuditEvent("Clients", req.company || reqId, `Declined corridor request (${req.route || "—"}${req.phone ? ` · ${req.phone}` : ""})`);
    }

    let emailRes = { ok: false, reason: "not_configured" };
    if (window.btEmailBridge && typeof window.btEmailBridge.send === "function") {
      emailRes = await window.btEmailBridge.send(decision === "accept" ? "accepted" : "declined", req);
    }

    if (appState.clientRequests && appState.clientRequests[reqId]) {
      delete appState.clientRequests[reqId];
    }
    await persistNode(`clientRequests/${reqId}`, null);

    try {
      const localList = JSON.parse(localStorage.getItem("busTrackerClientInquiries") || "[]");
      if (Array.isArray(localList)) {
        const filtered = localList.filter((item, idx) => {
          const itemId = item.id || `local_${item.timestamp || idx}`;
          return itemId !== reqId && !(item.company === req.company && item.timestamp === req.timestamp);
        });
        localStorage.setItem("busTrackerClientInquiries", JSON.stringify(filtered));
      }
      const lastAvail = JSON.parse(localStorage.getItem("bt_last_avail_request_v1") || "null");
      if (lastAvail && (lastAvail.id === reqId || (lastAvail.company === req.company && lastAvail.timestamp === req.timestamp))) {
        localStorage.removeItem("bt_last_avail_request_v1");
      }
    } catch (e) {}

    const verb = decision === "accept" ? "Confirmed" : "Declined";
    if (emailRes && emailRes.ok) {
      showClientRequestStatus(`${verb} ${req.company || "request"} — Email sent to ${req.contact || "operator"} ("${verb}, we'll get back to you shortly").`, false);
    } else if (emailRes && emailRes.reason === "not_configured") {
      showClientRequestStatus(`${verb} ${req.company || "request"} — Click "Email Script" above to paste your Google Apps Script URL for auto-emails.`, true);
    } else {
      showClientRequestStatus(`${verb} ${req.company || "request"} — Request updated, but email delivery failed (${emailRes?.message || "check script"}).`, true);
    }

    renderAll();
  } finally {
    resolvingRequestIds.delete(reqId);
  }
}

(function initEmailScriptSettings() {
  const toggleBtn = document.getElementById("btnToggleEmailScriptBar");
  const bar = document.getElementById("emailScriptConfigBar");
  const statusEl = document.getElementById("emailScriptSaveStatus");
  const dot = document.getElementById("emailScriptStatusDot");
  const btnLabel = document.getElementById("emailScriptBtnLabel");
  const deployIdEl = document.getElementById("emailScriptDeployId");
  const lockedUrlEl = document.getElementById("emailScriptLockedUrl");

  const healthDot = document.getElementById("emailHealthDot");
  const healthBadge = document.getElementById("emailHealthBadge");
  const healthMeta = document.getElementById("emailHealthMeta");
  const pingBtn = document.getElementById("btnPingEmailScript");
  const openTestBtn = document.getElementById("btnOpenTestEmail");
  const testToInput = document.getElementById("emailScriptTestToInput");
  const sendTestBtn = document.getElementById("btnSendTestEmail");

  if (!toggleBtn || !bar) return;

  function shortDeployId(id) {
    if (!id) return "—";
    if (id.length <= 16) return id;
    return `${id.slice(0, 8)}…${id.slice(-6)}`;
  }

  function applyDotState(el, mode) {
    if (!el) return;
    el.classList.remove("is-connected", "is-error", "is-checking");
    if (mode === "online") el.classList.add("is-connected");
    else if (mode === "offline") el.classList.add("is-error");
    else el.classList.add("is-checking");
  }

  function paintChecking(msg) {
    applyDotState(dot, "checking");
    applyDotState(healthDot, "checking");
    if (btnLabel) btnLabel.textContent = "Checking Script…";
    if (healthBadge) {
      healthBadge.textContent = "Checking…";
      healthBadge.className = "email-health-badge is-checking";
    }
    if (healthMeta) healthMeta.textContent = msg || "Pinging script.google.com…";
  }

  function paintHealthResult(res) {
    const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    if (deployIdEl) deployIdEl.textContent = shortDeployId(res && res.deploymentId);
    if (lockedUrlEl && res && res.url) lockedUrlEl.textContent = res.url;

    if (res && res.ok) {
      applyDotState(dot, "online");
      applyDotState(healthDot, "online");
      if (btnLabel) btnLabel.textContent = `Email Online · ${res.latencyMs}ms`;
      if (healthBadge) {
        healthBadge.textContent = "Online";
        healthBadge.className = "email-health-badge is-online";
      }
      if (healthMeta) {
        healthMeta.textContent = `${res.latencyMs}ms · Locked ID ${shortDeployId(res.deploymentId)} · Checked ${timeStr}`;
      }
    } else {
      applyDotState(dot, "offline");
      applyDotState(healthDot, "offline");
      if (btnLabel) btnLabel.textContent = "Email Script Error";
      if (healthBadge) {
        healthBadge.textContent = "Offline";
        healthBadge.className = "email-health-badge is-offline";
      }
      if (healthMeta) {
        healthMeta.textContent = `${(res && res.error) || "Unable to reach script.google.com"} · ${timeStr}`;
      }
    }
  }

  async function runLiveHealthCheck() {
    if (!window.btEmailBridge || typeof window.btEmailBridge.checkHealth !== "function") return null;
    if (pingBtn) {
      pingBtn.disabled = true;
      pingBtn.textContent = "Pinging…";
    }
    paintChecking("Pinging script.google.com…");
    try {
      const res = await window.btEmailBridge.checkHealth();
      paintHealthResult(res);
      return res;
    } finally {
      if (pingBtn) {
        pingBtn.disabled = false;
        pingBtn.textContent = "Ping Test";
      }
    }
  }

  function openTestDrawer() {
    bar.hidden = false;
    toggleBtn.setAttribute("aria-expanded", "true");
    if (testToInput && !testToInput.value && currentUser && currentUser.email) {
      testToInput.value = currentUser.email;
    }
    if (testToInput) testToInput.focus();
  }

  toggleBtn.addEventListener("click", () => {
    if (bar.hidden) {
      openTestDrawer();
    } else {
      bar.hidden = true;
      toggleBtn.setAttribute("aria-expanded", "false");
    }
  });

  if (openTestBtn) {
    openTestBtn.addEventListener("click", openTestDrawer);
  }

  if (pingBtn) {
    pingBtn.addEventListener("click", runLiveHealthCheck);
  }

  if (sendTestBtn && testToInput) {
    sendTestBtn.addEventListener("click", async () => {
      const target = (testToInput.value || "").trim() || (currentUser && currentUser.email) || "";
      if (!target || !target.includes("@")) {
        if (statusEl) {
          statusEl.textContent = "Enter a valid email address to receive the test email.";
          statusEl.style.color = "var(--route-red)";
        }
        testToInput.focus();
        return;
      }
      testToInput.value = target;
      sendTestBtn.disabled = true;
      const prevTxt = sendTestBtn.textContent;
      sendTestBtn.textContent = "Sending Test…";
      try {
        const res = await window.btEmailBridge.sendTest(target);
        if (res && res.ok) {
          if (statusEl) {
            statusEl.textContent = `Test email sent to ${target}${res.latencyMs ? ` (${res.latencyMs}ms)` : ""}! Check your inbox/spam folder.`;
            statusEl.style.color = "var(--route-green)";
          }
          showClientRequestStatus(`Google Apps Script test email delivered to ${target}.`, false);
        } else {
          if (statusEl) {
            statusEl.textContent = `Test email failed: ${(res && res.message) || "Check Apps Script permissions."}`;
            statusEl.style.color = "var(--route-red)";
          }
        }
      } finally {
        sendTestBtn.disabled = false;
        sendTestBtn.textContent = prevTxt;
      }
    });
  }

  if (window.btEmailBridge) {
    if (deployIdEl) deployIdEl.textContent = shortDeployId(window.btEmailBridge.extractDeploymentId());
    if (lockedUrlEl) lockedUrlEl.textContent = window.btEmailBridge.defaultUrl;
    runLiveHealthCheck();
  }
})();

async function saveWorkingHoursSchedule(sourcePrefix) {
  const isSys = sourcePrefix === "sys";
  const toggleEl = document.getElementById(isSys ? "sysWorkHoursEnabledToggle" : "workHoursEnabledToggle");
  const startEl = document.getElementById(isSys ? "sysWorkHoursStartInput" : "workHoursStartInput");
  const endEl = document.getElementById(isSys ? "sysWorkHoursEndInput" : "workHoursEndInput");
  const saveBtn = document.getElementById(isSys ? "btnSaveSysWorkHours" : "btnSaveWorkHours");

  const updated = {
    enabled: toggleEl ? Boolean(toggleEl.checked) : true,
    start: (startEl && startEl.value) || "05:00",
    end: (endEl && endEl.value) || "21:00",
    updatedAt: Date.now()
  };

  workHoursInputsDirty = false;
  appState.rtdbMetrics.workingHours = updated;
  if (!appState.trackingScheduleByClient) appState.trackingScheduleByClient = {};
  if (appState.clients && appState.clients["miracles-uv-express"]) {
    appState.clients["miracles-uv-express"].workStart = updated.start;
    appState.clients["miracles-uv-express"].workEnd = updated.end;
    await persistNode("clients/miracles-uv-express/workStart", updated.start);
    await persistNode("clients/miracles-uv-express/workEnd", updated.end);
  }
  try {
    localStorage.setItem("bt_working_hours_schedule", JSON.stringify(updated));
  } catch (e) {}

  await persistNode("rtdbMetrics/workingHours", updated);
  await persistNode("trackingSchedule/enabled", updated.enabled);
  await persistNode("trackingSchedule/start", updated.start);
  await persistNode("trackingSchedule/end", updated.end);
  await persistNode("trackingSchedule/updatedAt", updated.updatedAt);
  if (appState.clients && appState.clients["miracles-uv-express"]) {
    appState.trackingScheduleByClient["miracles-uv-express"] = updated;
    await persistNode("trackingSchedule/byClient/miracles-uv-express", updated);
  }
  await recordAuditEvent(
    "GPS Intervals",
    "Working Hours Privacy",
    updated.enabled ? `Working hours set: ${updated.start} – ${updated.end} (Auto-stop enabled)` : "Working hours cutoff disabled (24/7)"
  );

  if (saveBtn) {
    const prev = saveBtn.textContent;
    saveBtn.textContent = "Saved & Synced!";
    setTimeout(() => { saveBtn.textContent = prev; }, 1600);
  }

  if (updated.enabled && !isWithinWorkingHours(updated)) {
    liveBuses = {};
  } else {
    pollBusesRestFallback();
  }
  renderAll();
}

[
  "workHoursStartInput",
  "workHoursEndInput",
  "sysWorkHoursStartInput",
  "sysWorkHoursEndInput"
].forEach((id) => {
  document.getElementById(id)?.addEventListener("input", () => {
    workHoursInputsDirty = true;
  });
});

document.getElementById("btnSaveWorkHours")?.addEventListener("click", () => saveWorkingHoursSchedule("overview"));
document.getElementById("btnSaveSysWorkHours")?.addEventListener("click", () => saveWorkingHoursSchedule("sys"));
document.getElementById("workHoursEnabledToggle")?.addEventListener("change", () => saveWorkingHoursSchedule("overview"));
document.getElementById("sysWorkHoursEnabledToggle")?.addEventListener("change", () => saveWorkingHoursSchedule("sys"));

document.getElementById("btnAddClientOverview")?.addEventListener("click", () => openClientModal(null));
document.getElementById("closeClientModal")?.addEventListener("click", () => closeModalEl("clientModal"));

document.getElementById("btnDeleteClientModal")?.addEventListener("click", (e) => {
  const cid = e.currentTarget?.dataset?.clientId || document.getElementById("clientIdInput")?.value || "";
  if (cid) deleteClientById(cid);
});

document.addEventListener("click", (e) => {
  const editBtn = e.target.closest("[data-edit-client]");
  if (editBtn) openClientModal(editBtn.dataset.editClient);

  const deleteClientBtn = e.target.closest("[data-delete-client]");
  if (deleteClientBtn) deleteClientById(deleteClientBtn.dataset.deleteClient);

  const acceptBtn = e.target.closest("[data-accept-request]");
  if (acceptBtn) resolveClientRequest(acceptBtn.dataset.acceptRequest, "accept", acceptBtn);

  const declineBtn = e.target.closest("[data-decline-request]");
  if (declineBtn) resolveClientRequest(declineBtn.dataset.declineRequest, "decline", declineBtn);

  const cycleInvBtn = e.target.closest("[data-cycle-invoice]");
  if (cycleInvBtn) {
    const inv = (appState.billing.invoices || []).find((x) => x.id === cycleInvBtn.dataset.cycleInvoice);
    if (inv) {
      const oldStatus = inv.status;
      inv.status = oldStatus === "unpaid" ? "paid" : oldStatus === "paid" ? "overdue" : "unpaid";
      persistNode("billing/invoices", appState.billing.invoices);
      recordAuditEvent("Fees & Billing", inv.clientName, `Invoice ${inv.month} status: ${oldStatus} -> ${inv.status}`);
      renderAll();
    }
  }

  const delExpBtn = e.target.closest("[data-del-expense]");
  if (delExpBtn) {
    const id = delExpBtn.dataset.delExpense;
    const removed = (appState.billing.otherExpenses || []).find((x) => x.id === id);
    appState.billing.otherExpenses = (appState.billing.otherExpenses || []).filter((x) => x.id !== id);
    persistNode("billing/otherExpenses", appState.billing.otherExpenses);
    if (removed) recordAuditEvent("Fees & Billing", removed.category, `Removed expense ${removed.description} (${formatPhp(removed.amount)})`);
    renderAll();
  }

  const delFbBillBtn = e.target.closest("[data-del-fb-bill]");
  if (delFbBillBtn) {
    const monthKey = delFbBillBtn.dataset.delFbBill;
    if (monthKey) deleteFirebaseBill(monthKey);
  }
});

document.getElementById("clientForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const idRaw = document.getElementById("clientIdInput").value.trim();
  const name = document.getElementById("clientNameInput").value.trim();
  if (!name) return;
  const id = idRaw || slugifyId(name);
  const existing = appState.clients[id];

  const routeFrom = (document.getElementById("clientRouteFromInput")?.value || "").trim();
  const routeTo = (document.getElementById("clientRouteToInput")?.value || "").trim();
  const ep = splitCorridorEndpoints(document.getElementById("clientCorridorInput")?.value, routeFrom, routeTo);

  const feeRaw = document.getElementById("clientFeeInput").value.trim();
  const monthlyFee = feeRaw === "" ? null : Number(feeRaw);
  const newStatus = document.getElementById("clientStatusInput").value;
  const wStart = document.getElementById("clientWorkStartInput")?.value || existing?.workStart || "05:00";
  const wEnd = document.getElementById("clientWorkEndInput")?.value || existing?.workEnd || "21:00";

  const updated = {
    id,
    name,
    routeFrom: ep.from,
    routeTo: ep.to,
    corridor: ep.combined,
    plan: document.getElementById("clientPlanInput").value.trim() || "Standard Fleet",
    status: newStatus,
    unitsContracted: Number(document.getElementById("clientUnitsInput").value || 0),
    monthlyFee,
    joinDate: document.getElementById("clientJoinDateInput").value || null,
    churnDate: newStatus === "inactive" ? (existing?.churnDate || new Date().toISOString().slice(0, 10)) : null,
    gpsIntervalSec: Number(document.getElementById("clientIntervalInput").value || 5),
    workStart: wStart,
    workEnd: wEnd,
    logoUrl: normalizeClientLogoUrl(existing && existing.logoUrl) || (id === "miracles-uv-express" ? "/home/assets/miracles-logo.webp" : null)
  };

  appState.clients[id] = updated;
  if (getEffectiveRole() === "accounting" && existing) {
    await persistNode(`clients/${id}/monthlyFee`, updated.monthlyFee);
    await persistNode(`clients/${id}/plan`, updated.plan);
    await persistNode(`clients/${id}/status`, updated.status);
  } else {
    await persistNode(`clients/${id}`, updated);
  }

  const perClientSched = {
    enabled: appState.rtdbMetrics.workingHours?.enabled !== false,
    start: wStart,
    end: wEnd,
    updatedAt: Date.now()
  };
  await persistNode(`trackingSchedule/byClient/${id}`, perClientSched);

  if (id === "miracles-uv-express" || Object.keys(appState.clients).length === 1) {
    appState.rtdbMetrics.workingHours = perClientSched;
    try {
      localStorage.setItem("bt_working_hours_schedule", JSON.stringify(perClientSched));
    } catch (err) {}
    await persistNode("rtdbMetrics/workingHours", perClientSched);
    await persistNode("trackingSchedule/enabled", perClientSched.enabled);
    await persistNode("trackingSchedule/start", perClientSched.start);
    await persistNode("trackingSchedule/end", perClientSched.end);
    await persistNode("trackingSchedule/updatedAt", perClientSched.updatedAt);
  }

  if (!existing) {
    dashSelectedClientId = id;
    dashSelectedQrBusId = resolveScopedBusId(id, "bus_01");
    dashQrInputsDirty = false;
    dashQrSyncedContextKey = "";
    saveDashQrContext(dashSelectedClientId, dashSelectedQrBusId);
    const statusEl = document.getElementById("dashQrAuthStatusText");
    if (statusEl) {
      statusEl.textContent = `Client '${name}' ready! Enter a 6+ char password below to provision ${deriveDefaultUsernameForClientBus(id, "bus_01")}.`;
    }
  }

  const changeDetail = existing
    ? `Route: ${ep.combined || "—"}, Hours: ${wStart}–${wEnd}, Fee: ${existing.monthlyFee ?? "unset"} -> ${monthlyFee ?? "unset"}, Status: ${existing.status} -> ${newStatus}`
    : `Added client (${updated.corridor}, ${wStart}–${wEnd}, ${updated.unitsContracted} units)`;
  await recordAuditEvent(existing && existing.monthlyFee !== monthlyFee ? "Fees & Billing" : "Clients", name, changeDetail);
  closeModalEl("clientModal");
  renderAll();
});

document.getElementById("btnOpenPlanModal")?.addEventListener("click", () => {
  const c = appState.rtdbMetrics;
  document.getElementById("cfgPlanSelect").value = c.plan || "spark";
  document.getElementById("cfgUsdPhpInput").value = c.usdPhp || 58;
  document.getElementById("cfgConnCapInput").value = c.connCap || 100;
  document.getElementById("cfgStoredCapGbInput").value = c.storedCapGb || 1;
  document.getElementById("cfgDownloadCapGbInput").value = c.downloadCapGb || 10;
  document.getElementById("cfgUploadCapGbInput").value = c.uploadCapGb || 5;
  document.getElementById("cfgConsoleDownloadMbInput").value = c.consoleDownloadMb ?? "";
  document.getElementById("cfgConsoleUploadMbInput").value = c.consoleUploadMb ?? "";
  document.getElementById("cfgConsoleConnInput").value = c.consolePeakConn ?? "";
  openModalEl("planModal");
});

document.getElementById("closePlanModal")?.addEventListener("click", () => closeModalEl("planModal"));

document.getElementById("cfgPlanSelect")?.addEventListener("change", (e) => {
  if (e.target.value === "spark") {
    document.getElementById("cfgConnCapInput").value = 100;
    document.getElementById("cfgStoredCapGbInput").value = 1;
    document.getElementById("cfgDownloadCapGbInput").value = 10;
  } else {
    document.getElementById("cfgConnCapInput").value = 200000;
    document.getElementById("cfgStoredCapGbInput").value = 5;
    document.getElementById("cfgDownloadCapGbInput").value = 25;
  }
});

async function quickSwitchRtdbTier(targetPlan) {
  const prevPlan = appState.rtdbMetrics.plan || "spark";
  if (prevPlan === targetPlan) return;
  appState.rtdbMetrics.plan = targetPlan;
  if (targetPlan === "spark") {
    appState.rtdbMetrics.connCap = 100;
    appState.rtdbMetrics.storedCapGb = 1;
    appState.rtdbMetrics.downloadCapGb = 10;
  } else {
    appState.rtdbMetrics.connCap = 200000;
    if (Number(appState.rtdbMetrics.storedCapGb || 1) <= 1) appState.rtdbMetrics.storedCapGb = 5;
    if (Number(appState.rtdbMetrics.downloadCapGb || 10) <= 10) appState.rtdbMetrics.downloadCapGb = 25;
  }
  await persistNode("rtdbMetrics", appState.rtdbMetrics);
  await recordAuditEvent("Firebase Limits", "RTDB Tier Switch", `Switched active tier: ${prevPlan} -> ${targetPlan} (${appState.rtdbMetrics.connCap} conn / ${appState.rtdbMetrics.storedCapGb} GB)`);
  renderAll();
}

document.getElementById("btnQuickTierSpark")?.addEventListener("click", () => quickSwitchRtdbTier("spark"));
document.getElementById("btnQuickTierBlaze")?.addEventListener("click", () => quickSwitchRtdbTier("blaze"));

document.getElementById("planConfigForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const prev = Object.assign({}, appState.rtdbMetrics);
  appState.rtdbMetrics.plan = document.getElementById("cfgPlanSelect").value;
  appState.rtdbMetrics.usdPhp = Number(document.getElementById("cfgUsdPhpInput").value || 58);
  appState.rtdbMetrics.connCap = Number(document.getElementById("cfgConnCapInput").value || 100);
  appState.rtdbMetrics.storedCapGb = Number(document.getElementById("cfgStoredCapGbInput").value || 1);
  appState.rtdbMetrics.downloadCapGb = Number(document.getElementById("cfgDownloadCapGbInput").value || 10);
  appState.rtdbMetrics.uploadCapGb = Number(document.getElementById("cfgUploadCapGbInput").value || 5);

  const dlRaw = document.getElementById("cfgConsoleDownloadMbInput").value.trim();
  const ulRaw = document.getElementById("cfgConsoleUploadMbInput").value.trim();
  const connRaw = document.getElementById("cfgConsoleConnInput").value.trim();
  appState.rtdbMetrics.consoleDownloadMb = dlRaw === "" ? null : Number(dlRaw);
  appState.rtdbMetrics.consoleUploadMb = ulRaw === "" ? null : Number(ulRaw);
  appState.rtdbMetrics.consolePeakConn = connRaw === "" ? null : Number(connRaw);

  await persistNode("rtdbMetrics", appState.rtdbMetrics);
  await recordAuditEvent("Firebase Limits", "RTDB Plan Config", `Plan: ${prev.plan} -> ${appState.rtdbMetrics.plan}, Caps: ${appState.rtdbMetrics.connCap} conn / ${appState.rtdbMetrics.storedCapGb} GB`);
  closeModalEl("planModal");
  renderAll();
});

const curMonth = getCurrentMonthKey();
["accountingMonthFilter", "fbBillMonth", "invMonthInput", "expMonthInput"].forEach((id) => {
  const el = document.getElementById(id);
  if (el && !el.value) el.value = curMonth;
});

function renderFirebaseBillControls(activeMonthKey) {
  const billsMap = (appState.billing && appState.billing.firebaseBills) || {};
  const entries = Object.entries(billsMap)
    .filter(([, obj]) => obj && obj.amount !== null && obj.amount !== "" && !Number.isNaN(Number(obj.amount)))
    .sort(([a], [b]) => b.localeCompare(a));

  const fbMonthEl = document.getElementById("fbBillMonth");
  const delFormBtn = document.getElementById("btnDeleteFbBill");
  const formMonth = (fbMonthEl && fbMonthEl.value) || activeMonthKey || getCurrentMonthKey();
  const hasSelectedManual = Boolean(
    billsMap[formMonth] &&
    billsMap[formMonth].amount !== null &&
    billsMap[formMonth].amount !== "" &&
    !Number.isNaN(Number(billsMap[formMonth].amount))
  );

  if (delFormBtn) {
    delFormBtn.hidden = !hasSelectedManual;
  }

  const wrapEl = document.getElementById("fbSavedBillsWrap");
  const listEl = document.getElementById("fbSavedBillsList");
  if (!wrapEl || !listEl) return;

  if (entries.length === 0) {
    wrapEl.hidden = true;
    setHtmlIfChanged(listEl, "");
    return;
  }

  wrapEl.hidden = false;
  const rowsHtml = entries.map(([mKey, obj]) => `
    <div class="saved-bill-row">
      <span class="saved-bill-meta">
        <span class="saved-bill-month">${escHtml(mKey)}</span>
        <strong class="saved-bill-amount">${formatPhp(Number(obj.amount))}</strong>
      </span>
      <button type="button" class="btn-mini btn-mini-danger" data-del-fb-bill="${escHtml(mKey)}">Delete</button>
    </div>
  `).join("");
  setHtmlIfChanged(listEl, rowsHtml);
}

async function deleteFirebaseBill(monthKey) {
  const key = String(monthKey || "").trim();
  if (!key) return;
  const existing = appState.billing && appState.billing.firebaseBills && appState.billing.firebaseBills[key];
  if (existing == null) return;

  const prevAmount = typeof existing === "object" ? Number(existing.amount || 0) : Number(existing || 0);
  delete appState.billing.firebaseBills[key];

  await persistNode(`billing/firebaseBills/${key}`, null);
  await recordAuditEvent("Fees & Billing", `Firebase Bill (${key})`, `Deleted manual bill (${formatPhp(prevAmount)}) -> Usage estimate`);

  const fbMonthEl = document.getElementById("fbBillMonth");
  const fbAmtEl = document.getElementById("fbBillAmount");
  if (fbMonthEl && fbMonthEl.value === key && fbAmtEl) {
    fbAmtEl.value = "";
  }

  const status = document.getElementById("fbBillFormStatus");
  if (status) status.textContent = `Deleted bill for ${key}. Reverted to usage estimate.`;
  renderAll();
}

document.getElementById("accountingMonthFilter")?.addEventListener("change", (e) => {
  const selectedMonth = e.target.value || curMonth;
  const fbMonthEl = document.getElementById("fbBillMonth");
  const fbAmtEl = document.getElementById("fbBillAmount");
  if (fbMonthEl) fbMonthEl.value = selectedMonth;
  if (fbAmtEl) {
    const saved = appState.billing.firebaseBills[selectedMonth];
    fbAmtEl.value = saved && saved.amount != null ? String(saved.amount) : "";
  }
  renderAll();
});

document.getElementById("fbBillMonth")?.addEventListener("change", (e) => {
  const selectedMonth = e.target.value || curMonth;
  const fbAmtEl = document.getElementById("fbBillAmount");
  if (fbAmtEl) {
    const saved = appState.billing.firebaseBills[selectedMonth];
    fbAmtEl.value = saved && saved.amount != null ? String(saved.amount) : "";
  }
  renderFirebaseBillControls(selectedMonth);
});

document.getElementById("btnDeleteFbBill")?.addEventListener("click", () => {
  const month = document.getElementById("fbBillMonth")?.value || document.getElementById("accountingMonthFilter")?.value || curMonth;
  deleteFirebaseBill(month);
});

document.getElementById("firebaseBillForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const month = document.getElementById("fbBillMonth").value || curMonth;
  const amount = Math.max(0, Number(document.getElementById("fbBillAmount").value || 0));
  const prev = appState.billing.firebaseBills[month]?.amount;

  appState.billing.firebaseBills[month] = {
    amount,
    updatedAt: Date.now(),
    updatedBy: (currentUser && currentUser.email) || "Operator"
  };

  await persistNode(`billing/firebaseBills/${month}`, appState.billing.firebaseBills[month]);
  await recordAuditEvent("Fees & Billing", `Firebase Bill (${month})`, `${prev != null ? formatPhp(prev) : "unset"} -> ${formatPhp(amount)}`);

  const status = document.getElementById("fbBillFormStatus");
  if (status) status.textContent = `Saved ${formatPhp(amount)} for ${month}.`;
  renderAll();
});

document.getElementById("btnToggleInvoiceForm")?.addEventListener("click", () => {
  const f = document.getElementById("invoiceCreateForm");
  if (f) f.hidden = !f.hidden;
});
document.getElementById("btnCancelInvoice")?.addEventListener("click", () => {
  document.getElementById("invoiceCreateForm").hidden = true;
});

document.getElementById("invoiceCreateForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const clientId = document.getElementById("invClientSelect").value;
  const client = appState.clients[clientId];
  const amount = Number(document.getElementById("invAmountInput").value || 0);
  const status = document.getElementById("invStatusSelect").value;
  const month = document.getElementById("invMonthInput").value || curMonth;
  const dueDate = document.getElementById("invDueInput").value || "";

  const inv = {
    id: `inv_${Date.now()}`,
    clientId,
    clientName: client ? client.name : clientId,
    month,
    amount,
    dueDate,
    status
  };

  appState.billing.invoices.unshift(inv);
  await persistNode("billing/invoices", appState.billing.invoices);
  await recordAuditEvent("Fees & Billing", inv.clientName, `Recorded ${status} invoice for ${month}: ${formatPhp(amount)}`);
  e.target.reset();
  document.getElementById("invMonthInput").value = curMonth;
  document.getElementById("invoiceCreateForm").hidden = true;
  renderAll();
});

document.getElementById("btnToggleExpenseForm")?.addEventListener("click", () => {
  const f = document.getElementById("expenseCreateForm");
  if (f) f.hidden = !f.hidden;
});
document.getElementById("btnCancelExpense")?.addEventListener("click", () => {
  document.getElementById("expenseCreateForm").hidden = true;
});

document.getElementById("expenseCreateForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const category = document.getElementById("expCategorySelect").value;
  const month = document.getElementById("expMonthInput").value || curMonth;
  const description = document.getElementById("expDescInput").value.trim();
  const amount = Number(document.getElementById("expAmountInput").value || 0);

  const exp = { id: `exp_${Date.now()}`, category, month, description, amount };
  appState.billing.otherExpenses.unshift(exp);
  await persistNode("billing/otherExpenses", appState.billing.otherExpenses);
  await recordAuditEvent("Fees & Billing", category, `Added ${month} expense (${description}): ${formatPhp(amount)}`);
  e.target.reset();
  document.getElementById("expMonthInput").value = curMonth;
  document.getElementById("expenseCreateForm").hidden = true;
  renderAll();
});

document.getElementById("btnExportCsv")?.addEventListener("click", () => {
  const activeMonth = document.getElementById("accountingMonthFilter")?.value || curMonth;
  const rtdbSummary = computeRtdbUsageAndLimits();
  const snap = computeAccountingMonth(activeMonth, rtdbSummary);
  const ytd = computeAccountingYtd(activeMonth.slice(0, 4), rtdbSummary);

  const lines = [
    ["BusTracker Financial Export", activeMonth],
    [],
    ["Summary Metric", "Amount (PHP)", "Notes"],
    ["Monthly Client Revenue", snap.revenue ?? "", snap.feesEntered ? "Sum of active clients" : "Not set"],
    ["Firebase Plan Bill", snap.firebaseBill, snap.hasManualBill ? "Manual invoice" : "Usage estimate"],
    ["Net Earnings (Month)", snap.netEarnings ?? "", "Client revenue - Firebase bill"],
    ["Other Expenses (Month)", snap.otherExpMonth, "Hosting / SIM / Map costs"],
    ["Net Earnings (YTD)", ytd.netYtd ?? "", activeMonth.slice(0, 4)],
    [],
    ["Client", "Plan", "Status", "Contracted Units", "Monthly Fee", "Join Date"],
    ...getClientsArray().map((c) => [c.name, c.plan, c.status, c.unitsContracted, c.monthlyFee ?? "", c.joinDate || ""]),
    [],
    ["Invoices", "Period", "Amount", "Due Date", "Status"],
    ...(appState.billing.invoices || []).map((i) => [i.clientName, i.month, i.amount, i.dueDate || "", i.status]),
    [],
    ["Other Expenses", "Month", "Category", "Description", "Amount"],
    ...(appState.billing.otherExpenses || []).map((x) => [x.id, x.month, x.category, x.description, x.amount])
  ];

  const csvContent = lines.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `bustracker-accounting-${activeMonth}.csv`;
  a.click();
});

document.getElementById("btnExportPdf")?.addEventListener("click", () => {
  window.print();
});

document.getElementById("silentThresholdInput")?.addEventListener("change", async (e) => {
  const prev = appState.rtdbMetrics.silentThresholdMin || 15;
  const next = Math.max(1, Number(e.target.value || 15));
  appState.rtdbMetrics.silentThresholdMin = next;
  await persistNode("rtdbMetrics/silentThresholdMin", next);
  await recordAuditEvent("GPS Intervals", "Silence Threshold", `${prev}m -> ${next}m`);
  renderAll();
});

document.addEventListener("change", async (e) => {
  const workStartEl = e.target.closest("[data-client-work-start]");
  const workEndEl = e.target.closest("[data-client-work-end]");
  if (workStartEl || workEndEl) {
    const cid = (workStartEl || workEndEl).getAttribute(workStartEl ? "data-client-work-start" : "data-client-work-end");
    const client = appState.clients[cid];
    if (!client) return;
    const prevHours = `${client.workStart || "05:00"}–${client.workEnd || "21:00"}`;
    if (workStartEl) client.workStart = workStartEl.value || "05:00";
    if (workEndEl) client.workEnd = workEndEl.value || "21:00";
    await persistNode(`clients/${cid}/workStart`, client.workStart);
    await persistNode(`clients/${cid}/workEnd`, client.workEnd);
    const sched = {
      enabled: appState.rtdbMetrics.workingHours?.enabled !== false,
      start: client.workStart,
      end: client.workEnd,
      updatedAt: Date.now()
    };
    if (!appState.trackingScheduleByClient) appState.trackingScheduleByClient = {};
    appState.trackingScheduleByClient[cid] = sched;
    await persistNode(`trackingSchedule/byClient/${cid}`, sched);

    if (cid === "miracles-uv-express" || Object.keys(appState.clients).length === 1) {
      appState.rtdbMetrics.workingHours = sched;
      try {
        localStorage.setItem("bt_working_hours_schedule", JSON.stringify(sched));
      } catch (err) {}
      await persistNode("rtdbMetrics/workingHours", sched);
      await persistNode("trackingSchedule/enabled", sched.enabled);
      await persistNode("trackingSchedule/start", sched.start);
      await persistNode("trackingSchedule/end", sched.end);
      await persistNode("trackingSchedule/updatedAt", sched.updatedAt);
    }
    await recordAuditEvent("GPS Intervals", client.name, `Working hours updated: ${prevHours} -> ${client.workStart}–${client.workEnd}`);
    renderAll();
    return;
  }

  const intSel = e.target.closest("[data-interval-client]");
  if (!intSel) return;
  const cid = intSel.dataset.intervalClient;
  const client = appState.clients[cid];
  if (!client) return;
  const oldSec = client.gpsIntervalSec || 5;
  const newSec = Number(intSel.value || 15);
  client.gpsIntervalSec = newSec;
  await persistNode(`clients/${cid}/gpsIntervalSec`, newSec);
  await recordAuditEvent("GPS Intervals", client.name, `GPS interval changed: ${oldSec}s -> ${newSec}s`);
  renderAll();
});

document.getElementById("btnRefreshSysTelemetry")?.addEventListener("click", () => pollBusesRestFallback());

document.getElementById("btnToggleAuditLog")?.addEventListener("click", () => {
  const body = document.getElementById("auditTrailBody");
  const btn = document.getElementById("btnToggleAuditLog");
  if (!body || !btn) return;
  const expanding = body.hidden;
  body.hidden = !expanding;
  btn.setAttribute("aria-expanded", expanding ? "true" : "false");
  btn.innerHTML = expanding ? "Minimize Log &#9652;" : "Expand Log &#9662;";
});

document.getElementById("auditCategoryFilter")?.addEventListener("change", () => renderAuditView());

document.getElementById("roleAssignForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (actualUserRole !== "owner") return;
  const email = document.getElementById("roleEmailInput").value.trim().toLowerCase();
  const role = sanitizeRole(document.getElementById("roleSelectInput").value);
  if (!email || !role) return;

  const key = encodeEmailKey(email);
  const prevRole = appState.roleInvites[key] || "unassigned";
  appState.roleInvites[key] = role;
  await persistNode(`roleInvites/${key}`, role);
  await recordAuditEvent("Roles", email, `Assigned RBAC role: ${prevRole} -> ${role}`);

  const st = document.getElementById("roleAssignStatus");
  if (st) st.textContent = `Role '${role}' assigned to ${email}.`;
  e.target.reset();
  renderAll();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  closeModalEl("clientModal");
  closeModalEl("planModal");
  closeModalEl("driverAccountsModal");
  setSidebarOpen(false);
});

const ANCHOR_CLIENT_ID = "miracles-uv-express";
const DASH_BUS_PLATES = {
  bus_01: "NBD-4821",
  bus_02: "NBC-9102",
  bus_03: "NAA-3310",
  bus_04: "NBZ-7714"
};
const DASH_DEFAULT_USERNAMES = {
  bus_01: "cardo",
  bus_02: "bus02",
  bus_03: "bus03",
  bus_04: "bus04"
};
const DASH_DRIVER_NAMES_KEY = "bt_driver_names_by_bus";
const _initialDashQrCtx = loadSavedDashQrContext();
let dashSelectedClientId = _initialDashQrCtx.clientId || ANCHOR_CLIENT_ID;
let dashSelectedQrBusId = _initialDashQrCtx.busId || "bus_01";
let dashQrSyncedContextKey = "";
let dashQrInputsDirty = false;
let hasSyncedClientsFromRtdb = false;
let lastDriverQrStatusMode = "";

function setPinVisibility(inputId, show) {
  const input = document.getElementById(inputId);
  const btn = document.querySelector(`[data-toggle-pin="${inputId}"]`);
  if (!input) return;
  const visible = Boolean(show);
  input.type = visible ? "text" : "password";
  if (btn) {
    btn.classList.toggle("is-visible", visible);
    btn.setAttribute("aria-pressed", visible ? "true" : "false");
    btn.setAttribute("aria-label", visible ? "Hide PIN" : "Show PIN");
  }
}

function extractBusSlotId(busOrSlotId) {
  const raw = String(busOrSlotId || "bus_01").replace(/^.*__/, "").trim();
  return /^bus_\d{2,}$/.test(raw) ? raw : "bus_01";
}

function resolveScopedBusId(clientId, slotOrBusId) {
  const cid = String(clientId || ANCHOR_CLIENT_ID).trim() || ANCHOR_CLIENT_ID;
  const slotId = extractBusSlotId(slotOrBusId);
  const slotNum = parseInt(slotId.replace("bus_", ""), 10) || 1;
  if (cid === ANCHOR_CLIENT_ID && slotNum <= 4) {
    return slotId;
  }
  const safePrefix = cid.slice(0, 64);
  return `${safePrefix}__${slotId}`;
}

function deriveClientCode(clientId) {
  const parts = String(clientId || "BUS")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "BUS";
  if (parts[0].length >= 3) return parts[0].slice(0, 3);
  return parts.join("").slice(0, 3).padEnd(3, "X");
}

function getPlateForClientBus(clientId, slotOrBusId) {
  const cid = String(clientId || ANCHOR_CLIENT_ID).trim() || ANCHOR_CLIENT_ID;
  const slotId = extractBusSlotId(slotOrBusId);
  if (cid === ANCHOR_CLIENT_ID && DASH_BUS_PLATES[slotId]) {
    return DASH_BUS_PLATES[slotId];
  }
  const slotNum = parseInt(slotId.replace("bus_", ""), 10) || 1;
  const clientHash = Array.from(cid).reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const tailNum = String(((clientHash + slotNum * 13) % 90) + 10);
  return `${deriveClientCode(cid)}-${String(slotNum).padStart(2, "0")}${tailNum}`;
}

function deriveDefaultUsernameForClientBus(clientId, slotOrBusId) {
  const cid = String(clientId || ANCHOR_CLIENT_ID).trim() || ANCHOR_CLIENT_ID;
  const slotId = extractBusSlotId(slotOrBusId);
  const slotNum = parseInt(slotId.replace("bus_", ""), 10) || 1;
  if (cid === ANCHOR_CLIENT_ID && DASH_DEFAULT_USERNAMES[slotId]) {
    return DASH_DEFAULT_USERNAMES[slotId];
  }
  return `${deriveClientCode(cid).toLowerCase()}-bus${String(slotNum).padStart(2, "0")}`;
}

function formatBusLabel(busId) {
  const slotId = extractBusSlotId(busId);
  return slotId
    .replace(/^bus_0(?=\d$)/, "Bus 0")
    .replace(/^bus_/, "Bus ");
}

function getClientBusSlots(clientId) {
  const cid = String(clientId || ANCHOR_CLIENT_ID).trim() || ANCHOR_CLIENT_ID;
  const clientObj = (appState.clients && appState.clients[cid]) || {};
  let count = Math.max(1, Math.min(20, Number(clientObj.unitsContracted || 4) || 4));

  const clientDrivers = (appState.driverAccounts && appState.driverAccounts[cid]) || {};
  Object.values(clientDrivers).forEach((acc) => {
    if (!acc || !acc.busId) return;
    const slotNum = parseInt(extractBusSlotId(acc.busId).replace("bus_", ""), 10) || 0;
    if (slotNum > count && slotNum <= 20) count = slotNum;
  });

  const slots = [];
  for (let i = 1; i <= count; i++) {
    const slotId = `bus_${String(i).padStart(2, "0")}`;
    const busId = resolveScopedBusId(cid, slotId);
    slots.push({
      slotId,
      busId,
      label: formatBusLabel(slotId),
      plate: getPlateForClientBus(cid, slotId)
    });
  }
  return slots;
}

function populateBusDropdownForClient(selectEl, clientId, preferredBusId, countLabelEl) {
  const slots = getClientBusSlots(clientId);
  if (countLabelEl) {
    countLabelEl.textContent = `${slots.length} ${slots.length === 1 ? "unit" : "units"}`;
  }
  if (!selectEl) return slots[0]?.busId || resolveScopedBusId(clientId, "bus_01");

  const optsHtml = slots
    .map((s) => `<option value="${escHtml(s.busId)}">${escHtml(s.label)} (${escHtml(s.plate)})</option>`)
    .join("");
  setHtmlIfChanged(selectEl, optsHtml);

  const preferredSlot = extractBusSlotId(preferredBusId);
  const exactMatch = slots.find((s) => s.busId === preferredBusId);
  const slotMatch = slots.find((s) => s.slotId === preferredSlot);
  const targetVal = (exactMatch && exactMatch.busId) || (slotMatch && slotMatch.busId) || (slots[0] && slots[0].busId) || "";
  if (targetVal) selectEl.value = targetVal;
  return selectEl.value || targetVal;
}

function getDashSavedDriverNamesMap() {
  const map = { bus_01: "Mang Cardo" };
  try {
    const raw = localStorage.getItem(DASH_DRIVER_NAMES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        Object.assign(map, parsed);
      }
    }
  } catch (e) {}
  Object.entries(liveBuses || {}).forEach(([bId, bus]) => {
    if (!map[bId] && bus && bus.driverName) {
      map[bId] = bus.driverName;
    }
  });
  return map;
}

function getDashDriverAccountForBus(clientId, busId) {
  const cid = String(clientId || dashSelectedClientId || ANCHOR_CLIENT_ID).trim() || ANCHOR_CLIENT_ID;
  const slotId = extractBusSlotId(busId);
  const bId = resolveScopedBusId(cid, slotId);
  const plate = getPlateForClientBus(cid, slotId);
  const clientObj = (appState.clients && appState.clients[cid]) || {
    id: cid,
    name: cid === ANCHOR_CLIENT_ID ? "Miracles UV Express" : cid,
    corridor: cid === ANCHOR_CLIENT_ID ? "Calaca \u21C4 Lipa City" : ""
  };
  const clientDrivers = (appState.driverAccounts && appState.driverAccounts[cid]) || {};

  const matched = Object.values(clientDrivers).find((acc) => acc && (acc.busId === bId || (acc.slotId || extractBusSlotId(acc.busId)) === slotId));
  const savedNames = getDashSavedDriverNamesMap();
  const fallbackDriverName =
    savedNames[bId] ||
    (cid === ANCHOR_CLIENT_ID && savedNames[slotId]) ||
    (cid === ANCHOR_CLIENT_ID && slotId === "bus_01" ? "Mang Cardo" : `${formatBusLabel(slotId)} Driver`);
  const fallbackUsername = deriveDefaultUsernameForClientBus(cid, slotId);
  const expectedUser = (matched && matched.username) || "";
  const vaultEntry = getSavedDriverVaultEntry(cid, bId, expectedUser);
  const sessionPin = (vaultEntry && vaultEntry.pin) || "";

  if (matched) {
    return {
      clientId: cid,
      clientName: matched.clientName || clientObj.name || "Assigned Fleet",
      routeId: matched.routeId || cid,
      routeName: matched.routeName || clientObj.corridor || clientObj.name || "Assigned Route",
      busId: bId,
      slotId,
      plate: matched.plateNumber || plate,
      driverName: matched.driverName || fallbackDriverName,
      username: matched.username || fallbackUsername,
      uid: matched.uid || "",
      authEmail: matched.authEmail || (vaultEntry && vaultEntry.authEmail) || "",
      authProvisioned: Boolean(matched.authProvisioned && matched.uid),
      password: sessionPin,
      savedQrPayload: (vaultEntry && vaultEntry.qrPayload) || ""
    };
  }

  const vaultUsername = (vaultEntry && vaultEntry.username) || "";
  const vaultDriver = (vaultEntry && vaultEntry.driverName) || "";
  return {
    clientId: cid,
    clientName: clientObj.name || "Assigned Fleet",
    routeId: cid,
    routeName: clientObj.corridor || clientObj.name || "Assigned Route",
    busId: bId,
    slotId,
    plate,
    driverName: vaultDriver || fallbackDriverName,
    username: vaultUsername || fallbackUsername,
    uid: (vaultEntry && vaultEntry.uid) || "",
    authEmail: (vaultEntry && vaultEntry.authEmail) || "",
    authProvisioned: Boolean(vaultEntry && vaultEntry.uid && sessionPin),
    password: sessionPin,
    savedQrPayload: (vaultEntry && vaultEntry.qrPayload) || ""
  };
}

function normalizeDriverUsernameKey(username, fallbackId) {
  const cleaned = String(username || fallbackId || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "")
    .replace(/^[._-]+|[._-]+$/g, "");
  return cleaned;
}

function deriveDriverAuthEmail(usernameKey) {
  return `${usernameKey}@drivers.bustracker.app`;
}

function getDriverProvisionerAuth() {
  if (typeof firebase === "undefined") {
    throw new Error("Firebase SDK not loaded.");
  }
  let provApp = firebase.apps.find((a) => a.name === "driverProvisioner");
  if (!provApp) {
    provApp = firebase.initializeApp(firebaseConfig, "driverProvisioner");
  }
  return provApp.auth();
}

function findCrossClientUsernameOwner(usernameKey, excludeClientId) {
  for (const [cid, drivers] of Object.entries(appState.driverAccounts || {})) {
    if (cid === excludeClientId || !drivers || typeof drivers !== "object") continue;
    const hit = drivers[usernameKey];
    if (hit) {
      const clientName = (appState.clients && appState.clients[cid] && appState.clients[cid].name) || hit.clientName || cid;
      return { clientId: cid, clientName };
    }
  }
  return null;
}

async function deleteOldDriverAuthUserIfPossible(provAuth, oldEmail, candidatePasswords) {
  if (!provAuth || !oldEmail) return;
  const candidates = Array.from(new Set((candidatePasswords || []).map((p) => String(p || "").trim()).filter((p) => p.length >= 6)));
  if (candidates.length === 0) return;

  try {
    if (firebase.auth && firebase.auth.Auth && firebase.auth.Auth.Persistence) {
      await provAuth.setPersistence(firebase.auth.Auth.Persistence.NONE).catch(() => {});
    }
    for (const oldPass of candidates) {
      try {
        const cred = await provAuth.signInWithEmailAndPassword(oldEmail, oldPass);
        if (cred && cred.user) {
          await cred.user.delete();
        }
        return;
      } catch (err) {
        if (err && err.code === "auth/user-not-found") return;
      }
    }
  } catch (e) {
  } finally {
    await provAuth.signOut().catch(() => {});
  }
}

function formatBusQrUriString(fields) {
  const params = new URLSearchParams();
  params.set("client", fields.clientId);
  params.set("clientName", fields.clientName);
  params.set("bus", fields.busId);
  params.set("plate", fields.plate);
  params.set("user", fields.username);
  params.set("pin", fields.pin);
  params.set("driver", fields.driverName);
  return `bustracker://driver?${params.toString()}`;
}

async function saveDashDriverAccountAndSync(clientId, busId, driverName, username, password) {
  const cid = String(clientId || ANCHOR_CLIENT_ID).trim() || ANCHOR_CLIENT_ID;
  const slotId = extractBusSlotId(busId);
  const bId = resolveScopedBusId(cid, slotId);
  const plateNumber = getPlateForClientBus(cid, slotId);
  const clientObj = (appState.clients && appState.clients[cid]) || {
    id: cid,
    name: cid === ANCHOR_CLIENT_ID ? "Miracles UV Express" : cid,
    corridor: cid === ANCHOR_CLIENT_ID ? "Calaca \u21C4 Lipa City" : ""
  };
  const routeName = clientObj.corridor || clientObj.name || "Assigned Route";
  const cleanDriver = String(driverName || "").trim() || `${formatBusLabel(slotId)} Driver`;
  const cleanUserKey = normalizeDriverUsernameKey(username, deriveDefaultUsernameForClientBus(cid, slotId));
  if (!cleanUserKey || cleanUserKey.length < 2) {
    throw new Error("Driver username must be at least 2 characters (letters, numbers, '.', '_' or '-').");
  }

  const collision = findCrossClientUsernameOwner(cleanUserKey, cid);
  if (collision) {
    throw new Error(`Username '${cleanUserKey}' is already assigned to ${collision.clientName}. Use a unique username (e.g. ${cleanUserKey}-${deriveClientCode(cid).toLowerCase()}).`);
  }

  const slotRecords = Object.entries((appState.driverAccounts && appState.driverAccounts[cid]) || {}).filter(([, oldAcc]) =>
    oldAcc && (oldAcc.busId === bId || (oldAcc.slotId || extractBusSlotId(oldAcc.busId)) === slotId)
  );
  const priorPinsByEmail = new Map();
  slotRecords.forEach(([oldUser, oldAcc]) => {
    const oldPin = getSavedDriverPin(cid, bId, oldUser);
    const oldEmail = (oldAcc && oldAcc.authEmail) || deriveDriverAuthEmail(oldUser);
    if (oldPin && oldEmail) priorPinsByEmail.set(oldEmail, oldPin);
  });
  const anyVaultEntry = getSavedDriverVaultEntry(cid, bId, "");
  const slotGenericPin = (anyVaultEntry && anyVaultEntry.pin) || "";

  const cleanPass = String(password || "").trim();
  const existingUserAcc = appState.driverAccounts && appState.driverAccounts[cid] && appState.driverAccounts[cid][cleanUserKey];
  const savedSameUserPin = getSavedDriverPin(cid, bId, cleanUserKey);
  const activePin = cleanPass.length > 0 ? cleanPass : savedSameUserPin;
  if (activePin.length < 6) {
    if (cleanPass.length > 0) {
      throw new Error("Driver access password / PIN must be at least 6 characters.");
    }
    throw new Error("Enter a PIN / password (minimum 6 characters) to save this driver login & QR.");
  }

  let actualAuthEmail =
    (existingUserAcc && existingUserAcc.authEmail) ||
    (anyVaultEntry && anyVaultEntry.username === cleanUserKey && anyVaultEntry.authEmail) ||
    deriveDriverAuthEmail(cleanUserKey);
  const previousSameUserUid = (existingUserAcc && existingUserAcc.uid) || "";
  const previousSameUserEmail = actualAuthEmail;
  let driverUid = previousSameUserUid;
  let pinChanged = Boolean(savedSameUserPin && savedSameUserPin !== activePin);
  const provAuth = getDriverProvisionerAuth();

  try {
    if (firebase.auth && firebase.auth.Auth && firebase.auth.Auth.Persistence) {
      await provAuth.setPersistence(firebase.auth.Auth.Persistence.NONE).catch(() => {});
    }
    try {
      const cred = await provAuth.createUserWithEmailAndPassword(actualAuthEmail, activePin);
      driverUid = cred.user.uid;
      if (existingUserAcc || (anyVaultEntry && anyVaultEntry.pin)) {
        pinChanged = true;
      }
    } catch (createErr) {
      if (createErr && createErr.code === "auth/email-already-in-use") {
        try {
          const signInCred = await provAuth.signInWithEmailAndPassword(actualAuthEmail, activePin);
          driverUid = signInCred.user.uid;
        } catch (signInErr) {
          const prevCandidates = Array.from(new Set([
            priorPinsByEmail.get(actualAuthEmail),
            savedSameUserPin,
            slotGenericPin
          ].map((p) => String(p || "").trim()).filter((p) => p.length >= 6 && p !== activePin)));

          let passwordUpdated = false;
          for (const prevPass of prevCandidates) {
            try {
              const prevCred = await provAuth.signInWithEmailAndPassword(actualAuthEmail, prevPass);
              await prevCred.user.updatePassword(activePin);
              driverUid = prevCred.user.uid;
              passwordUpdated = true;
              pinChanged = true;
              break;
            } catch (updErr) {}
          }

          if (!passwordUpdated) {
            const rotSuffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
            actualAuthEmail = `${cleanUserKey}.r${rotSuffix}@drivers.bustracker.app`;
            const rotCred = await provAuth.createUserWithEmailAndPassword(actualAuthEmail, activePin);
            driverUid = rotCred.user.uid;
            pinChanged = true;
          }
        }
      } else {
        throw createErr;
      }
    }
  } finally {
    await provAuth.signOut().catch(() => {});
  }

  const map = getDashSavedDriverNamesMap();
  map[bId] = cleanDriver;
  try {
    localStorage.setItem(DASH_DRIVER_NAMES_KEY, JSON.stringify(map));
  } catch (e) {}
  if (liveBuses && liveBuses[bId]) {
    liveBuses[bId].driverName = cleanDriver;
    await persistNode(`buses/${bId}/driverName`, cleanDriver);
  }

  if (!appState.driverAccounts) appState.driverAccounts = {};
  if (!appState.driverAccounts[cid]) appState.driverAccounts[cid] = {};

  const removedOldRecords = [];
  for (const [oldUser, oldAcc] of Object.entries(appState.driverAccounts[cid])) {
    if (oldAcc && (oldAcc.busId === bId || (oldAcc.slotId || extractBusSlotId(oldAcc.busId)) === slotId) && oldUser !== cleanUserKey) {
      removedOldRecords.push([oldUser, oldAcc]);
      delete appState.driverAccounts[cid][oldUser];
      await persistNodeStrict(`driverAccounts/${cid}/${oldUser}`, null);
      await persistNodeStrict(`driverAuthRoutes/${oldUser}`, null);
      if (oldAcc.uid && oldAcc.uid !== driverUid) {
        await persistNodeStrict(`driverDirectory/${oldAcc.uid}`, null);
      }
      removeDriverPinFromVault(cid, bId, oldUser);
    }
  }

  if (previousSameUserUid && previousSameUserUid !== driverUid) {
    await persistNodeStrict(`driverDirectory/${previousSameUserUid}`, null);
    await deleteOldDriverAuthUserIfPossible(provAuth, previousSameUserEmail, [
      priorPinsByEmail.get(previousSameUserEmail),
      savedSameUserPin,
      slotGenericPin
    ]);
  }

  const nowTs = Date.now();
  const prevRevision = Number(existingUserAcc && existingUserAcc.pinRevision) || Number(existingUserAcc && existingUserAcc.updatedAt) || 0;
  const nextPinRevision = (!existingUserAcc || pinChanged || (previousSameUserUid && previousSameUserUid !== driverUid))
    ? Math.max(nowTs, prevRevision + 1)
    : prevRevision || nowTs;

  const newAccount = {
    uid: driverUid,
    authEmail: actualAuthEmail,
    username: cleanUserKey,
    driverName: cleanDriver,
    busId: bId,
    slotId,
    plateNumber,
    clientId: cid,
    clientName: clientObj.name || "Assigned Fleet",
    routeId: cid,
    routeName,
    authProvisioned: true,
    pinRevision: nextPinRevision,
    updatedAt: nowTs
  };

  appState.driverAccounts[cid][cleanUserKey] = newAccount;
  await persistNodeStrict(`driverAuthRoutes/${cleanUserKey}`, {
    authEmail: actualAuthEmail,
    uid: driverUid,
    updatedAt: nowTs
  });
  await persistNodeStrict(`driverAccounts/${cid}/${cleanUserKey}`, newAccount);
  await persistNodeStrict(`driverDirectory/${driverUid}`, {
    uid: driverUid,
    authEmail: actualAuthEmail,
    username: cleanUserKey,
    driverName: cleanDriver,
    busId: bId,
    slotId,
    busNumber: formatBusLabel(slotId),
    plateNumber,
    clientId: cid,
    clientName: clientObj.name || "Assigned Fleet",
    routeId: cid,
    routeName,
    active: true,
    pinRevision: nextPinRevision,
    updatedAt: nowTs
  });

  const qrPayload = formatBusQrUriString({
    clientId: cid,
    clientName: newAccount.clientName,
    busId: bId,
    plate: plateNumber,
    username: cleanUserKey,
    pin: activePin,
    driverName: cleanDriver
  });
  saveDriverPinToVault(cid, bId, activePin, cleanUserKey, driverUid, actualAuthEmail, cleanDriver, qrPayload);
  saveDashQrContext(cid, bId);

  for (const [oldUser, oldAcc] of removedOldRecords) {
    const oldEmail = (oldAcc && oldAcc.authEmail) || deriveDriverAuthEmail(oldUser);
    await deleteOldDriverAuthUserIfPossible(provAuth, oldEmail, [
      priorPinsByEmail.get(oldEmail),
      slotGenericPin,
      activePin
    ]);
  }

  return newAccount;
}

function getEffectiveSessionPinForQr(cid, bId, acc) {
  if (cid === dashSelectedClientId && bId === dashSelectedQrBusId) {
    const typed = String(document.getElementById("dashQrPassword")?.value || "").trim();
    if (typed.length >= 6) return typed;
  }
  const cached = getSavedDriverPin(cid, bId, acc && acc.username) || (acc && acc.password) || "";
  return cached.length >= 6 ? cached : "";
}

function buildDashBusQrPayload(busId, clientIdOverride) {
  const cid = clientIdOverride || dashSelectedClientId || ANCHOR_CLIENT_ID;
  const acc = getDashDriverAccountForBus(cid, busId);
  const pin = getEffectiveSessionPinForQr(cid, busId, acc);
  if (!pin) return acc.savedQrPayload || "";
  return formatBusQrUriString({
    clientId: acc.clientId,
    clientName: acc.clientName,
    busId: acc.busId,
    plate: acc.plate,
    username: acc.username,
    pin,
    driverName: acc.driverName
  });
}

function buildDashBusQrPlaceholderSvgDataUrl(busLabel, message) {
  const safeBus = String(busLabel || "Bus").replace(/[<>&"]/g, "");
  const safeMsg = String(message || "Enter password to generate QR").replace(/[<>&"]/g, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220" viewBox="0 0 220 220"><rect width="220" height="220" fill="#f8fafc" stroke="#cbd5e1" stroke-width="2" rx="12"/><text x="110" y="92" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="700" fill="#0f172a">${safeBus}</text><text x="110" y="116" text-anchor="middle" font-family="sans-serif" font-size="10.5" fill="#475569">${safeMsg}</text><text x="110" y="136" text-anchor="middle" font-family="sans-serif" font-size="9.5" fill="#64748b">(Zero-leak local QR generator)</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function buildDashBusQrImageUrl(busId, clientIdOverride) {
  const payload = buildDashBusQrPayload(busId, clientIdOverride);
  if (!payload) {
    return buildDashBusQrPlaceholderSvgDataUrl(formatBusLabel(busId), "Enter 6+ char password to generate QR");
  }
  if (typeof window !== "undefined" && window.BusTrackerLocalQr && typeof window.BusTrackerLocalQr.toDataUrl === "function") {
    try {
      return window.BusTrackerLocalQr.toDataUrl(payload, 220);
    } catch (e) {}
  }
  return buildDashBusQrPlaceholderSvgDataUrl(formatBusLabel(busId), "QR Generator Unavailable");
}

function populateClientDropdownIfChanged(selectEl, selectedVal) {
  if (!selectEl) return;
  const clients = getClientsArray();
  const optsHtml = clients.map((c) => `<option value="${escHtml(c.id)}">${escHtml(c.name)}</option>`).join("");
  setHtmlIfChanged(selectEl, optsHtml);
  if ([...selectEl.options].some((o) => o.value === selectedVal)) {
    selectEl.value = selectedVal;
  } else if (selectEl.options.length > 0) {
    selectEl.value = selectEl.options[0].value;
  }
}

function renderDashboardDriverQrSection() {
  const clientSelect = document.getElementById("dashQrClientSelect");
  const busSelect = document.getElementById("dashQrBusSelect");
  const countLabel = document.getElementById("dashQrBusCountLabel");
  const driverInput = document.getElementById("dashQrDriverName");
  const userInput = document.getElementById("dashQrUsername");
  const passInput = document.getElementById("dashQrPassword");
  const savedBadge = document.getElementById("dashQrSavedBadge");
  const hoursChip = document.getElementById("dashQrWorkHoursChip");
  const windowPill = document.getElementById("dashQrShiftWindowPill");

  const previewBusTitle = document.getElementById("dashQrPreviewBusTitle");
  const previewPlateMeta = document.getElementById("dashQrPreviewPlateMeta");
  const previewImg = document.getElementById("dashQrPreviewImg");
  const previewDriver = document.getElementById("dashQrPreviewDriverName");
  const authStatusEl = document.getElementById("dashQrAuthStatusText");

  if (!busSelect) return;

  populateClientDropdownIfChanged(clientSelect, dashSelectedClientId);
  const effectiveClientId = (clientSelect && clientSelect.value) || dashSelectedClientId || ANCHOR_CLIENT_ID;
  if (hasSyncedClientsFromRtdb && clientSelect && clientSelect.value) {
    dashSelectedClientId = clientSelect.value;
  }

  dashSelectedQrBusId = populateBusDropdownForClient(busSelect, effectiveClientId, dashSelectedQrBusId, countLabel);

  const acc = getDashDriverAccountForBus(effectiveClientId, dashSelectedQrBusId);
  const label = formatBusLabel(acc.busId);
  const contextKey = `${effectiveClientId}::${acc.busId}`;
  const isEditingAnyQrField =
    document.activeElement === driverInput ||
    document.activeElement === userInput ||
    document.activeElement === passInput;

  const contextChanged = dashQrSyncedContextKey !== contextKey;
  if (contextChanged || (!dashQrInputsDirty && !isEditingAnyQrField)) {
    if (driverInput) driverInput.value = acc.driverName;
    if (userInput) userInput.value = acc.username;
    if (passInput) passInput.value = acc.password;
    dashQrSyncedContextKey = contextKey;
  }

  if (savedBadge) {
    savedBadge.textContent = dashQrInputsDirty
      ? "Unsaved changes"
      : (acc.authProvisioned ? `Saved for ${label}` : `Not saved yet`);
  }

  if (authStatusEl && !dashQrInputsDirty && lastDriverQrStatusMode !== "manual") {
    if (acc.authProvisioned && acc.password) {
      authStatusEl.textContent = `Saved '${acc.username}' for ${label} · Firebase Auth & QR ready`;
    } else if (acc.authProvisioned) {
      authStatusEl.textContent = `Login '${acc.username}' active in Firebase Auth · Re-enter PIN on this browser to view QR`;
    } else {
      authStatusEl.textContent = `Setup needed for ${label} · Enter username & 6+ char PIN and click Save`;
    }
  }

  const sched = getWorkingHoursScheduleForClient(effectiveClientId);
  const within = isWithinWorkingHours(sched);
  if (hoursChip) {
    hoursChip.textContent = sched.enabled ? `${sched.start} \u2013 ${sched.end}` : "24/7 Tracking";
  }
  if (windowPill) {
    windowPill.textContent = !sched.enabled
      ? "Shift Open \u00B7 24/7"
      : (within ? "Shift Open" : "After Hours (Closed)");
    windowPill.style.color = within ? "var(--route-green)" : "var(--route-red)";
  }

  if (previewBusTitle) previewBusTitle.textContent = label;
  if (previewPlateMeta) previewPlateMeta.textContent = `${acc.plate} \u00B7 ${acc.clientName}`;
  if (previewDriver) previewDriver.textContent = `${acc.driverName} (${acc.username})`;
  if (previewImg) {
    const nextSrc = buildDashBusQrImageUrl(acc.busId, acc.clientId);
    if (previewImg.getAttribute("src") !== nextSrc) {
      previewImg.setAttribute("src", nextSrc);
    }
  }
}

function renderDashQrStickersGrid() {
  const grid = document.getElementById("dashQrStickersGrid");
  if (!grid) return;
  const modalClientSel = document.getElementById("driverClientSelect");
  const cid = (modalClientSel && modalClientSel.value) || dashSelectedClientId || ANCHOR_CLIENT_ID;
  const slots = getClientBusSlots(cid);
  const html = slots.map((slot) => {
    const acc = getDashDriverAccountForBus(cid, slot.busId);
    const label = slot.label;
    const qrImgSrc = buildDashBusQrImageUrl(slot.busId, cid);
    return `
      <div class="dash-qr-sticker-item">
        <div class="dash-qr-sticker-bus">${escHtml(label)}</div>
        <div class="dash-qr-sticker-meta">${escHtml(acc.plate)} &middot; ${escHtml(acc.clientName)}</div>
        <img class="dash-qr-sticker-img" src="${escHtml(qrImgSrc)}" alt="QR Code for ${escHtml(label)}" loading="lazy">
        <div class="dash-qr-sticker-driver">${escHtml(acc.driverName)} &middot; <code>${escHtml(acc.username)}</code></div>
        <button type="button" class="btn-hairline" data-copy-bus-qr="${escHtml(slot.busId)}" data-copy-client="${escHtml(cid)}">Copy ${escHtml(label)} QR</button>
      </div>
    `;
  }).join("");
  setHtmlIfChanged(grid, html);
}

function renderDriverAccountsTable() {
  const tbody = document.getElementById("driverAccountsTableBody");
  if (!tbody) return;

  const accounts = [];
  Object.entries(appState.driverAccounts || {}).forEach(([clientId, clientDrivers]) => {
    if (clientDrivers && typeof clientDrivers === "object") {
      Object.entries(clientDrivers).forEach(([uname, acc]) => {
        if (acc && typeof acc === "object") {
          accounts.push(Object.assign({ clientId, username: uname }, acc));
        }
      });
    }
  });

  if (accounts.length === 0) {
    getClientBusSlots(dashSelectedClientId).forEach((slot) => {
      accounts.push(getDashDriverAccountForBus(dashSelectedClientId, slot.busId));
    });
  }

  const rowsHtml = accounts.map((acc) => {
    const client = (appState.clients && appState.clients[acc.clientId]) || { name: acc.clientName || acc.clientId };
    const bId = acc.busId || resolveScopedBusId(acc.clientId, "bus_01");
    const plate = acc.plateNumber || acc.plate || getPlateForClientBus(acc.clientId, bId);
    return `
      <tr>
        <td><strong>${escHtml(client.name)}</strong></td>
        <td><strong>${escHtml(formatBusLabel(bId))}</strong><span class="cell-sub">${escHtml(plate)}</span></td>
        <td>${escHtml(acc.driverName || "Driver")}</td>
        <td><code>${escHtml(acc.username)}</code></td>
        <td><span class="badge-chip">${acc.authProvisioned ? "Firebase Auth" : "Setup Needed"}</span></td>
        <td class="act-col">
          <button class="btn-mini" type="button" data-copy-bus-qr="${escHtml(bId)}" data-copy-client="${escHtml(acc.clientId)}">Copy QR</button>
        </td>
      </tr>
    `;
  }).join("");
  setHtmlIfChanged(tbody, rowsHtml);
}

function syncModalInputsFromSelectedBus() {
  const clientSel = document.getElementById("driverClientSelect");
  const busSel = document.getElementById("driverBusSelect");
  const nameIn = document.getElementById("driverFullNameInput");
  const userIn = document.getElementById("driverUsernameInput");
  const passIn = document.getElementById("driverPasswordInput");
  if (!busSel) return;
  const cid = (clientSel && clientSel.value) || dashSelectedClientId;
  const bId = busSel.value || resolveScopedBusId(cid, "bus_01");
  const acc = getDashDriverAccountForBus(cid, bId);
  if (nameIn) nameIn.value = acc.driverName;
  if (userIn) userIn.value = acc.username;
  if (passIn) passIn.value = acc.password || "";
  setPinVisibility("driverPasswordInput", false);
}

function renderDriverAccountsModal() {
  const clientSel = document.getElementById("driverClientSelect");
  populateClientDropdownIfChanged(clientSel, dashSelectedClientId);
  const activeCid = (clientSel && clientSel.value) || dashSelectedClientId;
  const busSel = document.getElementById("driverBusSelect");
  populateBusDropdownForClient(busSel, activeCid, dashSelectedQrBusId, document.getElementById("driverBusCountLabel"));
  syncModalInputsFromSelectedBus();
  renderDashQrStickersGrid();
  renderDriverAccountsTable();
  openModalEl("driverAccountsModal");
}

async function copyDashBusQrByBusId(busId, triggerBtn, clientIdOverride) {
  const cid = clientIdOverride || dashSelectedClientId || "miracles-uv-express";
  const statusEl = document.getElementById("dashQrAuthStatusText");
  const modalStatusEl = document.getElementById("driverAccountFormStatus");
  const acc = getDashDriverAccountForBus(cid, busId);
  const pin = getEffectiveSessionPinForQr(cid, busId, acc);

  try {
    if (busId === dashSelectedQrBusId && cid === dashSelectedClientId && dashQrInputsDirty) {
      const driverName = document.getElementById("dashQrDriverName")?.value || acc.driverName;
      const username = document.getElementById("dashQrUsername")?.value || acc.username;
      const password = document.getElementById("dashQrPassword")?.value || pin;
      await saveDashDriverAccountAndSync(cid, busId, driverName, username, password);
      dashQrInputsDirty = false;
      dashQrSyncedContextKey = "";
      renderDashboardDriverQrSection();
      renderDashQrStickersGrid();
      renderDriverAccountsTable();
    } else if (!acc.authProvisioned) {
      if (!pin) {
        throw new Error(`Enter a password (min 6 chars) and click Save Driver Login first before copying ${formatBusLabel(busId)} QR.`);
      }
      await saveDashDriverAccountAndSync(acc.clientId, acc.busId, acc.driverName, acc.username, pin);
      renderDriverAccountsTable();
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message;
    if (modalStatusEl) modalStatusEl.textContent = err.message;
    return;
  }

  const payload = buildDashBusQrPayload(busId, cid);
  if (!payload) {
    const msg = `Enter the 6+ char password for ${formatBusLabel(busId)} in this session to generate & copy its QR.`;
    if (statusEl) statusEl.textContent = msg;
    if (modalStatusEl) modalStatusEl.textContent = msg;
    return;
  }
  try {
    await navigator.clipboard.writeText(payload);
    if (triggerBtn) {
      const prev = triggerBtn.textContent;
      triggerBtn.textContent = "Copied Bus QR!";
      setTimeout(() => {
        triggerBtn.textContent = prev;
      }, 1800);
    }
  } catch (e) {
    prompt("Copy this Authenticated Bus QR code for the Driver App:", payload);
  }
}

document.getElementById("dashQrClientSelect")?.addEventListener("change", (e) => {
  dashSelectedClientId = e.target.value || ANCHOR_CLIENT_ID;
  dashSelectedQrBusId = resolveScopedBusId(dashSelectedClientId, extractBusSlotId(dashSelectedQrBusId));
  dashQrInputsDirty = false;
  dashQrSyncedContextKey = "";
  lastDriverQrStatusMode = "";
  saveDashQrContext(dashSelectedClientId, dashSelectedQrBusId);
  setPinVisibility("dashQrPassword", false);
  renderDashboardDriverQrSection();
});

document.getElementById("dashQrBusSelect")?.addEventListener("change", (e) => {
  dashSelectedQrBusId = e.target.value || resolveScopedBusId(dashSelectedClientId, "bus_01");
  dashQrInputsDirty = false;
  dashQrSyncedContextKey = "";
  lastDriverQrStatusMode = "";
  saveDashQrContext(dashSelectedClientId, dashSelectedQrBusId);
  setPinVisibility("dashQrPassword", false);
  renderDashboardDriverQrSection();
});

["dashQrDriverName", "dashQrUsername", "dashQrPassword"].forEach((inputId) => {
  const inputEl = document.getElementById(inputId);
  inputEl?.addEventListener("input", () => {
    dashQrInputsDirty = true;
    lastDriverQrStatusMode = "";
    const savedBadge = document.getElementById("dashQrSavedBadge");
    if (savedBadge) savedBadge.textContent = "Unsaved changes";
    if (inputId === "dashQrPassword") {
      renderDashboardDriverQrSection();
    }
  });
  inputEl?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      document.getElementById("btnDashSaveDriverLogin")?.click();
    }
  });
});

let isSavingDriverLogin = false;

document.getElementById("btnDashSaveDriverLogin")?.addEventListener("click", async (e) => {
  if (isSavingDriverLogin) return;
  const btn = e.currentTarget;
  const driverName = document.getElementById("dashQrDriverName")?.value || "";
  const username = document.getElementById("dashQrUsername")?.value || "";
  const password = document.getElementById("dashQrPassword")?.value || "";
  const statusEl = document.getElementById("dashQrAuthStatusText");
  isSavingDriverLogin = true;
  if (btn) {
    btn.disabled = true;
    btn.dataset.prevLabel = btn.textContent;
    btn.textContent = "Saving PIN & QR...";
  }
  try {
    const saved = await saveDashDriverAccountAndSync(dashSelectedClientId, dashSelectedQrBusId, driverName, username, password);
    dashQrInputsDirty = false;
    dashQrSyncedContextKey = "";
    lastDriverQrStatusMode = "manual";
    saveLocalFallbackState();
    await recordAuditEvent("Clients", saved.clientName, `Provisioned driver Auth '${saved.driverName}' (${saved.username}) for ${formatBusLabel(saved.busId)}`);
    renderDashboardDriverQrSection();
    renderDashQrStickersGrid();
    renderDriverAccountsTable();
    if (document.getElementById("driverAccountsModal")?.classList.contains("open")) {
      syncModalInputsFromSelectedBus();
    }
    if (statusEl) {
      statusEl.textContent = `Saved ${saved.driverName} (${saved.username}) for ${formatBusLabel(saved.busId)} · Old PIN deleted & QR saved!`;
    }
    if (btn) {
      btn.textContent = "Saved & Provisioned!";
      setTimeout(() => {
        btn.textContent = btn.dataset.prevLabel || "Save Driver Login & Update QR";
      }, 1800);
    }
  } catch (err) {
    lastDriverQrStatusMode = "";
    if (statusEl) statusEl.textContent = err.message || "Could not provision driver account.";
    if (btn) {
      btn.textContent = btn.dataset.prevLabel || "Save Driver Login & Update QR";
    }
  } finally {
    isSavingDriverLogin = false;
    if (btn) btn.disabled = false;
  }
});

document.getElementById("driverClientSelect")?.addEventListener("change", (e) => {
  const cid = e.target.value || dashSelectedClientId;
  const busSel = document.getElementById("driverBusSelect");
  populateBusDropdownForClient(busSel, cid, busSel?.value || dashSelectedQrBusId, document.getElementById("driverBusCountLabel"));
  syncModalInputsFromSelectedBus();
  renderDashQrStickersGrid();
});

document.getElementById("driverBusSelect")?.addEventListener("change", () => {
  syncModalInputsFromSelectedBus();
});

document.getElementById("createDriverAccountForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const clientId = document.getElementById("driverClientSelect")?.value || dashSelectedClientId;
  const busId = document.getElementById("driverBusSelect")?.value || dashSelectedQrBusId;
  const driverName = document.getElementById("driverFullNameInput")?.value || "";
  const username = document.getElementById("driverUsernameInput")?.value || "";
  const password = document.getElementById("driverPasswordInput")?.value || "";
  const statusEl = document.getElementById("driverAccountFormStatus");

  dashSelectedClientId = clientId;
  dashSelectedQrBusId = busId;

  try {
    const saved = await saveDashDriverAccountAndSync(clientId, busId, driverName, username, password);
    dashQrInputsDirty = false;
    dashQrSyncedContextKey = "";
    lastDriverQrStatusMode = "";
    saveDashQrContext(clientId, busId);
    saveLocalFallbackState();
    await recordAuditEvent("Clients", saved.clientName, `Provisioned driver Auth '${saved.driverName}' (${saved.username}) for ${formatBusLabel(saved.busId)}`);
    if (statusEl) {
      statusEl.textContent = `Saved ${saved.driverName} (${saved.username}) for ${formatBusLabel(saved.busId)}!`;
    }
    renderDashboardDriverQrSection();
    renderDashQrStickersGrid();
    renderDriverAccountsTable();
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message || "Could not save driver login.";
  }
});

document.getElementById("btnPrintQrStickers")?.addEventListener("click", () => {
  window.print();
});

document.getElementById("btnModalCopySelectedQr")?.addEventListener("click", (e) => {
  const clientId = document.getElementById("driverClientSelect")?.value || dashSelectedClientId;
  const busId = document.getElementById("driverBusSelect")?.value || dashSelectedQrBusId;
  copyDashBusQrByBusId(busId, e.currentTarget, clientId);
});

document.getElementById("btnDashCopyBusQr")?.addEventListener("click", (e) => {
  copyDashBusQrByBusId(dashSelectedQrBusId, e.currentTarget, dashSelectedClientId);
});

document.getElementById("btnOpenDriverAccountsModal")?.addEventListener("click", () => renderDriverAccountsModal());
document.getElementById("btnOpenAllBusQrStickers")?.addEventListener("click", () => renderDriverAccountsModal());
document.getElementById("btnDashShowAllQrModal")?.addEventListener("click", () => renderDriverAccountsModal());
document.getElementById("closeDriverAccountsModal")?.addEventListener("click", () => {
  setPinVisibility("driverPasswordInput", false);
  closeModalEl("driverAccountsModal");
});

document.addEventListener("click", (e) => {
  const togglePinBtn = e.target.closest("[data-toggle-pin]");
  if (togglePinBtn) {
    const targetId = togglePinBtn.dataset.togglePin;
    const targetInput = targetId ? document.getElementById(targetId) : null;
    if (targetInput) {
      setPinVisibility(targetId, targetInput.type === "password");
    }
    return;
  }
  const copyQrBtn = e.target.closest("[data-copy-bus-qr]");
  if (copyQrBtn) {
    copyDashBusQrByBusId(copyQrBtn.dataset.copyBusQr, copyQrBtn, copyQrBtn.dataset.copyClient);
  }
});

document.querySelectorAll(".modal-backdrop").forEach((bd) => {
  bd.addEventListener("click", (e) => {
    if (e.target === bd) bd.classList.remove("open");
  });
});

async function pollBusesRestFallback() {
  if (!isAnyTrackingScheduleOpen()) {
    liveBuses = {};
    renderAll();
    return;
  }
  try {
    const res = await fetch(`${RTDB_BUSES_REST}?t=${Date.now()}`, { cache: "no-store" });
    if (res.ok) {
      const dateHdr = res.headers.get("date");
      if (dateHdr) {
        const parsedMs = Date.parse(dateHdr);
        if (Number.isFinite(parsedMs)) {
          rtdbServerOffsetMs = parsedMs - Date.now();
        }
      }
      liveBuses = (await res.json()) || {};
      sampleConnectionPoint();
      renderAll();
    }
  } catch (e) {}
}

function sampleConnectionPoint() {
  const now = getServerNowMs();
  const unitsOnline = Object.values(liveBuses || {}).filter((b) => {
    const ts = Number(b.timestamp || 0);
    return ts > 0 && now - ts < 90000 && b.status !== "offline";
  }).length;
  const totalConn = (isRtdbConnected ? 1 : 0) + unitsOnline;
  const samples = appState.rtdbMetrics.connectionSamples || [];
  samples.push({ t: Date.now(), count: totalConn });
  if (samples.length > 24) samples.shift();
  appState.rtdbMetrics.connectionSamples = samples;
}

let hasDispatchedDashboardReady = false;
let rtdbHydratedNodes = new Set();
let rtdbReadyFallbackTimer = null;

function notifyDashboardReadyIfComplete(nodeKey, expectedCount) {
  if (nodeKey) rtdbHydratedNodes.add(nodeKey);
  if (hasDispatchedDashboardReady) return;
  if (!expectedCount || rtdbHydratedNodes.size >= expectedCount) {
    hasDispatchedDashboardReady = true;
    clearTimeout(rtdbReadyFallbackTimer);
    window.btDashboardDataReady = true;
    window.dispatchEvent(new CustomEvent("bt-dashboard-ready", {
      detail: {
        role: getEffectiveRole(),
        uid: currentUser?.uid || "",
        email: currentUser?.email || ""
      }
    }));
  }
}

function attachRtdbListeners() {
  rtdbHydratedNodes = new Set();
  hasDispatchedDashboardReady = false;
  clearTimeout(rtdbReadyFallbackTimer);
  const expectedCount = actualUserRole === "owner" ? 7 : (actualUserRole === "accounting" ? 6 : 5);
  rtdbReadyFallbackTimer = setTimeout(() => notifyDashboardReadyIfComplete(null, 0), 1800);

  if (!rtdb) {
    pollBusesRestFallback();
    notifyDashboardReadyIfComplete(null, 0);
    return;
  }

  rtdb.ref(".info/serverTimeOffset").on("value", (snap) => {
    const val = Number(snap.val() || 0);
    if (Number.isFinite(val)) {
      rtdbServerOffsetMs = val;
    }
  });

  rtdb.ref(".info/connected").on("value", (snap) => {
    isRtdbConnected = snap.val() === true;
    const metaEl = document.getElementById("rtdbConnectionMeta");
    const liveDot = document.getElementById("rtdbLiveDot");
    const liveLabel = document.getElementById("rtdbLiveLabel");
    if (metaEl) metaEl.textContent = isRtdbConnected ? "RTDB WebSocket: Connected" : "RTDB WebSocket: Reconnecting...";
    if (liveDot) liveDot.classList.toggle("is-offline", !isRtdbConnected);
    if (liveLabel) liveLabel.textContent = isRtdbConnected ? "RTDB Live Sync" : "REST Fallback Active";
    sampleConnectionPoint();
    renderAll();
  });

  rtdb.ref("buses").on("value", (snap) => {
    if (!isAnyTrackingScheduleOpen()) {
      liveBuses = {};
      renderAll();
      notifyDashboardReadyIfComplete("buses", expectedCount);
      return;
    }
    liveBuses = snap.val() || {};
    sampleConnectionPoint();
    renderAll();
    notifyDashboardReadyIfComplete("buses", expectedCount);
  }, () => {
    pollBusesRestFallback();
    notifyDashboardReadyIfComplete("buses", expectedCount);
  });

  rtdb.ref("clientRequests").on("value", (snap) => {
    appState.clientRequests = snap.val() || {};
    renderAll();
    notifyDashboardReadyIfComplete("clientRequests", expectedCount);
  });

  rtdb.ref("driverAccounts").on("value", (snap) => {
    const val = snap.val();
    appState.driverAccounts = (val && typeof val === "object") ? val : {};
    saveLocalFallbackState();
    renderDashboardDriverQrSection();
    renderDashQrStickersGrid();
    renderDriverAccountsTable();
    const driverModal = document.getElementById("driverAccountsModal");
    if (driverModal?.classList.contains("open")) {
      const activeEl = document.activeElement;
      if (!activeEl || !driverModal.contains(activeEl) || activeEl.tagName !== "INPUT") {
        syncModalInputsFromSelectedBus();
      }
    }
    notifyDashboardReadyIfComplete("driverAccounts", expectedCount);
  }, (err) => {
    console.warn("Could not read /driverAccounts RTDB listener:", err);
    notifyDashboardReadyIfComplete("driverAccounts", expectedCount);
  });

  rtdb.ref("trackingSchedule").on("value", (snap) => {
    const val = snap.val();
    if (val && typeof val === "object") {
      workHoursInputsDirty = false;
      appState.trackingScheduleByClient = (val.byClient && typeof val.byClient === "object") ? val.byClient : {};
      appState.rtdbMetrics.workingHours = Object.assign({}, appState.rtdbMetrics.workingHours, {
        enabled: val.enabled !== false,
        start: val.start || "05:00",
        end: val.end || "21:00",
        updatedAt: val.updatedAt || Date.now()
      });
      try {
        localStorage.setItem("bt_working_hours_schedule", JSON.stringify(appState.rtdbMetrics.workingHours));
      } catch (e) {}
      if (!isAnyTrackingScheduleOpen()) {
        liveBuses = {};
      } else if (Object.keys(liveBuses || {}).length === 0) {
        pollBusesRestFallback();
      }
      renderAll();
    }
  });

  rtdb.ref("clients").on("value", (snap) => {
    const val = snap.val();
    hasSyncedClientsFromRtdb = true;
    if (val && Object.keys(val).length > 0) {
      appState.clients = val;
    } else if (actualUserRole === "owner") {
      persistNode("clients", appState.clients);
    }
    saveLocalFallbackState();
    renderAll();
    notifyDashboardReadyIfComplete("clients", expectedCount);
  });

  if (actualUserRole === "owner" || actualUserRole === "accounting") {
    rtdb.ref("billing").on("value", (snap) => {
      const val = snap.val() || {};
      appState.billing.firebaseBills = val.firebaseBills || {};
      appState.billing.invoices = Array.isArray(val.invoices) ? val.invoices : Object.values(val.invoices || {});
      appState.billing.otherExpenses = Array.isArray(val.otherExpenses) ? val.otherExpenses : Object.values(val.otherExpenses || {});
      saveLocalFallbackState();
      renderAll();
      notifyDashboardReadyIfComplete("billing", expectedCount);
    });
  }

  rtdb.ref("rtdbMetrics").on("value", (snap) => {
    const val = snap.val();
    if (val) {
      const currentWh = appState.rtdbMetrics && appState.rtdbMetrics.workingHours;
      const incomingWh = val.workingHours;
      let mergedWh = currentWh || incomingWh;
      if (currentWh && incomingWh) {
        mergedWh = Number(incomingWh.updatedAt || 0) > Number(currentWh.updatedAt || 0) ? incomingWh : currentWh;
      }
      appState.rtdbMetrics = Object.assign({}, appState.rtdbMetrics, val, {
        workingHours: Object.assign({}, DEFAULT_STATE.rtdbMetrics.workingHours, mergedWh || {})
      });
      const thrEl = document.getElementById("silentThresholdInput");
      if (thrEl) thrEl.value = appState.rtdbMetrics.silentThresholdMin || 15;
      renderAll();
    }
    notifyDashboardReadyIfComplete("rtdbMetrics", expectedCount);
  });

  if (actualUserRole === "owner") {
    rtdb.ref("auditLog").limitToLast(100).on("value", (snap) => {
      const val = snap.val();
      if (val) {
        appState.auditLog = Object.values(val).sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));
        if (activeViewKey === "audit") renderAuditView();
      }
      notifyDashboardReadyIfComplete("auditLog", expectedCount);
    });

    rtdb.ref("roleInvites").on("value", (snap) => {
      appState.roleInvites = snap.val() || {};
      if (activeViewKey === "audit") renderAuditView();
    });
  }
}

window.getBusTrackerAiDataReport = function getBusTrackerAiDataReport() {
  const role = getEffectiveRole() || "owner";
  const allowedViews = getAllowedViewsForRole(role);
  const activeMonth = document.getElementById("accountingMonthFilter")?.value || getCurrentMonthKey();
  const yearStr = activeMonth.slice(0, 4);
  const now = new Date();
  const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const hour = now.getHours();
  const timeOfDay = hour < 12 ? "morning" : (hour < 18 ? "afternoon" : "evening");
  const dayOfWeek = now.toLocaleDateString("en-US", { weekday: "long" });

  const rtdbSummary = computeRtdbUsageAndLimits();
  const clients = getClientsArray();
  const clientCounts = computeClientCounts(activeMonth);
  const allAlerts = computeActiveAlerts(rtdbSummary);
  const scopedAlerts = allAlerts.filter((a) => {
    if (role === "owner") return true;
    if (role === "accounting") return a.scope === "billing" || (a.scope === "infra" && /quota|plan limit/i.test(a.detail || ""));
    return a.scope === "infra";
  });

  const peakLoadPct = Math.max(
    rtdbSummary.connPct || 0,
    rtdbSummary.storedPct || 0,
    rtdbSummary.downloadPct || 0,
    rtdbSummary.uploadPct || 0
  );

  const wh = (appState.rtdbMetrics && appState.rtdbMetrics.workingHours) || {};
  const report = {
    meta: {
      date: localDate,
      dayOfWeek,
      timeOfDay,
      userEmail: currentUser?.email || "",
      userUid: currentUser?.uid || "",
      role,
      activeView: activeViewKey,
      allowedViews,
      activeMonth,
      rtdbConnected: isRtdbConnected,
      trackingScheduleOpen: isAnyTrackingScheduleOpen(),
      workingHours: {
        enabled: wh.enabled !== false,
        start: wh.start || "05:00",
        end: wh.end || "21:00"
      }
    },
    quotas: {
      plan: rtdbSummary.cfg.plan === "blaze" ? "Blaze" : "Spark",
      estMonthlyBillPhp: formatPhp(rtdbSummary.estPhpCost || 0),
      estMonthlyBillNum: Number(rtdbSummary.estPhpCost || 0),
      peakLoadPct: Number(peakLoadPct.toFixed(1)),
      connections: {
        used: rtdbSummary.currentConnections,
        cap: rtdbSummary.connCap,
        pct: Number((rtdbSummary.connPct || 0).toFixed(1)),
        projection: rtdbSummary.projConnections
      },
      storage: {
        bytes: rtdbSummary.totalStoredBytes,
        usedText: formatBytes(rtdbSummary.totalStoredBytes),
        capText: formatBytes(rtdbSummary.storedCapBytes),
        pct: Number((rtdbSummary.storedPct || 0).toFixed(2)),
        projection: rtdbSummary.projStorage
      },
      downloads: {
        bytes: rtdbSummary.currentPeriodDownloadBytes,
        usedText: formatBytes(rtdbSummary.currentPeriodDownloadBytes),
        capText: formatBytes(rtdbSummary.downloadCapBytes),
        pct: Number((rtdbSummary.downloadPct || 0).toFixed(1)),
        projection: rtdbSummary.projDownloads
      },
      writes: {
        bytes: rtdbSummary.currentPeriodUploadBytes,
        usedText: formatBytes(rtdbSummary.currentPeriodUploadBytes),
        capText: formatBytes(rtdbSummary.uploadCapBytes),
        pct: Number((rtdbSummary.uploadPct || 0).toFixed(1)),
        projection: rtdbSummary.projUploads
      },
      topNodes: (rtdbSummary.top5Nodes || []).slice(0, 3).map((n) => `${n.path} (${formatBytes(n.bytes)})`)
    },
    alerts: {
      total: scopedAlerts.length,
      red: scopedAlerts.filter((a) => a.severity === "red").length,
      amber: scopedAlerts.filter((a) => a.severity === "amber").length,
      items: scopedAlerts.slice(0, 8).map((a) => ({ severity: a.severity, title: a.title, detail: a.detail }))
    },
    clients: {
      counts: clientCounts,
      list: clients.slice(0, 10).map((c) => ({
        name: c.name,
        corridor: c.corridor || "",
        status: c.status || "active",
        unitsContracted: Number(c.unitsContracted || 0),
        gpsIntervalSec: Number(c.gpsIntervalSec || 15),
        workHours: `${c.workStart || "05:00"}-${c.workEnd || "21:00"}`,
        monthlyFee: (role === "owner" || role === "accounting")
          ? (c.monthlyFee !== null && c.monthlyFee !== "" && !Number.isNaN(Number(c.monthlyFee)) ? formatPhp(Number(c.monthlyFee)) : "Not set")
          : undefined
      }))
    }
  };

  if (role === "owner" || role === "sysadmin") {
    const units = rtdbSummary.units || [];
    const onlineUnits = units.filter((u) => u.isOnlineNow);
    const silentUnits = units.filter((u) => u.isSilent);
    const totalContracted = clients.reduce((sum, c) => sum + Number(c.unitsContracted || 0), 0);
    const dailyBytes = (rtdbSummary.telemetry || []).reduce((s, t) => s + t.dailyBytes, 0);
    const monthlyBytes = (rtdbSummary.telemetry || []).reduce((s, t) => s + t.monthlyBytes, 0);
    const intervalWarnings = (rtdbSummary.telemetry || [])
      .filter((t) => t.intervalSec <= 5 && t.totalUnitsKnown > 0)
      .map((t) => `${t.client.name} at ${t.intervalSec}s (switching to 15s saves ~${formatBytes(t.savedVs15sBytes)}/mo)`);

    report.telemetry = {
      trackedUnitsCount: units.length,
      contractedUnitsTotal: totalContracted,
      onlineNow: onlineUnits.length,
      silentCount: silentUnits.length,
      silentThresholdMin: Number(appState.rtdbMetrics.silentThresholdMin || 15),
      dailyDataText: formatBytes(dailyBytes),
      monthlyDataText: formatBytes(monthlyBytes),
      intervalWarnings,
      silentUnits: silentUnits.slice(0, 6).map((u) => `${u.busNumber} (${u.clientName}, last seen ${formatRelativeTime(u.timestamp)})`),
      onlineUnits: onlineUnits.slice(0, 6).map((u) => `${u.busNumber} (${u.driverName}, ${Math.round(u.speed || 0)} km/h)`)
    };
  }

  if (role === "owner" || role === "accounting") {
    const accMonth = computeAccountingMonth(activeMonth, rtdbSummary);
    const accYtd = computeAccountingYtd(yearStr, rtdbSummary);
    const invoices = appState.billing.invoices || [];
    const paidInvs = invoices.filter((i) => i.status === "paid");
    const unpaidInvs = invoices.filter((i) => i.status === "unpaid");
    const overdueInvs = invoices.filter((i) => i.status === "overdue");
    const sumAmt = (arr) => arr.reduce((s, i) => s + Number(i.amount || 0), 0);
    const otherExpenses = (appState.billing.otherExpenses || []).filter((e) => e.month === activeMonth);

    report.accounting = {
      month: activeMonth,
      feesEntered: accMonth.feesEntered,
      revenueText: accMonth.feesEntered ? formatPhp(accMonth.revenue) : "Not set",
      revenueNum: accMonth.feesEntered ? Number(accMonth.revenue) : null,
      firebaseBillText: formatPhp(accMonth.firebaseBill),
      hasManualFirebaseBill: accMonth.hasManualBill,
      otherExpensesText: formatPhp(accMonth.otherExpMonth),
      otherExpensesCount: otherExpenses.length,
      netMonthText: accMonth.netEarnings !== null ? formatPhp(accMonth.netEarnings) : "Not set",
      netMonthNum: accMonth.netEarnings !== null ? Number(accMonth.netEarnings) : null,
      operatingNetText: accMonth.operatingNet !== null ? formatPhp(accMonth.operatingNet) : "Not set",
      marginPct: accMonth.marginPct !== null ? Number(accMonth.marginPct.toFixed(1)) : null,
      netYtdText: accYtd.netYtd !== null ? formatPhp(accYtd.netYtd) : "Not set",
      invoices: {
        total: invoices.length,
        paidCount: paidInvs.length,
        paidTotal: formatPhp(sumAmt(paidInvs)),
        unpaidCount: unpaidInvs.length,
        unpaidTotal: formatPhp(sumAmt(unpaidInvs)),
        overdueCount: overdueInvs.length,
        overdueTotal: formatPhp(sumAmt(overdueInvs)),
        overdueList: overdueInvs.slice(0, 5).map((i) => `${i.clientName} ${i.month} (${formatPhp(i.amount)})`),
        unpaidList: unpaidInvs.slice(0, 5).map((i) => `${i.clientName} ${i.month} (${formatPhp(i.amount)})`)
      }
    };
  }

  if (role === "owner") {
    const pendingReqs = getPendingClientRequests();
    let assignedDriversCount = 0;
    Object.values(appState.driverAccounts || {}).forEach((clientMap) => {
      if (clientMap && typeof clientMap === "object") {
        assignedDriversCount += Object.keys(clientMap).length;
      }
    });
    const totalContracted = clients.reduce((sum, c) => sum + Number(c.unitsContracted || 0), 0);
    const auditItems = (appState.auditLog || []).slice(0, 4).map((e) => ({
      category: e.category || "System",
      target: e.target || "",
      change: e.change || "",
      when: e.timestamp ? formatRelativeTime(e.timestamp) : ""
    }));
    const roleCount = Object.keys(appState.roles || {}).length + Object.keys(appState.roleInvites || {}).length;

    report.ownerOps = {
      pendingRequestsCount: pendingReqs.length,
      pendingRequests: pendingReqs.slice(0, 5).map((r) => `${r.companyName || r.operatorName || r.name || "Operator"} (${r.corridor || ((r.routeFrom || "") + " -> " + (r.routeTo || ""))}, ${r.buses || r.units || "?"} buses)`),
      assignedDriversCount,
      contractedUnitsTotal: totalContracted,
      unassignedBusSlots: Math.max(0, totalContracted - assignedDriversCount),
      rbacConfiguredCount: roleCount,
      recentAuditCount: (appState.auditLog || []).length,
      recentAudit: auditItems
    };
  }

  return report;
};

if (auth) {
  auth.onAuthStateChanged(async (user) => {
    if (!user) {
      sessionStorage.removeItem("bt_auth_active");
      sessionStorage.removeItem("bt_auth_email");
      window.location.replace("/home");
      return;
    }
    const resolvedRole = await resolveAuthenticatedRole(user);
    if (!ALLOWED_ROLES.has(resolvedRole)) {
      await auth.signOut().catch(() => {});
      sessionStorage.removeItem("bt_auth_active");
      sessionStorage.removeItem("bt_auth_email");
      window.location.replace("/home");
      return;
    }
    currentUser = user;
    actualUserRole = resolvedRole;
    ownerPreviewRole = resolvedRole;
    document.documentElement.classList.add("auth-verified");
    if (signedInUserEl && user.email) {
      signedInUserEl.textContent = user.email;
    }
    applyRbacToUI();
    attachRtdbListeners();
    renderAll();
  });
} else {
  window.location.replace("/home");
}

setInterval(() => {
  if (document.hidden || !currentUser || !actualUserRole) return;
  if (!isRtdbConnected) {
    pollBusesRestFallback();
    return;
  }
  sampleConnectionPoint();
  renderAll();
}, 5000);

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && currentUser && actualUserRole) {
    sampleConnectionPoint();
    renderAll();
  }
});

setTimeout(() => {
  if (currentUser && actualUserRole && !isRtdbConnected) {
    pollBusesRestFallback();
  }
}, 2500);
