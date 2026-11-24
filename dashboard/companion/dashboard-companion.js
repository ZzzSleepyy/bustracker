/* ==========================================================================
   BusTracker Ops Console — AI Companion Mount, Live Telemetry & Guided Pointer
   Connects to bustracker-companion Cloudflare Worker (Gemini 3.5 Flash Lite + Neural TTS)
   CSP-safe external bootstrap (no inline scripts).
   ========================================================================== */
(function (global) {
  'use strict';

  var DEFAULT_WORKER_API = 'https://bustracker-companion.relapse-obby-live.workers.dev/api/companion';

  function txt(id, fallback) {
    var el = document.getElementById(id);
    if (!el) return fallback || '—';
    var v = (el.textContent || '').replace(/\s+/g, ' ').trim();
    return v || (fallback || '—');
  }

  function getAllowedViews() {
    var out = [];
    var btns = document.querySelectorAll('.sidebar-btn[data-target]');
    for (var i = 0; i < btns.length; i++) {
      if (!btns[i].hidden && btns[i].dataset.target) {
        out.push(btns[i].dataset.target);
      }
    }
    return out;
  }

  function isViewAllowed(viewKey) {
    if (!viewKey) return true;
    var btn = document.querySelector('.sidebar-btn[data-target="' + viewKey + '"]');
    return Boolean(btn && !btn.hidden);
  }

  function switchToView(viewKey) {
    if (!viewKey) return true;
    var section = document.getElementById('view-' + viewKey);
    if (section && section.classList.contains('active') && !section.hidden) return true;
    var btn = document.querySelector('.sidebar-btn[data-target="' + viewKey + '"]');
    if (!btn || btn.hidden) return false;
    btn.click();
    return true;
  }

  function closestSheet(id, fallbackSelector) {
    var el = document.getElementById(id);
    if (!el) return fallbackSelector ? document.querySelector(fallbackSelector) : null;
    return el.closest('.surface-sheet') || el.closest('.split-sheet-grid') || el;
  }

  function closestGrid(id) {
    var el = document.getElementById(id);
    if (!el) return null;
    return el.closest('.split-sheet-grid') || el.closest('.surface-sheet') || el;
  }

  // Canonical catalog of all navigable BusTracker Ops Console sections
  var SECTION_RESOLVERS = {
    quotas: function () {
      return { view: null, el: document.getElementById('sharedRtdbLimitsSection'), label: 'Firebase Plan & Quotas' };
    },
    connections: function () {
      return { view: null, el: document.getElementById('meterConnections'), label: 'Connections Quota' };
    },
    storage: function () {
      return { view: null, el: document.getElementById('meterStorage'), label: 'Database Storage Quota' };
    },
    downloads: function () {
      return { view: null, el: document.getElementById('meterDownloads'), label: 'Monthly Downloads Quota' };
    },
    writes: function () {
      return { view: null, el: document.getElementById('meterUploads'), label: 'Monthly Writes Quota' };
    },
    plan: function () {
      return { view: null, el: document.getElementById('rtdbPlanPlaque') || document.getElementById('sharedRtdbLimitsSection'), label: 'Active Firebase Plan' };
    },
    nodes: function () {
      var list = document.getElementById('topNodesList');
      return { view: null, el: (list && list.closest('.infra-nodes-col')) || document.getElementById('sharedRtdbLimitsSection'), label: 'Largest Database Nodes' };
    },
    overview: function () {
      return { view: 'overview', el: document.querySelector('#view-overview .kpi-strip'), label: 'Clients & Earnings Overview' };
    },
    'working-hours': function () {
      if (isViewAllowed('overview')) {
        return { view: 'overview', el: document.getElementById('overviewPrivacyBar'), label: 'Working Hours (Data Privacy)' };
      }
      return { view: 'sysadmin', el: document.getElementById('sysPrivacyBar'), label: 'Working Hours (Data Privacy)' };
    },
    'driver-qr': function () {
      return { view: 'overview', el: document.getElementById('dashboardDriverQrSheet'), label: 'Driver Login & App QR' };
    },
    requests: function () {
      return { view: 'overview', el: document.getElementById('clientRequestsSheet'), label: 'Corridor Requests' };
    },
    clients: function () {
      return { view: 'overview', el: closestSheet('ownerClientTableBody', '#view-overview .kpi-strip'), label: 'Clients Directory' };
    },
    alerts: function () {
      if (isViewAllowed('overview')) {
        return { view: 'overview', el: closestSheet('ownerAlertsFeed', '#view-overview'), label: 'Active Alerts' };
      }
      return { view: 'sysadmin', el: closestSheet('sysAlertsBox', '#view-sysadmin'), label: 'System Alerts' };
    },
    accounting: function () {
      return { view: 'accounting', el: document.querySelector('#view-accounting .kpi-strip'), label: 'Accounting Overview' };
    },
    margins: function () {
      return { view: 'accounting', el: closestSheet('accClientTableBody', '#view-accounting'), label: 'Client Margins' };
    },
    trend: function () {
      return { view: 'accounting', el: closestSheet('accMonthlyChartContainer', '#view-accounting'), label: '12-Month Financial Trend' };
    },
    'firebase-bill': function () {
      return { view: 'accounting', el: closestSheet('firebaseBillForm', '#view-accounting'), label: 'Firebase Bill Calibration' };
    },
    invoices: function () {
      return { view: 'accounting', el: closestSheet('invoiceTableBody', '#view-accounting'), label: 'Client Invoices' };
    },
    expenses: function () {
      return { view: 'accounting', el: closestSheet('otherExpensesTableBody', '#view-accounting'), label: 'Other Expenses' };
    },
    telemetry: function () {
      return { view: 'sysadmin', el: document.querySelector('#view-sysadmin .kpi-strip'), label: 'Telemetry & Fleet Health' };
    },
    'gps-intervals': function () {
      return { view: 'sysadmin', el: closestSheet('sysClientTableBody', '#view-sysadmin'), label: 'GPS Intervals & Bandwidth' };
    },
    'bandwidth-chart': function () {
      return { view: 'sysadmin', el: closestGrid('sysBandwidthChartContainer'), label: 'Bandwidth & Live Connections' };
    },
    'live-map': function () {
      return { view: 'sysadmin', el: closestSheet('sysadminLiveMap', '#view-sysadmin'), label: 'Live Fleet Map' };
    },
    'sys-alerts': function () {
      return { view: 'sysadmin', el: closestSheet('sysAlertsBox', '#view-sysadmin'), label: 'System Alerts' };
    },
    'tracked-units': function () {
      return { view: 'sysadmin', el: closestSheet('sysUnitsTableBody', '#view-sysadmin'), label: 'Tracked Units Roster' };
    },
    roles: function () {
      return { view: 'audit', el: closestGrid('roleAssignForm'), label: 'RBAC Roles & Directory' };
    },
    'audit-trail': function () {
      return { view: 'audit', el: document.getElementById('auditTrailSheet'), label: 'Audit Trail', expandAudit: true };
    },
  };

  var SECTION_ALIASES = {
    quota: 'quotas',
    rtdb: 'quotas',
    limits: 'quotas',
    'firebase-quotas': 'quotas',
    'firebase-plan': 'plan',
    spark: 'plan',
    blaze: 'plan',
    earnings: 'overview',
    kpis: 'overview',
    privacy: 'working-hours',
    'work-hours': 'working-hours',
    cutoff: 'working-hours',
    qr: 'driver-qr',
    drivers: 'driver-qr',
    'driver-login': 'driver-qr',
    'corridor-requests': 'requests',
    client: 'clients',
    alert: 'alerts',
    finance: 'accounting',
    revenue: 'accounting',
    profit: 'accounting',
    margin: 'margins',
    chart: 'trend',
    '12-month': 'trend',
    bill: 'firebase-bill',
    invoice: 'invoices',
    expense: 'expenses',
    sysadmin: 'telemetry',
    'fleet-health': 'telemetry',
    intervals: 'gps-intervals',
    bandwidth: 'bandwidth-chart',
    map: 'live-map',
    'fleet-map': 'live-map',
    units: 'tracked-units',
    buses: 'tracked-units',
    'tracked-buses': 'tracked-units',
    rbac: 'roles',
    role: 'roles',
    audit: 'audit-trail',
    'audit-log': 'audit-trail',
  };

  // Fallback intent matcher in case the AI omits a [goto:...] tag while explaining a section
  var FALLBACK_PATTERNS = [
    { key: 'driver-qr', re: /\b(driver\s+qr|qr\s+code|qr\s+sticker|driver\s+login|assign\s+driver|bus\s+qr)\b/i },
    { key: 'audit-trail', re: /\b(audit\s+trail|audit\s+log|change\s+log)\b/i },
    { key: 'roles', re: /\b(assign\s+role|role\s+directory|rbac|user\s+role|permissions?)\b/i },
    { key: 'working-hours', re: /\b(working\s+hours?|data\s+privacy|auto-?stop|after\s+hours|operating\s+hours|cutoff)\b/i },
    { key: 'requests', re: /\b(corridor\s+requests?|pending\s+requests?|avail\s+form|incoming\s+requests?)\b/i },
    { key: 'invoices', re: /\b(invoices?|unpaid|overdue\s+bill|billing\s+period)\b/i },
    { key: 'expenses', re: /\b(other\s+expenses?|sim\s*\/?\s*gps|hosting\s+cost|map\s+cost|ops\s+cost)\b/i },
    { key: 'firebase-bill', re: /\b(firebase\s+bill|operating\s+net|invoice\s+calibration)\b/i },
    { key: 'margins', re: /\b(client\s+margins?|profitability|unit\s+economics)\b/i },
    { key: 'trend', re: /\b(12-?month|monthly\s+trend|revenue\s+trend|financial\s+chart)\b/i },
    { key: 'live-map', re: /\b(live\s+fleet\s+map|fleet\s+map|live\s+map)\b/i },
    { key: 'tracked-units', re: /\b(tracked\s+units?|unit\s+roster|last\s+seen|silent\s+units?)\b/i },
    { key: 'gps-intervals', re: /\b(gps\s+intervals?|ping\s+interval|bandwidth\s+impact)\b/i },
    { key: 'bandwidth-chart', re: /\b(bandwidth\s+by\s+client|live\s+connections?\s+chart)\b/i },
    { key: 'connections', re: /\b(concurrent\s+connections?|connections?\s+quota|connections?\s+meter)\b/i },
    { key: 'storage', re: /\b(storage\s+quota|database\s+storage|stored\s+size)\b/i },
    { key: 'downloads', re: /\b(downloads?\s+quota|download\s+cap|download\s+bandwidth)\b/i },
    { key: 'writes', re: /\b(writes?\s+quota|write\s+cap|upload\s+cap)\b/i },
    { key: 'plan', re: /\b(spark\s+plan|blaze\s+plan|active\s+plan|peak\s+load)\b/i },
    { key: 'quotas', re: /\b(firebase\s+quotas?|rtdb\s+limits?|plan\s*&?\s*quotas?)\b/i },
    { key: 'accounting', re: /\b(accounting|net\s*\(?month\)?|net\s*\(?ytd\)?|monthly\s+revenue|p\s*&\s*l)\b/i },
    { key: 'telemetry', re: /\b(telemetry|fleet\s+health|daily\s+data|monthly\s+data)\b/i },
    { key: 'alerts', re: /\b(active\s+alerts?|system\s+alerts?|alerts?\s+feed)\b/i },
    { key: 'clients', re: /\b(clients?\s+directory|clients?\s+table|monthly\s+fee|active\s+clients?)\b/i },
    { key: 'overview', re: /\b(net\s+earnings|executive\s+overview|clients?\s*&?\s*earnings)\b/i },
  ];

  function inferGuideTarget(prompt, reply) {
    var combined = String(prompt || '') + ' ' + String(reply || '');
    // Ignore pure greetings or very short non-dashboard chat
    if (/^\s*(hi|hello|hey|good\s+(morning|afternoon|evening)|thanks|thank\s+you|ok|okay)\b[.!?]*\s*$/i.test(String(prompt || ''))) {
      return null;
    }
    for (var i = 0; i < FALLBACK_PATTERNS.length; i++) {
      if (FALLBACK_PATTERNS[i].re.test(combined)) {
        return FALLBACK_PATTERNS[i].key;
      }
    }
    return null;
  }

  // ------------------------------------------------------------ Spotlight & Pointer Pill Controller
  var guideState = {
    targetEl: null,
    pillEl: null,
    rafId: 0,
    scrollTimer: null,
    boundReposition: null,
  };

  function ensurePillEl() {
    if (guideState.pillEl) return guideState.pillEl;
    var pill = document.createElement('div');
    pill.className = 'cp-guide-pill';
    pill.id = 'cpGuidePill';
    pill.setAttribute('role', 'status');
    pill.innerHTML =
      '<span class="cp-guide-dot" aria-hidden="true"></span>' +
      '<span class="cp-guide-pill-label"></span>' +
      '<button type="button" class="cp-guide-pill-close" aria-label="Dismiss pointer">&times;</button>';
    pill.querySelector('.cp-guide-pill-close').addEventListener('click', function () {
      if (global.btDashboardCompanion && typeof global.btDashboardCompanion.clearGuide === 'function') {
        global.btDashboardCompanion.clearGuide();
      } else {
        clearGuideHighlight();
      }
    });
    document.body.appendChild(pill);
    guideState.pillEl = pill;
    return pill;
  }

  function positionPill() {
    guideState.rafId = 0;
    var el = guideState.targetEl;
    var pill = guideState.pillEl;
    if (!el || !pill || !document.body.contains(el)) return;
    var rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    var navH = 72;
    var pillH = pill.offsetHeight || 34;
    var pillW = pill.offsetWidth || 220;
    var top = rect.top - pillH - 12;
    var isBelow = false;
    if (top < navH) {
      top = Math.max(navH, rect.top + 10);
      isBelow = true;
    }
    var maxTop = Math.max(navH, global.innerHeight - 160);
    if (top > maxTop) top = maxTop;

    var left = Math.max(12, Math.min(rect.left + 8, global.innerWidth - pillW - 12));
    pill.style.top = Math.round(top) + 'px';
    pill.style.left = Math.round(left) + 'px';
    pill.classList.toggle('is-below', isBelow);
  }

  function scheduleReposition() {
    if (guideState.rafId) return;
    guideState.rafId = global.requestAnimationFrame(positionPill);
  }

  function detachGuideListeners() {
    if (guideState.boundReposition) {
      global.removeEventListener('scroll', guideState.boundReposition, true);
      global.removeEventListener('resize', guideState.boundReposition);
      guideState.boundReposition = null;
    }
    if (guideState.rafId) {
      global.cancelAnimationFrame(guideState.rafId);
      guideState.rafId = 0;
    }
  }

  function clearGuideHighlight() {
    clearTimeout(guideState.scrollTimer);
    guideState.scrollTimer = null;
    detachGuideListeners();
    if (guideState.targetEl) {
      guideState.targetEl.classList.remove('cp-guide-target');
      guideState.targetEl = null;
    }
    if (guideState.pillEl) {
      guideState.pillEl.classList.remove('is-visible');
    }
  }

  function navigateAndPoint(rawSectionKey, meta) {
    var key = String(rawSectionKey || '').toLowerCase().trim();
    key = SECTION_ALIASES[key] || key;
    var resolver = SECTION_RESOLVERS[key];
    if (!resolver) return false;

    var spec = resolver();
    if (!spec) return false;

    if (spec.view && !isViewAllowed(spec.view)) {
      return false;
    }

    var switched = false;
    if (spec.view) {
      var currentViewEl = document.getElementById('view-' + spec.view);
      var wasActive = Boolean(currentViewEl && currentViewEl.classList.contains('active') && !currentViewEl.hidden);
      if (!wasActive) {
        if (!switchToView(spec.view)) return false;
        switched = true;
      }
    }

    clearGuideHighlight();

    var focusElement = function () {
      var refreshed = resolver();
      var el = (refreshed && refreshed.el) || spec.el;
      if (!el) return;

      if (spec.expandAudit) {
        var toggleBtn = document.getElementById('btnToggleAuditLog');
        if (toggleBtn && toggleBtn.getAttribute('aria-expanded') === 'false') {
          toggleBtn.click();
        }
      }

      guideState.targetEl = el;
      el.classList.add('cp-guide-target');

      // Scroll target smoothly into the upper viewport above J's floating dock
      var rect = el.getBoundingClientRect();
      var topOffset = 112; // sticky header (64px) + pointer pill clearance
      var targetScrollY = Math.max(0, global.scrollY + rect.top - topOffset);
      var prefersReduced = global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
      global.scrollTo({ top: targetScrollY, behavior: prefersReduced ? 'auto' : 'smooth' });

      var pill = ensurePillEl();
      var helperName = (meta && meta.companionName) || 'J';
      pill.querySelector('.cp-guide-pill-label').textContent = helperName + ' is pointing here · ' + spec.label;
      positionPill();
      pill.classList.add('is-visible');

      guideState.boundReposition = scheduleReposition;
      global.addEventListener('scroll', guideState.boundReposition, true);
      global.addEventListener('resize', guideState.boundReposition);

      // Re-align pill after smooth scroll settles
      guideState.scrollTimer = setTimeout(positionPill, 420);
    };

    if (switched) {
      // Allow view layout and charts/map to become visible before measuring rect
      guideState.scrollTimer = setTimeout(focusElement, 90);
    } else {
      focusElement();
    }

    return true;
  }

  // ------------------------------------------------------------ Live Telemetry Snapshot & Daily History
  var DAILY_BRIEF_PREFIX = 'bt_daily_briefing_v1::';
  var DAILY_HISTORY_KEY = 'bt_daily_metrics_history_v1';

  function getLocalDateKey() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function formatPrettyDate(dateKey) {
    try {
      var parts = String(dateKey || getLocalDateKey()).split('-');
      var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    } catch (e) {
      return dateKey || 'Today';
    }
  }

  function readJsonStorage(key, fallback) {
    try {
      var raw = global.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJsonStorage(key, value) {
    try {
      global.localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* storage blocked */ }
  }

  function recordAndCompareDailyMetrics(report) {
    if (!report || !report.meta) return '';
    var today = report.meta.date || getLocalDateKey();
    var history = readJsonStorage(DAILY_HISTORY_KEY, {});
    if (!history || typeof history !== 'object') history = {};

    var snap = {
      date: today,
      clients: (report.clients && report.clients.counts && report.clients.counts.total) || 0,
      onlineUnits: (report.telemetry && report.telemetry.onlineNow) || 0,
      silentUnits: (report.telemetry && report.telemetry.silentCount) || 0,
      alerts: (report.alerts && report.alerts.total) || 0,
      redAlerts: (report.alerts && report.alerts.red) || 0,
      pendingRequests: (report.ownerOps && report.ownerOps.pendingRequestsCount) || 0,
      overdueInvoices: (report.accounting && report.accounting.invoices && report.accounting.invoices.overdueCount) || 0,
      unpaidInvoices: (report.accounting && report.accounting.invoices && report.accounting.invoices.unpaidCount) || 0,
      netMonthNum: (report.accounting && report.accounting.netMonthNum !== undefined) ? report.accounting.netMonthNum : null,
      peakLoadPct: (report.quotas && report.quotas.peakLoadPct) || 0,
      storageBytes: (report.quotas && report.quotas.storage && report.quotas.storage.bytes) || 0,
    };

    var prevDates = Object.keys(history).filter(function (k) { return k < today; }).sort();
    var prevKey = prevDates.length ? prevDates[prevDates.length - 1] : null;
    var prev = prevKey ? history[prevKey] : null;

    history[today] = snap;
    var allKeys = Object.keys(history).sort();
    while (allKeys.length > 7) {
      delete history[allKeys.shift()];
    }
    writeJsonStorage(DAILY_HISTORY_KEY, history);

    if (!prev) {
      return 'Day-over-Day Baseline: First recorded daily baseline today (' + today + ').';
    }

    var diffs = [];
    if (snap.clients !== prev.clients) diffs.push('clients ' + prev.clients + ' -> ' + snap.clients);
    if (snap.alerts !== prev.alerts) diffs.push('alerts ' + prev.alerts + ' -> ' + snap.alerts);
    if (snap.onlineUnits !== prev.onlineUnits) diffs.push('online units ' + prev.onlineUnits + ' -> ' + snap.onlineUnits);
    if (snap.silentUnits !== prev.silentUnits) diffs.push('silent units ' + prev.silentUnits + ' -> ' + snap.silentUnits);
    if (snap.pendingRequests !== prev.pendingRequests) diffs.push('pending requests ' + prev.pendingRequests + ' -> ' + snap.pendingRequests);
    if (snap.overdueInvoices !== prev.overdueInvoices) diffs.push('overdue invoices ' + prev.overdueInvoices + ' -> ' + snap.overdueInvoices);
    if (snap.netMonthNum !== null && prev.netMonthNum !== null && snap.netMonthNum !== prev.netMonthNum) {
      var netDelta = snap.netMonthNum - prev.netMonthNum;
      diffs.push('monthly net ' + (netDelta >= 0 ? '+' : '') + '₱' + Math.round(netDelta));
    }
    if (Math.abs(snap.peakLoadPct - (prev.peakLoadPct || 0)) >= 1) {
      diffs.push('peak quota load ' + (prev.peakLoadPct || 0) + '% -> ' + snap.peakLoadPct + '%');
    }
    if (!diffs.length) {
      return 'Day-over-Day vs ' + prevKey + ': All core metrics steady since last check.';
    }
    return 'Day-over-Day vs ' + prevKey + ': ' + diffs.join('; ') + '.';
  }

  function readDashboardSnapshotFallback() {
    return {
      view: txt('hero-role-heading', 'Overview'),
      role: txt('sidebarRoleDisplay', 'Owner'),
      allowedViews: getAllowedViews().join(', ') || 'overview',
      month: txt('heroActiveMonthLabel', 'Current Month'),
      rtdbStatus: txt('rtdbLiveLabel', 'Live'),
      planName: txt('rtdbPlanName', 'Spark Plan'),
      planSub: txt('rtdbPlanBillingSub', 'Free tier'),
      connections: txt('usedConnections', '0') + ' ' + txt('capConnections', '/ 100') + ' (' + txt('pctConnections', '0%') + ')',
      storage: txt('usedStorage', '—') + ' ' + txt('capStorage', '/ 1.00 GB') + ' (' + txt('pctStorage', '0%') + ')',
      downloads: txt('usedDownloads', '—') + ' ' + txt('capDownloads', '/ 10.00 GB') + ' (' + txt('pctDownloads', '0%') + ')',
      writes: txt('usedUploads', '—') + ' ' + txt('capUploads', '/ 5.00 GB') + ' (' + txt('pctUploads', '0%') + ')',
      estBill: txt('limitEstCostDisplay', '₱0.00'),
      peakLoad: txt('limitHeadroomDisplay', '0.0%'),
      netEarnings: txt('ownerKpiNetEarnings', '—'),
      clients: txt('ownerKpiClients', '1'),
      clientSplit: txt('ownerKpiClientSplit', '1 Active'),
      unitsOnline: txt('snapUnitsOnline', '0 / 2'),
      alerts: txt('ownerKpiAlerts', '0'),
      alertsSub: txt('ownerKpiAlertsSub', 'Healthy'),
      pendingRequests: txt('pendingRequestsBadge', '0 Pending'),
      workHours: txt('dashQrWorkHoursChip', '05:00 – 21:00'),
      workWindowStatus: txt('workHoursStatusBadge', 'Active Window'),
      accNetMonth: txt('accKpiNetMonth', '—'),
      accNetYtd: txt('accKpiNetYtd', '—'),
      accRevenue: txt('accKpiRevenue', '—'),
      accFirebaseBill: txt('accKpiFirebaseBill', '—'),
      invoices: txt('invoiceSummaryLine', ''),
    };
  }

  function formatContextForAi() {
    if (typeof global.getBusTrackerAiDataReport === 'function') {
      try {
        var r = global.getBusTrackerAiDataReport();
        var m = r.meta;
        var q = r.quotas;
        var lines = [
          'Date: ' + m.dayOfWeek + ', ' + m.date + ' (' + m.timeOfDay + ') | Role: ' + m.role + ' | Current View: ' + m.activeView + ' | Allowed Views: ' + (m.allowedViews || []).join(', ') + ' | Month: ' + m.activeMonth + ' | RTDB: ' + (m.rtdbConnected ? 'Connected' : 'REST Fallback'),
          'Working Hours Privacy: ' + (m.workingHours.enabled ? ('Auto-Stop ON ' + m.workingHours.start + '-' + m.workingHours.end) : 'Auto-Stop OFF') + ' (' + (m.trackingScheduleOpen ? 'Active Tracking Window' : 'Outside Hours Cutoff') + ')',
          'Firebase Plan & Quotas: ' + q.plan + ' Plan | Est. Bill: ' + q.estMonthlyBillPhp + ' | Peak Load: ' + q.peakLoadPct + '% | Conn: ' + q.connections.used + '/' + q.connections.cap + ' (' + q.connections.pct + '%) | Storage: ' + q.storage.usedText + '/' + q.storage.capText + ' (' + q.storage.pct + '%) | Downloads: ' + q.downloads.usedText + '/' + q.downloads.capText + ' (' + q.downloads.pct + '%, ' + q.downloads.projection + ') | Writes: ' + q.writes.usedText + '/' + q.writes.capText + ' (' + q.writes.pct + '%, ' + q.writes.projection + ')',
        ];
        if (q.topNodes && q.topNodes.length) {
          lines.push('Largest RTDB Nodes: ' + q.topNodes.join(', '));
        }

        if (r.alerts) {
          var alertSummary = 'Alerts: ' + r.alerts.total + ' total (' + r.alerts.red + ' critical, ' + r.alerts.amber + ' warning)';
          if (r.alerts.items && r.alerts.items.length) {
            alertSummary += ' -> ' + r.alerts.items.map(function (a) { return '[' + a.severity.toUpperCase() + '] ' + a.title + ': ' + a.detail; }).join(' | ');
          }
          lines.push(alertSummary);
        }

        if (r.clients) {
          var cc = r.clients.counts;
          var clientDetails = (r.clients.list || []).map(function (c) {
            var s = c.name + ' (' + c.status + ', ' + c.unitsContracted + ' units, ' + c.gpsIntervalSec + 's GPS';
            if (c.monthlyFee !== undefined) s += ', fee: ' + c.monthlyFee;
            return s + ')';
          }).join('; ');
          lines.push('Clients: ' + cc.total + ' total (' + cc.active + ' active, ' + cc.trial + ' trial, ' + cc.inactive + ' inactive, ' + cc.newThisMonth + ' new, ' + cc.churnedThisMonth + ' churned)' + (clientDetails ? ' -> ' + clientDetails : ''));
        }

        if (r.telemetry) {
          var t = r.telemetry;
          lines.push('Fleet Telemetry: ' + t.onlineNow + ' online now / ' + t.trackedUnitsCount + ' tracked (' + t.contractedUnitsTotal + ' contracted) | Silent >' + t.silentThresholdMin + 'm: ' + t.silentCount + ' | Daily GPS Data: ' + t.dailyDataText + ' | 30d Est: ' + t.monthlyDataText);
          if (t.onlineUnits && t.onlineUnits.length) lines.push('Online Buses: ' + t.onlineUnits.join(', '));
          if (t.silentUnits && t.silentUnits.length) lines.push('Silent Buses: ' + t.silentUnits.join(', '));
          if (t.intervalWarnings && t.intervalWarnings.length) lines.push('Bandwidth Savings Opportunities: ' + t.intervalWarnings.join('; '));
        }

        if (r.accounting) {
          var a = r.accounting;
          var inv = a.invoices;
          lines.push('Accounting (' + a.month + '): Revenue ' + a.revenueText + ' | Firebase Bill ' + a.firebaseBillText + (a.hasManualFirebaseBill ? ' (actual)' : ' (est)') + ' | Other Expenses ' + a.otherExpensesText + ' (' + a.otherExpensesCount + ' items) | Net Month ' + a.netMonthText + (a.marginPct !== null ? ' (' + a.marginPct + '% margin)' : '') + ' | Operating Net ' + a.operatingNetText + ' | Net YTD ' + a.netYtdText);
          lines.push('Invoices: ' + inv.total + ' total -> Paid ' + inv.paidCount + ' (' + inv.paidTotal + '), Unpaid ' + inv.unpaidCount + ' (' + inv.unpaidTotal + '), Overdue ' + inv.overdueCount + ' (' + inv.overdueTotal + ')' + (inv.overdueList.length ? ' | Overdue: ' + inv.overdueList.join(', ') : '') + (inv.unpaidList.length ? ' | Unpaid: ' + inv.unpaidList.join(', ') : ''));
        }

        if (r.ownerOps) {
          var o = r.ownerOps;
          lines.push('Owner Ops: Pending Corridor Requests: ' + o.pendingRequestsCount + (o.pendingRequests.length ? ' [' + o.pendingRequests.join('; ') + ']' : '') + ' | Driver App Logins/QR: ' + o.assignedDriversCount + '/' + o.contractedUnitsTotal + ' assigned (' + o.unassignedBusSlots + ' unassigned slots) | RBAC Users/Invites: ' + o.rbacConfiguredCount + ' | Audit Events: ' + o.recentAuditCount);
          if (o.recentAudit && o.recentAudit.length) {
            lines.push('Recent Audit Activity: ' + o.recentAudit.map(function (ev) { return ev.category + ' - ' + ev.target + ' (' + ev.change + (ev.when ? ', ' + ev.when : '') + ')'; }).join(' | '));
          }
        }

        var deltaLine = recordAndCompareDailyMetrics(r);
        if (deltaLine) lines.push(deltaLine);

        return lines.join('\n');
      } catch (e) { /* fall back to DOM snapshot */ }
    }

    var s = readDashboardSnapshotFallback();
    return [
      'Current View: ' + s.view + ' | Role: ' + s.role + ' | Allowed Views: ' + s.allowedViews + ' | Month: ' + s.month + ' | RTDB: ' + s.rtdbStatus,
      'Firebase Plan: ' + s.planName + ' (' + s.planSub + ') | Peak Load: ' + s.peakLoad + ' | Est. Bill: ' + s.estBill,
      'Quotas -> Connections: ' + s.connections + ', Storage: ' + s.storage + ', Downloads: ' + s.downloads + ', Writes: ' + s.writes,
      'Fleet & Clients -> Clients: ' + s.clients + ' (' + s.clientSplit + '), Units Live: ' + s.unitsOnline + ', Pending Requests: ' + s.pendingRequests + ', Alerts: ' + s.alerts + ' (' + s.alertsSub + ')',
      'Working Hours: ' + s.workHours + ' (' + s.workWindowStatus + ')',
      'Accounting -> Net Month: ' + s.accNetMonth + ', Net YTD: ' + s.accNetYtd + ', Revenue: ' + s.accRevenue + ', Firebase Bill: ' + s.accFirebaseBill + (s.invoices ? ' | ' + s.invoices : ''),
    ].join('\n');
  }

  // ------------------------------------------------------------ Daily Login Data Analysis & Insights
  var lastBriefCheckedDate = null;
  var dailyBriefInFlight = false;

  function getBriefStorageKey() {
    var report = typeof global.getBusTrackerAiDataReport === 'function' ? global.getBusTrackerAiDataReport() : null;
    var userId = (report && report.meta && (report.meta.userUid || report.meta.userEmail)) || txt('signed-in-user', 'admin');
    var role = (report && report.meta && report.meta.role) || txt('sidebarRoleDisplay', 'owner').toLowerCase();
    return DAILY_BRIEF_PREFIX + userId + '::' + role;
  }

  function triggerDailyBrief(opts) {
    opts = opts || {};
    var companion = global.btDashboardCompanion;
    if (!companion || dailyBriefInFlight) return;

    var today = getLocalDateKey();
    var prettyDate = formatPrettyDate(today);
    var storageKey = getBriefStorageKey();
    lastBriefCheckedDate = today;

    if (!opts.force) {
      var saved = readJsonStorage(storageKey, null);
      if (saved && saved.date === today && saved.text) {
        companion.showSavedBrief({
          title: 'Daily Insights · ' + prettyDate,
          text: saved.text,
        });
        return;
      }
    }

    dailyBriefInFlight = true;
    var report = typeof global.getBusTrackerAiDataReport === 'function' ? global.getBusTrackerAiDataReport() : null;
    var dayLabel = (report && report.meta) ? (report.meta.dayOfWeek + ', ' + report.meta.date + ' (' + report.meta.timeOfDay + ')') : today;
    var promptText = 'Run my daily login data analysis for ' + dayLabel + '. Analyze all live BusTracker console data in the snapshot and share today\'s top operational and financial insights with priority actions.';

    companion.runBrief(promptText, {
      title: 'Daily Insights · ' + prettyDate,
      historyLabel: 'Give me today\'s (' + prettyDate + ') daily dashboard analysis and insights.',
      onDone: function (briefText) {
        dailyBriefInFlight = false;
        if (briefText) {
          writeJsonStorage(storageKey, {
            date: today,
            generatedAt: Date.now(),
            text: briefText,
          });
        }
      },
    });

    // Safety release if stream fails or is aborted early
    setTimeout(function () {
      if (dailyBriefInFlight && !companion.answer) {
        dailyBriefInFlight = false;
      }
    }, 12000);
  }

  function scheduleDailyBriefOnDataReady() {
    var launch = function () {
      setTimeout(function () {
        if (!global.btDashboardCompanion) return;
        // Skip auto-brief if user already started chatting manually
        if (global.btDashboardCompanion.history && global.btDashboardCompanion.history.length > 0) return;
        triggerDailyBrief({ force: false });
      }, 420);
    };

    if (global.btDashboardDataReady) {
      launch();
    } else {
      var fired = false;
      var onReady = function () {
        if (fired) return;
        fired = true;
        global.removeEventListener('bt-dashboard-ready', onReady);
        launch();
      };
      global.addEventListener('bt-dashboard-ready', onReady);
      // Safety fallback in case event fired right before listener attached
      setTimeout(onReady, 2200);
    }

    // Also detect calendar day rollover if user keeps the dashboard tab open overnight
    document.addEventListener('visibilitychange', function () {
      if (document.hidden || !global.btDashboardCompanion) return;
      var today = getLocalDateKey();
      if (lastBriefCheckedDate && lastBriefCheckedDate !== today && !global.btDashboardCompanion.answer) {
        triggerDailyBrief({ force: false });
      }
    });
  }

  function resolveBridgeEndpoint() {
    try {
      var params = new URLSearchParams(global.location.search || '');
      var fromQuery = (params.get('companionApi') || '').trim();
      if (fromQuery) {
        global.localStorage.setItem('bt_companion_endpoint', fromQuery);
        return fromQuery;
      }
      var saved = (global.localStorage.getItem('bt_companion_endpoint') || '').trim();
      if (saved) return saved;
    } catch (e) { /* ignore storage errors */ }
    return DEFAULT_WORKER_API;
  }

  function runDashboardAssetPreloader(companion, onEnterReady) {
    var overlay = document.getElementById('btDashPreloader');
    var bar = document.getElementById('btDashPreloaderBar');
    var sub = document.getElementById('btDashPreloaderSub');
    var countEl = document.getElementById('btDashPreloaderCount');

    if (!overlay) {
      document.body.classList.remove('bt-preloading');
      onEnterReady(false);
      return;
    }

    var isMobile = global.innerWidth <= 768 || /Android|iPhone|iPad|iPod|Mobile/i.test((global.navigator && global.navigator.userAgent) || '');
    var entered = false;
    var readyToEnter = false;
    var buddyPrepared = false;
    var displayedPct = 0;

    // 4 real weighted asset milestones = 100%
    var progress = {
      assets: 0,  // 15%: fonts + logo images
      rtdb: 0,    // 25%: live Firebase RTDB snapshot
      buddy: 0,   // 15%: 3D companion WebGL engine
      voice: 0,   // 45%: Kokoro-82M Fenrir voice model
    };
    var voiceMsg = '';

    function ensureBuddyPrepared() {
      if (buddyPrepared) return;
      buddyPrepared = true;
      try {
        if (companion && typeof companion.prepare === 'function') companion.prepare();
      } catch (e) {}
      setTimeout(function () {
        progress.buddy = 100;
        paint();
      }, 150);
    }

    function computePct() {
      var raw = Math.round(
        progress.assets * 0.15 +
        progress.rtdb * 0.25 +
        progress.buddy * 0.15 +
        progress.voice * 0.45
      );
      if (raw > displayedPct) displayedPct = Math.min(100, raw);
      return displayedPct;
    }

    function pickLabel() {
      if (displayedPct >= 100) return 'All console assets ready.';
      if (progress.rtdb < 100) return 'Syncing live fleet telemetry...';
      if (progress.voice < 100) return voiceMsg || 'Loading Fenrir voice...';
      if (progress.buddy < 100) return 'Preparing 3D companion J...';
      return 'Finalizing workspace...';
    }

    function finishEnter(fromGesture) {
      if (entered) return;
      entered = true;
      overlay.removeEventListener('touchend', onOverlayTap);
      overlay.removeEventListener('click', onOverlayTap);
      if (fromGesture && companion && typeof companion.unlockAudio === 'function') {
        companion.unlockAudio();
      }
      overlay.classList.add('is-hidden');
      document.body.classList.remove('bt-preloading');
      onEnterReady(Boolean(fromGesture));
    }

    function paint() {
      var pct = computePct();
      if (bar) bar.style.width = pct + '%';
      if (countEl) countEl.textContent = pct + '%';
      if (sub) sub.textContent = pickLabel();
      if (pct >= 100 && !readyToEnter) {
        readyToEnter = true;
        overlay.classList.add('is-ready');
        // Always auto-enter seamlessly on both PC and Mobile once all assets reach 100% (no extra tap button)
        setTimeout(function () { finishEnter(false); }, 180);
      }
    }

    // Passive tap unlock if the user happens to touch the screen during loading
    var onOverlayTap = function () {
      if (companion && typeof companion.unlockAudio === 'function') {
        companion.unlockAudio();
      }
    };
    overlay.addEventListener('touchend', onOverlayTap, { passive: true });
    overlay.addEventListener('click', onOverlayTap);

    // 1. Fonts & core images (15%)
    (function loadCoreAssets() {
      var doneCount = 0;
      var total = 2;
      var step = function () {
        doneCount++;
        progress.assets = Math.min(100, Math.round((doneCount / total) * 100));
        paint();
      };
      if (document.fonts && document.fonts.ready) {
        Promise.race([document.fonts.ready, new Promise(function (r) { setTimeout(r, 1800); })]).then(step);
      } else {
        step();
      }
      var logo = document.getElementById('snapAnchorLogo');
      if (!logo || logo.complete) {
        step();
      } else {
        var settled = false;
        var finishImg = function () { if (!settled) { settled = true; step(); } };
        logo.addEventListener('load', finishImg, { once: true });
        logo.addEventListener('error', finishImg, { once: true });
        setTimeout(finishImg, 1800);
      }
    })();

    // 2. Live Firebase RTDB snapshot (25%)
    (function waitRtdb() {
      if (global.btDashboardDataReady) {
        progress.rtdb = 100;
        paint();
        return;
      }
      progress.rtdb = 35;
      paint();
      var done = false;
      var onReady = function () {
        if (done) return;
        done = true;
        global.removeEventListener('bt-dashboard-ready', onReady);
        progress.rtdb = 100;
        paint();
      };
      global.addEventListener('bt-dashboard-ready', onReady);
      setTimeout(onReady, 5500);
    })();

    // 3. On desktop prepare 3D WebGL in parallel; on mobile wait until Fenrir WASM loads to keep peak RAM low
    if (!isMobile) {
      ensureBuddyPrepared();
    }

    // 4. Kokoro-82M Fenrir Voice Engine + Pre-Synthesize Daily Brief Lead inside Preloader (45%)
    (function waitVoice() {
      if (!companion || !companion.voice || typeof companion.onVoiceStatus !== 'function') {
        progress.voice = 100;
        ensureBuddyPrepared();
        paint();
        return;
      }
      var prewarmingBrief = false;
      var finishVoiceMilestone = function () {
        progress.voice = 100;
        ensureBuddyPrepared();
        paint();
      };
      var unsub = companion.onVoiceStatus(function (st) {
        if (!st) return;
        if (st.message) voiceMsg = st.message;
        if (st.state === 'error' || st.state === 'disabled') {
          if (unsub) { unsub(); unsub = null; }
          finishVoiceMilestone();
          return;
        }
        if (st.state === 'ready') {
          if (unsub) { unsub(); unsub = null; }
          if (prewarmingBrief) return;
          prewarmingBrief = true;
          // Pre-synthesize the opening chunk of today's saved Daily Brief inside the preloader so J talks in 0ms on entry
          var today = getLocalDateKey();
          var saved = readJsonStorage(getBriefStorageKey(), null);
          var leadText = (saved && saved.date === today && saved.text) ? saved.text : '';
          if (leadText && typeof companion.preloadSpeech === 'function') {
            voiceMsg = 'Preparing J voice briefing...';
            progress.voice = 97;
            paint();
            Promise.race([
              companion.preloadSpeech(leadText, { maxChunks: 2 }),
              new Promise(function (r) { setTimeout(r, 4500); }),
            ]).then(finishVoiceMilestone, finishVoiceMilestone);
          } else {
            finishVoiceMilestone();
          }
          return;
        }
        if (typeof st.progress === 'number') {
          progress.voice = Math.max(progress.voice, Math.min(96, st.progress));
          paint();
        }
      });
      // Safety ceiling for ultra-slow mobile connections so the preloader never traps the user
      setTimeout(function () {
        if (progress.voice < 100) {
          if (unsub) { unsub(); unsub = null; }
          finishVoiceMilestone();
        }
      }, 60000);
    })();

    paint();
  }

  function mountCompanion() {
    if (global.btDashboardCompanion) return;
    var hostEl = document.getElementById('ai-chat');
    if (!hostEl || !global.CompanionChat) return;

    var companion = global.CompanionChat.create(hostEl, {
      endpoint: resolveBridgeEndpoint(),
      name: 'J',
      look: 'toon',
      voice: true,
      guide: true,
      autoOpen: false,
      deferStart: true,
      voiceRate: 1.0,
      voicePitch: 1.0,
      placeholder: 'Ask J about fleet, earnings, or quotas...',
      contextProvider: formatContextForAi,
      onGuide: navigateAndPoint,
      onClearGuide: clearGuideHighlight,
      inferGuideTarget: inferGuideTarget,
      onRequestBrief: function (opts) {
        dailyBriefInFlight = false;
        triggerDailyBrief(opts || { force: true });
      },
    });
    global.btDashboardCompanion = companion;

    // Wait for ALL assets (fonts, images, RTDB data, J 3D, and Kokoro Fenrir voice) before starting J
    runDashboardAssetPreloader(companion, function () {
      if (companion && !companion._dead) {
        companion.open({ greet: true });
      }
      scheduleDailyBriefOnDataReady();
    });
  }

  function waitForAuthAndMount() {
    if (document.documentElement.classList.contains('auth-verified')) {
      mountCompanion();
      return;
    }
    if (typeof MutationObserver !== 'undefined') {
      var obs = new MutationObserver(function () {
        if (document.documentElement.classList.contains('auth-verified')) {
          obs.disconnect();
          mountCompanion();
        }
      });
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    } else {
      mountCompanion();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', waitForAuthAndMount);
  } else {
    waitForAuthAndMount();
  }
})(window);
