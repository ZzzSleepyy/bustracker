(function () {
  "use strict";

  const RTDB_BASE = "https://bustracker-ade78-default-rtdb.asia-southeast1.firebasedatabase.app";
  const TICKETING_NODE = `${RTDB_BASE}/miraclesTicketing/buses`;
  const FLEET_REST_URL = `${RTDB_BASE}/buses.json`;
  const STORAGE_KEY = "bt_miracles_pos_v1";
  const MIRACLES_CLIENT_ID = "miracles-uv-express";
  const DEFAULT_ROUTE = "Calaca \u21c4 Lipa City";
  const FARE_PRESETS = [15, 20, 25, 30, 40, 50];
  const DISCOUNT_RATE = 0.2;

  const DEFAULT_BUSES = [
    { id: "bus_01", busNumber: "Bus 1", plateNumber: "NBD-4821", routeName: DEFAULT_ROUTE },
    { id: "bus_02", busNumber: "Bus 2", plateNumber: "NBC-9102", routeName: DEFAULT_ROUTE },
    { id: "bus_03", busNumber: "Bus 3", plateNumber: "NAA-3310", routeName: DEFAULT_ROUTE },
    { id: "bus_04", busNumber: "Bus 4", plateNumber: "NBZ-7714", routeName: DEFAULT_ROUTE }
  ];

  let fleetRoster = DEFAULT_BUSES.map((b) => ({ ...b }));
  let store = loadStore();
  let fareMode = "regular";
  let isFlushingQueue = false;
  let pendingVoidKey = null;
  let pendingVoidTimer = null;
  let feedbackTimer = null;
  let flashTimer = null;

  const el = {
    activeRouteLabel: document.getElementById("activeRouteLabel"),
    busRosterGrid: document.getElementById("busRosterGrid"),
    birStrip: document.getElementById("birStrip"),
    activeBusTag: document.getElementById("activeBusTag"),
    nextBirSerial: document.getElementById("nextBirSerial"),
    btnEditSerial: document.getElementById("btnEditSerial"),
    issueFeedback: document.getElementById("issueFeedback"),
    issueFeedbackText: document.getElementById("issueFeedbackText"),
    btnFareRegular: document.getElementById("btnFareRegular"),
    btnFareDiscount: document.getElementById("btnFareDiscount"),
    fareGrid: document.getElementById("fareGrid"),
    logsMeta: document.getElementById("logsMeta"),
    logsList: document.getElementById("logsList"),
    todayTotalAmount: document.getElementById("todayTotalAmount"),
    todayTotalPax: document.getElementById("todayTotalPax"),
    todaySplitMeta: document.getElementById("todaySplitMeta"),
    serialModal: document.getElementById("serialModal"),
    serialModalBusNote: document.getElementById("serialModalBusNote"),
    serialForm: document.getElementById("serialForm"),
    serialInput: document.getElementById("serialInput"),
    serialError: document.getElementById("serialError")
  };

  function formatSerial(num) {
    const safe = Math.max(1, Math.min(9999999, Math.floor(Number(num) || 1)));
    return "#" + String(safe).padStart(6, "0");
  }

  function formatPeso(amount) {
    const safe = Math.round(Number(amount) || 0);
    return "\u20B1" + safe.toLocaleString("en-PH");
  }

  function formatClock(ts) {
    const d = new Date(Number(ts) || Date.now());
    return d.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    });
  }

  function normalizeBusLabel(rawName, busId) {
    const cleaned = String(rawName || "").trim();
    if (/^bus\s*0*(\d+)$/i.test(cleaned)) {
      const m = cleaned.match(/^bus\s*0*(\d+)$/i);
      return `Bus ${Number(m[1])}`;
    }
    if (cleaned) return cleaned;
    const idMatch = String(busId || "").match(/(\d+)$/);
    return idMatch ? `Bus ${Number(idMatch[1])}` : "Bus";
  }

  function formatBusLabel(bus) {
    if (!bus) return "Bus 1 \u2014 NBD-4821";
    const num = normalizeBusLabel(bus.busNumber, bus.id);
    const plate = String(bus.plateNumber || "").trim();
    return plate ? `${num} \u2014 ${plate}` : num;
  }

  function getTodayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `day_${y}${m}${day}`;
  }

  function createDefaultBusState(bus) {
    return {
      busId: bus.id,
      busNumber: normalizeBusLabel(bus.busNumber, bus.id),
      plateNumber: bus.plateNumber || "",
      nextTicketNo: 1,
      shiftId: getTodayKey(),
      shiftStartedAt: Date.now(),
      shiftStatus: "active",
      tickets: {},
      updatedAt: 0
    };
  }

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return {
            selectedBusId: typeof parsed.selectedBusId === "string" ? parsed.selectedBusId : "bus_01",
            buses: parsed.buses && typeof parsed.buses === "object" ? parsed.buses : {},
            queue: Array.isArray(parsed.queue) ? parsed.queue : []
          };
        }
      }
    } catch (_) {
    }
    return {
      selectedBusId: "bus_01",
      buses: {},
      queue: []
    };
  }

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (_) {
    }
  }

  function getBusInfo(busId) {
    return fleetRoster.find((b) => b.id === busId) || fleetRoster[0];
  }

  function getBusState(busId) {
    const info = getBusInfo(busId);
    if (!store.buses[info.id]) {
      store.buses[info.id] = createDefaultBusState(info);
      saveStore();
    } else {
      const st = store.buses[info.id];
      st.busId = info.id;
      st.busNumber = normalizeBusLabel(info.busNumber, info.id);
      st.plateNumber = info.plateNumber || st.plateNumber || "";
      if (!st.tickets || typeof st.tickets !== "object") st.tickets = {};
      if (!st.shiftId) st.shiftId = getTodayKey();
      if (!Number.isFinite(Number(st.nextTicketNo)) || Number(st.nextTicketNo) < 1) {
        st.nextTicketNo = 1;
      }
    }
    return store.buses[info.id];
  }

  function computeBusMetrics(busState) {
    const list = Object.entries(busState.tickets || {})
      .map(([key, item]) => ({ key, ...item }))
      .filter((t) => t && t.shiftId === busState.shiftId)
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0) || (b.ticketNo || 0) - (a.ticketNo || 0));

    let todayTotal = 0;
    let todayPax = 0;
    let regularPax = 0;
    let discountPax = 0;
    let voidCount = 0;

    for (const t of list) {
      if (t.voided) {
        voidCount += 1;
        continue;
      }
      todayTotal += Number(t.amount) || 0;
      todayPax += 1;
      if (t.fareType === "discount") {
        discountPax += 1;
      } else {
        regularPax += 1;
      }
    }

    return {
      list,
      todayTotal,
      todayPax,
      regularPax,
      discountPax,
      voidCount
    };
  }

  function computeEffectiveFare(baseFare) {
    const base = Number(baseFare) || 0;
    return fareMode === "discount" ? Math.round(base * (1 - DISCOUNT_RATE)) : base;
  }

  function buildBusMetaPayload(busState) {
    const m = computeBusMetrics(busState);
    return {
      busNumber: busState.busNumber,
      plateNumber: busState.plateNumber,
      nextTicketNo: Number(busState.nextTicketNo) || 1,
      shiftId: busState.shiftId,
      shiftStartedAt: Number(busState.shiftStartedAt) || Date.now(),
      shiftStatus: "active",
      todayTotal: m.todayTotal,
      todayPax: m.todayPax,
      regularPax: m.regularPax,
      discountPax: m.discountPax,
      voidCount: m.voidCount,
      updatedAt: Number(busState.updatedAt) || Date.now()
    };
  }

  function enqueueSyncJob(job) {
    if (job.kind === "busMeta") {
      store.queue = store.queue.filter((q) => !(q.kind === "busMeta" && q.busId === job.busId));
    }
    store.queue.push(job);
    saveStore();
    flushQueue();
  }

  async function executeSyncJob(job) {
    const busId = encodeURIComponent(job.busId);
    if (job.kind === "ticket") {
      const ticketKey = encodeURIComponent(job.ticketKey);
      const res = await fetch(`${TICKETING_NODE}/${busId}/tickets/${ticketKey}.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(job.payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return;
    }

    if (job.kind === "busMeta") {
      const res = await fetch(`${TICKETING_NODE}/${busId}.json`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(job.payload)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    }
  }

  async function flushQueue() {
    if (isFlushingQueue || !navigator.onLine || store.queue.length === 0) return;

    isFlushingQueue = true;
    try {
      while (store.queue.length > 0) {
        const nextJob = store.queue[0];
        await executeSyncJob(nextJob);
        store.queue.shift();
        saveStore();
      }
    } catch (_) {
    } finally {
      isFlushingQueue = false;
    }
  }

  async function fetchBusStateFromCloud(busId) {
    if (!navigator.onLine) return;
    if (store.queue.some((q) => q.busId === busId)) {
      flushQueue();
      return;
    }

    try {
      const res = await fetch(`${TICKETING_NODE}/${encodeURIComponent(busId)}.json`, {
        cache: "no-store"
      });
      if (!res.ok) return;
      const remote = await res.json();
      if (!remote || typeof remote !== "object") return;

      const local = getBusState(busId);
      const remoteUpdated = Number(remote.updatedAt) || 0;
      const localUpdated = Number(local.updatedAt) || 0;

      if (remoteUpdated >= localUpdated) {
        local.nextTicketNo = Math.max(1, Number(remote.nextTicketNo) || local.nextTicketNo || 1);
        local.shiftId = typeof remote.shiftId === "string" && remote.shiftId ? remote.shiftId : local.shiftId;
        local.shiftStartedAt = Number(remote.shiftStartedAt) || local.shiftStartedAt || Date.now();
        local.tickets = remote.tickets && typeof remote.tickets === "object" ? remote.tickets : {};
        local.updatedAt = remoteUpdated;
        saveStore();
        if (store.selectedBusId === busId) {
          renderAll();
        }
      }
    } catch (_) {
    }
  }

  async function fetchLiveMiraclesRoster() {
    if (!navigator.onLine) return;
    try {
      const res = await fetch(FLEET_REST_URL, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || typeof data !== "object") return;

      const byId = new Map();
      for (const b of DEFAULT_BUSES) {
        byId.set(b.id, { ...b });
      }

      for (const [busId, bus] of Object.entries(data)) {
        if (!bus || typeof bus !== "object") continue;
        const isMiracles =
          bus.clientId === MIRACLES_CLIENT_ID ||
          busId.startsWith(`${MIRACLES_CLIENT_ID}__`) ||
          byId.has(busId);
        if (!isMiracles) continue;

        const existing = byId.get(busId);
        byId.set(busId, {
          id: busId,
          busNumber: normalizeBusLabel(bus.busNumber || (existing && existing.busNumber), busId),
          plateNumber: String(bus.plateNumber || (existing && existing.plateNumber) || "").trim(),
          routeName: String(bus.routeName || (existing && existing.routeName) || DEFAULT_ROUTE).trim()
        });
      }

      fleetRoster = Array.from(byId.values()).sort((a, b) => {
        const na = Number((a.busNumber.match(/\d+/) || [999])[0]);
        const nb = Number((b.busNumber.match(/\d+/) || [999])[0]);
        if (na !== nb) return na - nb;
        return a.id.localeCompare(b.id);
      });

      renderBusRoster();
      renderHeaderMeta();
    } catch (_) {
    }
  }

  function renderBusRoster() {
    const exists = fleetRoster.some((b) => b.id === store.selectedBusId);
    if (!exists) store.selectedBusId = fleetRoster[0].id;

    const frag = document.createDocumentFragment();
    for (const bus of fleetRoster) {
      const isSelected = bus.id === store.selectedBusId;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "bus-unit-pill" + (isSelected ? " is-selected" : "");
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", String(isSelected));
      btn.setAttribute("data-bus-id", bus.id);

      const numSpan = document.createElement("span");
      numSpan.className = "bus-unit-num";
      numSpan.textContent = normalizeBusLabel(bus.busNumber, bus.id);

      const plateSpan = document.createElement("span");
      plateSpan.className = "bus-unit-plate";
      plateSpan.textContent = bus.plateNumber || "\u2014";

      btn.append(numSpan, plateSpan);
      frag.appendChild(btn);
    }

    el.busRosterGrid.innerHTML = "";
    el.busRosterGrid.appendChild(frag);
  }

  function renderHeaderMeta() {
    const busInfo = getBusInfo(store.selectedBusId);
    const busState = getBusState(store.selectedBusId);
    const busNum = normalizeBusLabel(busInfo.busNumber, busInfo.id).toUpperCase();
    const plate = String(busInfo.plateNumber || "").trim();

    el.activeRouteLabel.textContent = busInfo.routeName || DEFAULT_ROUTE;
    el.activeBusTag.textContent = plate ? `${busNum} \u00B7 ${plate}` : busNum;
    el.nextBirSerial.textContent = formatSerial(busState.nextTicketNo);
  }

  function renderFarePad() {
    const isDisc = fareMode === "discount";
    el.btnFareRegular.classList.toggle("is-active", !isDisc);
    el.btnFareRegular.setAttribute("aria-checked", String(!isDisc));
    el.btnFareDiscount.classList.toggle("is-active", isDisc);
    el.btnFareDiscount.setAttribute("aria-checked", String(isDisc));
    el.fareGrid.classList.toggle("is-discount", isDisc);

    const tiles = el.fareGrid.querySelectorAll(".fare-tile");
    tiles.forEach((tile, idx) => {
      const base = Number(tile.getAttribute("data-base-fare")) || FARE_PRESETS[idx] || 15;
      const effective = computeEffectiveFare(base);
      const amountEl = tile.querySelector(".fare-tile-amount");
      const subEl = tile.querySelector(".fare-tile-sub");

      if (amountEl) amountEl.textContent = formatPeso(effective);
      if (subEl) {
        subEl.hidden = !isDisc;
        subEl.textContent = `Base ${formatPeso(base)} \u00B7 -20%`;
      }
      tile.setAttribute(
        "aria-label",
        isDisc
          ? `Issue 20 percent discounted ticket ${formatPeso(effective)} from ${formatPeso(base)}`
          : `Issue regular ticket ${formatPeso(effective)}`
      );
    });
  }

  function renderLogsAndTotals() {
    const busState = getBusState(store.selectedBusId);
    const metrics = computeBusMetrics(busState);

    el.todayTotalAmount.textContent = formatPeso(metrics.todayTotal);
    el.todayTotalPax.textContent = `${metrics.todayPax} Pax`;
    el.todaySplitMeta.textContent = `Reg ${metrics.regularPax} \u00B7 Disc ${metrics.discountPax}`;

    el.logsMeta.textContent =
      metrics.voidCount > 0
        ? `${metrics.todayPax} valid \u00B7 ${metrics.voidCount} void`
        : `${metrics.list.length} issued`;

    el.logsList.innerHTML = "";

    if (metrics.list.length === 0) {
      const empty = document.createElement("div");
      empty.className = "logs-empty";
      empty.textContent = "No tickets issued yet \u2014 tap a fare above.";
      el.logsList.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    const visible = metrics.list.slice(0, 40);

    for (const ticket of visible) {
      const row = document.createElement("div");
      row.className = "log-row" + (ticket.voided ? " is-voided" : "");
      row.setAttribute("role", "listitem");

      const info = document.createElement("div");
      info.className = "log-info";

      const serialSpan = document.createElement("span");
      serialSpan.className = "log-serial";
      serialSpan.textContent = ticket.serial || formatSerial(ticket.ticketNo);

      const sep1 = document.createElement("span");
      sep1.className = "log-sep";
      sep1.textContent = "/";

      const classSpan = document.createElement("span");
      classSpan.className = "log-class" + (ticket.fareType === "discount" ? " is-discount" : "");
      classSpan.textContent = ticket.fareType === "discount" ? "20% Disc" : "Regular";

      const sep2 = document.createElement("span");
      sep2.className = "log-sep";
      sep2.textContent = "/";

      const amtSpan = document.createElement("span");
      amtSpan.className = "log-amount";
      amtSpan.textContent = formatPeso(ticket.amount);

      const sep3 = document.createElement("span");
      sep3.className = "log-sep";
      sep3.textContent = "/";

      const timeSpan = document.createElement("span");
      timeSpan.className = "log-time";
      timeSpan.textContent = formatClock(ticket.timestamp);

      info.append(serialSpan, sep1, classSpan, sep2, amtSpan, sep3, timeSpan);
      row.appendChild(info);

      if (ticket.voided) {
        const voidTag = document.createElement("span");
        voidTag.className = "log-voided-tag";
        voidTag.textContent = "VOIDED";
        row.appendChild(voidTag);
      } else {
        const voidBtn = document.createElement("button");
        voidBtn.type = "button";
        const isConfirming = pendingVoidKey === ticket.key;
        voidBtn.className = "btn-void" + (isConfirming ? " is-confirming" : "");
        voidBtn.setAttribute("data-void-key", ticket.key);
        voidBtn.textContent = isConfirming ? "Confirm?" : "Void";
        voidBtn.setAttribute(
          "aria-label",
          isConfirming ? `Confirm void ticket ${ticket.serial}` : `Void ticket ${ticket.serial}`
        );
        row.appendChild(voidBtn);
      }

      frag.appendChild(row);
    }

    el.logsList.appendChild(frag);
  }

  function renderAll() {
    renderBusRoster();
    renderHeaderMeta();
    renderFarePad();
    renderLogsAndTotals();
  }

  function showFeedback(message, isVoid) {
    el.issueFeedbackText.textContent = message;
    el.issueFeedback.classList.toggle("is-void", Boolean(isVoid));
    el.issueFeedback.hidden = false;

    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => {
      el.issueFeedback.hidden = true;
    }, 2600);
  }

  function pulseBirStrip() {
    if (!el.birStrip) return;
    el.birStrip.classList.remove("is-flash");
    void el.birStrip.offsetWidth;
    el.birStrip.classList.add("is-flash");
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      el.birStrip.classList.remove("is-flash");
    }, 300);
  }

  function selectBus(busId) {
    if (!busId || busId === store.selectedBusId) return;
    store.selectedBusId = busId;
    pendingVoidKey = null;
    saveStore();
    renderAll();
    fetchBusStateFromCloud(busId);
  }

  function issueTicket(baseFare, triggerTile) {
    const busId = store.selectedBusId;
    const busState = getBusState(busId);
    const now = Date.now();
    const ticketNo = Math.max(1, Math.floor(Number(busState.nextTicketNo) || 1));
    const serial = formatSerial(ticketNo);
    const amount = computeEffectiveFare(baseFare);
    const ticketKey = `t_${ticketNo}_${now.toString(36)}`;

    const ticketPayload = {
      ticketNo,
      serial,
      fareType: fareMode,
      baseAmount: Number(baseFare),
      amount,
      timestamp: now,
      voided: false,
      voidedAt: 0,
      shiftId: busState.shiftId
    };

    busState.tickets[ticketKey] = ticketPayload;
    busState.nextTicketNo = ticketNo + 1;
    busState.updatedAt = now;
    pendingVoidKey = null;
    saveStore();

    if (triggerTile) {
      triggerTile.classList.add("is-tapped");
      setTimeout(() => triggerTile.classList.remove("is-tapped"), 130);
    }
    if (typeof navigator.vibrate === "function") {
      try {
        navigator.vibrate(14);
      } catch (_) {}
    }

    renderHeaderMeta();
    renderLogsAndTotals();
    pulseBirStrip();
    showFeedback(
      `Issued ${serial} \u00B7 ${fareMode === "discount" ? "20% Disc" : "Regular"} ${formatPeso(amount)}`,
      false
    );

    enqueueSyncJob({
      kind: "ticket",
      busId,
      ticketKey,
      payload: ticketPayload
    });
    enqueueSyncJob({
      kind: "busMeta",
      busId,
      payload: buildBusMetaPayload(busState)
    });
  }

  function handleVoidClick(ticketKey) {
    const busId = store.selectedBusId;
    const busState = getBusState(busId);
    const ticket = busState.tickets && busState.tickets[ticketKey];
    if (!ticket || ticket.voided) return;

    if (pendingVoidKey !== ticketKey) {
      pendingVoidKey = ticketKey;
      renderLogsAndTotals();
      if (pendingVoidTimer) clearTimeout(pendingVoidTimer);
      pendingVoidTimer = setTimeout(() => {
        if (pendingVoidKey === ticketKey) {
          pendingVoidKey = null;
          renderLogsAndTotals();
        }
      }, 3200);
      return;
    }

    if (pendingVoidTimer) clearTimeout(pendingVoidTimer);
    pendingVoidKey = null;

    const now = Date.now();
    ticket.voided = true;
    ticket.voidedAt = now;
    busState.updatedAt = now;
    saveStore();

    renderLogsAndTotals();
    showFeedback(`Voided ${ticket.serial} (${formatPeso(ticket.amount)})`, true);

    enqueueSyncJob({
      kind: "ticket",
      busId,
      ticketKey,
      payload: { ...ticket }
    });
    enqueueSyncJob({
      kind: "busMeta",
      busId,
      payload: buildBusMetaPayload(busState)
    });
  }

  function openSerialModal() {
    const busInfo = getBusInfo(store.selectedBusId);
    const busState = getBusState(store.selectedBusId);
    el.serialModalBusNote.textContent = `Applies to ${formatBusLabel(busInfo)} only.`;
    el.serialInput.value = String(busState.nextTicketNo || 1);
    el.serialError.hidden = true;
    el.serialModal.hidden = false;
    setTimeout(() => {
      el.serialInput.focus();
      el.serialInput.select();
    }, 30);
  }

  function saveSerialFromModal(evt) {
    evt.preventDefault();
    const raw = Number(el.serialInput.value);
    if (!Number.isInteger(raw) || raw < 1 || raw > 9999999) {
      el.serialError.textContent = "Enter a whole number between 1 and 9,999,999.";
      el.serialError.hidden = false;
      return;
    }

    const busId = store.selectedBusId;
    const busState = getBusState(busId);
    busState.nextTicketNo = raw;
    busState.updatedAt = Date.now();
    saveStore();

    el.serialModal.hidden = true;
    renderHeaderMeta();
    pulseBirStrip();
    showFeedback(`Next BIR ticket set to ${formatSerial(raw)}`, false);

    enqueueSyncJob({
      kind: "busMeta",
      busId,
      payload: buildBusMetaPayload(busState)
    });
  }

  function bindEvents() {
    el.busRosterGrid.addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-bus-id]");
      if (!btn) return;
      selectBus(btn.getAttribute("data-bus-id"));
    });

    el.btnFareRegular.addEventListener("click", () => {
      fareMode = "regular";
      renderFarePad();
    });

    el.btnFareDiscount.addEventListener("click", () => {
      fareMode = "discount";
      renderFarePad();
    });

    el.fareGrid.addEventListener("click", (evt) => {
      const tile = evt.target.closest(".fare-tile");
      if (!tile) return;
      const baseFare = Number(tile.getAttribute("data-base-fare"));
      if (!Number.isFinite(baseFare) || baseFare <= 0) return;
      issueTicket(baseFare, tile);
    });

    el.logsList.addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-void-key]");
      if (!btn) return;
      const key = btn.getAttribute("data-void-key");
      if (key) handleVoidClick(key);
    });

    el.btnEditSerial.addEventListener("click", openSerialModal);
    el.serialForm.addEventListener("submit", saveSerialFromModal);

    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-close-modal");
        const modal = id && document.getElementById(id);
        if (modal) modal.hidden = true;
      });
    });

    el.serialModal.addEventListener("click", (evt) => {
      if (evt.target === el.serialModal) el.serialModal.hidden = true;
    });

    document.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape") el.serialModal.hidden = true;
    });

    window.addEventListener("online", () => {
      flushQueue();
      fetchBusStateFromCloud(store.selectedBusId);
    });

    setInterval(() => {
      if (!navigator.onLine) return;
      if (store.queue.length > 0) {
        flushQueue();
      } else if (!document.hidden) {
        fetchBusStateFromCloud(store.selectedBusId);
      }
    }, 15000);
  }

  function init() {
    renderAll();
    bindEvents();
    fetchLiveMiraclesRoster();
    if (store.queue.length > 0) flushQueue();
    fetchBusStateFromCloud(store.selectedBusId);
  }

  init();
})();
