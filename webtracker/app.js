// ==========================================================================
// BusTracker WebTracker — Passenger View Logic (app.js)
// 100% Free Open-Source Vector Map Engine: MapLibre GL JS + OpenFreeMap
// Zero API Keys · Clean Open Street Tiles · Automatic User Location Centering
// 5-Second HTTP REST Polling + Visibility Auto-Pause + Local Sync Channel
// ==========================================================================

let map;
let busMarkers = {};
let userLocationMarker = null;
let userCoords = null;
let currentStyle = 'liberty'; // 'liberty' (vibrant full-color transit map) or 'bright' (high-contrast streets)
let selectedBusId = null;
let lastUpdateTimestamp = Date.now();
let pollInterval = null;
let timerInterval = null;
let isTabActive = true;
let isMapLoaded = false;
let pendingFleetData = null;
let hasAutoCenteredBus = false;
let hasUserMovedMap = false;
let currentFleetCache = {};
let isDrawerClickBound = false;
let busTrackState = {};
let latestOnlineCount = 0;

function updatePeekTriggerLabel() {
    const badge = document.getElementById('activeFleetBadge');
    const drawer = document.getElementById('passengerDrawer');
    if (!badge) return;
    const isOpen = Boolean(drawer && drawer.classList.contains('is-open'));
    if (isAfterHoursPause) {
        badge.textContent = 'After hours';
        return;
    }
    if (isOpen) {
        badge.textContent = `Live buses (${latestOnlineCount})`;
    } else {
        badge.textContent = `${latestOnlineCount} ${latestOnlineCount === 1 ? 'bus' : 'buses'}`;
    }
}
const urlClientFilter = (typeof window !== 'undefined')
    ? (new URLSearchParams(window.location.search).get('client') || '').trim()
    : '';

function parseBusCoords(bus) {
    return btParseBusCoords(bus);
}

function setSelectedBusPill(busId) {
    document.querySelectorAll('.drawer-bus-pill[data-bus-id]').forEach((el) => {
        el.classList.toggle('selected', Boolean(busId) && el.dataset.busId === busId);
    });
}

function focusCoordsList(coordsList, duration = 1200) {
    if (!map || !Array.isArray(coordsList) || coordsList.length === 0) return;
    if (coordsList.length === 1) {
        map.flyTo({
            center: coordsList[0],
            zoom: 15.5,
            padding: getResponsiveMapPadding(),
            duration
        });
        return;
    }
    const bounds = coordsList.reduce(
        (b, coord) => b.extend(coord),
        new maplibregl.LngLatBounds(coordsList[0], coordsList[0])
    );
    map.fitBounds(bounds, {
        padding: getResponsiveMapPadding(),
        maxZoom: 15.5,
        duration
    });
}

function escHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getResponsiveMapPadding() {
    const drawer = document.getElementById('passengerDrawer');
    const drawerH = drawer ? drawer.offsetHeight : 140;
    if (window.innerWidth <= 768) {
        return { top: 76, right: 24, bottom: drawerH + 24, left: 24 };
    }
    return { top: 88, right: 64, bottom: Math.max(88, Math.round(drawerH * 0.55)), left: 64 };
}

// 1. Initialize MapLibre GL JS Map with Free OpenFreeMap Vector Tiles
function initMap() {
    map = new maplibregl.Map({
        container: 'map',
        style: MAP_STYLES[currentStyle],
        center: ROUTE_CENTER_LNG_LAT,
        zoom: DEFAULT_ZOOM,
        pitch: 0,
        bearing: 0,
        attributionControl: false
    });

    // Clean MapLibre Controls
    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');

    map.on('load', () => {
        isMapLoaded = true;

        // CENTER MAP DIRECTLY ON USER'S CURRENT LOCATION ON OPEN
        locateAndCenterUser(true);

        // Process any queued fleet updates
        if (pendingFleetData) {
            updateFleetMarkers(pendingFleetData);
            pendingFleetData = null;
        } else {
            // Check localStorage immediately on load
            readLocalAndSync();
        }
    });

    // Unselect bus and free camera immediately if user drags or pans the map manually
    map.on('dragstart', () => {
        hasUserMovedMap = true;
        selectedBusId = null;
        setSelectedBusPill(null);
    });

    map.on('zoomstart', (evt) => {
        if (evt && evt.originalEvent) {
            hasUserMovedMap = true;
        }
    });

    map.on('styledata', () => {
        // Re-render user marker if map style changes
        if (userCoords && userLocationMarker) {
            userLocationMarker.setLngLat(userCoords);
        }
    });
}

// 2. Automatically locate and center map on user's physical GPS location
let hereLabelFadeTimeout = null;
let hereLabelRemoveTimeout = null;
let userGeoWatchId = null;
let userGeoSettleTimer = null;

function scheduleHereLabelFade(markerEl) {
    if (hereLabelFadeTimeout) clearTimeout(hereLabelFadeTimeout);
    if (hereLabelRemoveTimeout) clearTimeout(hereLabelRemoveTimeout);
    if (!markerEl) return;

    const labelEl = markerEl.querySelector('.bt-here-label');
    if (!labelEl) return;
    labelEl.classList.remove('is-fading');

    hereLabelFadeTimeout = setTimeout(() => {
        const currentLabel = markerEl.querySelector('.bt-here-label');
        if (!currentLabel) return;
        currentLabel.classList.add('is-fading');
        hereLabelRemoveTimeout = setTimeout(() => {
            if (currentLabel.parentNode) currentLabel.remove();
        }, 650);
    }, 5000);
}

function stopUserGeoWatch() {
    if (userGeoWatchId != null && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(userGeoWatchId);
    }
    userGeoWatchId = null;
    if (userGeoSettleTimer) {
        clearTimeout(userGeoSettleTimer);
        userGeoSettleTimer = null;
    }
}

function applyUserLocationResult(pos, isInitial) {
    const userLngLat = [pos.coords.longitude, pos.coords.latitude];
    const accM = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;
    userCoords = userLngLat;

    const accNote = accM != null ? `Accuracy: ±${accM}m · Buses update every 5s.` : 'Nearby active buses update every 5s.';
    const popupHtml = `
        <div style="padding:0.55rem 0.85rem; font-family:var(--font-display); text-align:left;">
            <strong style="color:var(--route-blue); font-size:0.84rem; font-family:var(--font-mono); letter-spacing:0.02em;">YOU ARE HERE</strong>
            <div style="font-size:0.72rem; color:var(--ink-soft); margin-top:0.2rem;">${escHtml(accNote)}</div>
        </div>
    `;

    if (!userLocationMarker) {
        const el = document.createElement('div');
        el.className = 'user-location-marker';
        el.innerHTML = `
            <span class="bt-here-label">You are here</span>
            <div class="user-pulse-ring"></div>
            <div class="user-pulse-core"></div>
        `;

        const popup = new maplibregl.Popup({ offset: 15, closeButton: false }).setHTML(popupHtml);
        userLocationMarker = new maplibregl.Marker({ element: el, anchor: 'center' })
            .setLngLat(userLngLat)
            .setPopup(popup)
            .addTo(map);
        scheduleHereLabelFade(el);
    } else {
        userLocationMarker.setLngLat(userLngLat);
        userLocationMarker.getPopup()?.setHTML(popupHtml);
        const markerEl = userLocationMarker.getElement();
        if (markerEl) {
            if (!isInitial && !markerEl.querySelector('.bt-here-label')) {
                const labelEl = document.createElement('span');
                labelEl.className = 'bt-here-label';
                labelEl.textContent = 'You are here';
                markerEl.prepend(labelEl);
            }
            if (markerEl.querySelector('.bt-here-label')) {
                scheduleHereLabelFade(markerEl);
            }
        }
    }

    const urlParams = new URLSearchParams(window.location.search);
    const busParam = urlParams.get('bus');
    const isLiveBusRequested = busParam && currentFleetCache[busParam] && currentFleetCache[busParam].status !== 'offline';

    if ((!isInitial || (!isLiveBusRequested && !selectedBusId && !hasUserMovedMap)) && map) {
        map.flyTo({
            center: userLngLat,
            zoom: 15.5,
            padding: getResponsiveMapPadding(),
            duration: isInitial ? 1200 : 900
        });
    }
}

function locateAndCenterUser(isInitial = false) {
    if (!('geolocation' in navigator)) {
        console.warn("Geolocation not supported on this browser.");
        return;
    }

    stopUserGeoWatch();
    let bestFix = null;
    let settled = false;
    let triedLowAccuracyFallback = false;

    const commitBestAndStop = () => {
        if (settled) return;
        settled = true;
        stopUserGeoWatch();
        if (bestFix) {
            applyUserLocationResult(bestFix, isInitial);
        }
    };

    const runLowAccuracyFallback = () => {
        if (settled || bestFix || triedLowAccuracyFallback) return;
        triedLowAccuracyFallback = true;
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                if (!settled && !bestFix) {
                    bestFix = pos;
                    applyUserLocationResult(pos, isInitial);
                    commitBestAndStop();
                }
            },
            (fallbackErr) => {
                console.warn("User geolocation fallback notice:", fallbackErr.message);
            },
            { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
        );
    };

    userGeoSettleTimer = setTimeout(() => {
        if (bestFix) {
            commitBestAndStop();
        } else {
            stopUserGeoWatch();
            runLowAccuracyFallback();
        }
    }, 4500);

    userGeoWatchId = navigator.geolocation.watchPosition(
        (pos) => {
            const acc = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 9999;
            if (!bestFix || acc < bestFix.coords.accuracy) {
                bestFix = pos;
                applyUserLocationResult(pos, isInitial);
            }
            if (acc <= 40) {
                commitBestAndStop();
            }
        },
        (err) => {
            if (bestFix) {
                commitBestAndStop();
            } else {
                stopUserGeoWatch();
                if (err && err.code !== 1) {
                    runLowAccuracyFallback();
                }
            }
            console.warn("User geolocation prompt notice:", err.message);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
}

// 3. Create Custom Animated Miracles UV Express Bus DOM Marker
function createBusMarkerElement(bus, busId) {
    const el = document.createElement('div');
    el.className = 'bus-marker-wrapper';
    el.id = `marker-${busId}`;

    const busNum = bus.busNumber || busId;
    const speed = bus.speed !== undefined ? `${bus.speed} km/h` : '0 km/h';

    el.innerHTML = `
        <div class="bus-marker-bubble">
            <img class="bus-marker-icon-img" src="/dashboard/assets/Bus.webp" alt="Bus" width="256" height="129" decoding="async">
        </div>
        <div class="bus-marker-badge">
            ${escHtml(busNum)} · ${escHtml(speed)}
        </div>
    `;

    return el;
}

// Update existing bus DOM marker badge
function updateBusMarkerElement(el, bus) {
    const busNum = bus.busNumber || 'Bus';
    const speed = bus.speed !== undefined ? `${bus.speed} km/h` : '0 km/h';

    const badgeEl = el.querySelector('.bus-marker-badge');
    if (badgeEl) {
        badgeEl.textContent = `${busNum} · ${speed}`;
    }
}

function formatHeadingLabel(degRaw) {
    const deg = ((Math.round(Number(degRaw) || 0) % 360) + 360) % 360;
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const dir = dirs[Math.round(deg / 45) % 8];
    return `${deg}° ${dir}`;
}

// 4. Create Popup HTML
function createPopupContent(busId, bus) {
    const openSeats = (bus.capacity || 18) - (bus.passengers || 0);
    const speed = bus.speed !== undefined ? `${bus.speed} km/h` : '0 km/h';
    const headingStr = formatHeadingLabel(bus.heading);

    return `
        <div class="bus-popup-card">
            <div class="bus-popup-head">
                <div>
                    <span class="bus-popup-title">${escHtml(bus.busNumber || busId)}</span>
                    <div style="font-size:0.72rem; color:var(--route-blue); font-weight:700;">${escHtml(bus.routeName || 'Miracles UV Express')}</div>
                </div>
                <span class="bus-popup-plate">${escHtml(bus.plateNumber || 'N/A')}</span>
            </div>
            <div class="bus-popup-stats">
                <div class="popup-stat-item">
                    <span class="popup-stat-label">Driver</span>
                    <span class="popup-stat-value" style="font-size:0.84rem;">${escHtml(bus.driverName || 'Assigned Driver')}</span>
                </div>
                <div class="popup-stat-item">
                    <span class="popup-stat-label">Speed</span>
                    <span class="popup-stat-value">${escHtml(speed)}</span>
                </div>
                <div class="popup-stat-item">
                    <span class="popup-stat-label">Heading</span>
                    <span class="popup-stat-value" style="color:var(--ink);">${escHtml(headingStr)}</span>
                </div>
                <div class="popup-stat-item">
                    <span class="popup-stat-label">Seats Open</span>
                    <span class="popup-stat-value" style="color:var(--ink);">${openSeats > 0 ? escHtml(openSeats) : 'Full'}</span>
                </div>
            </div>
            <div class="bus-popup-footer">
                <span>Live 5s Ping${bus.accuracy > 0 ? ` · ±${escHtml(Math.round(Number(bus.accuracy)))}m` : ''}</span>
                <button type="button" class="popup-focus-btn" data-bus-id="${escHtml(busId)}" style="background:none; border:none; color:var(--route-blue); font-family:var(--font-mono); font-weight:700; cursor:pointer; padding:0;">
                    Focus &rarr;
                </button>
            </div>
        </div>
    `;
}

// 5. Read local data and sync immediately
function readLocalAndSync() {
    try {
        const localRaw = localStorage.getItem('bt_live_buses');
        if (localRaw) {
            const localData = JSON.parse(localRaw);
            const now = Date.now();
            currentFleetCache = {};
            Object.keys(localData).forEach((id) => {
                const b = localData[id];
                if (b && isBusFreshAndActive(id, b, now)) {
                    currentFleetCache[id] = b;
                }
            });
            if (isMapLoaded) {
                updateFleetMarkers(currentFleetCache);
            }
        }
    } catch (e) {}
}

// 6. HTTP REST Polling: 5-Second Interval + Local Fallback Integration + Working Hours Sync
let workingHoursSchedule = { enabled: false, start: '05:00', end: '19:00' };
let workingHoursByClient = {};
let activeDisplaySchedule = workingHoursSchedule;
let lastScheduleFetchMs = 0;
let isAfterHoursPause = false;

function resolveScheduleForClient(clientId) {
    const cid = String(clientId || '').trim();
    const byC = (cid && workingHoursByClient && workingHoursByClient[cid]) || null;
    if (byC && typeof byC === 'object') {
        return {
            enabled: workingHoursSchedule.enabled !== false && byC.enabled !== false,
            start: (typeof byC.start === 'string' && byC.start.trim()) ? byC.start.trim() : workingHoursSchedule.start,
            end: (typeof byC.end === 'string' && byC.end.trim()) ? byC.end.trim() : workingHoursSchedule.end
        };
    }
    return workingHoursSchedule;
}

function isAnyClientTrackingOpen() {
    if (urlClientFilter) {
        return isWithinWorkingSchedule(resolveScheduleForClient(urlClientFilter));
    }
    if (isWithinWorkingSchedule(workingHoursSchedule)) return true;
    return Object.keys(workingHoursByClient || {}).some((cid) =>
        isWithinWorkingSchedule(resolveScheduleForClient(cid))
    );
}

function formatWorkTime12h(hhmm) {
    if (!hhmm || !hhmm.includes(':')) return hhmm || '';
    const [hStr, mStr] = hhmm.split(':');
    const h = parseInt(hStr, 10) || 0;
    const m = parseInt(mStr, 10) || 0;
    const period = h >= 12 ? 'PM' : 'AM';
    const hour12 = (h % 12 === 0) ? 12 : (h % 12);
    return `${String(hour12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

function isWithinWorkingSchedule(sched) {
    if (!sched || sched.enabled === false) return true;
    const [sH, sM] = (sched.start || '05:00').split(':').map(n => parseInt(n, 10));
    const [eH, eM] = (sched.end || '19:00').split(':').map(n => parseInt(n, 10));
    if (Number.isNaN(sH) || Number.isNaN(eH)) return true;
    const now = new Date();
    const curMin = now.getHours() * 60 + now.getMinutes();
    const startMin = sH * 60 + (Number.isNaN(sM) ? 0 : sM);
    const endMin = eH * 60 + (Number.isNaN(eM) ? 0 : eM);
    if (startMin <= endMin) {
        return curMin >= startMin && curMin <= endMin;
    }
    return curMin >= startMin || curMin <= endMin;
}

async function syncWorkingHoursSchedule(force = false) {
    if (typeof RTDB_SCHEDULE_REST_URL === 'undefined') {
        activeDisplaySchedule = urlClientFilter ? resolveScheduleForClient(urlClientFilter) : workingHoursSchedule;
        return activeDisplaySchedule;
    }
    const now = Date.now();
    if (!force && lastScheduleFetchMs > 0 && (now - lastScheduleFetchMs) < 8000) {
        activeDisplaySchedule = urlClientFilter ? resolveScheduleForClient(urlClientFilter) : workingHoursSchedule;
        return activeDisplaySchedule;
    }
    try {
        const res = await fetch(`${RTDB_SCHEDULE_REST_URL}?t=${now}`, {
            headers: { 'Accept': 'application/json' },
            cache: 'no-store'
        });
        if (res.ok) {
            const data = await res.json();
            if (data && typeof data === 'object') {
                workingHoursSchedule = {
                    enabled: data.enabled !== false,
                    start: (typeof data.start === 'string' && data.start.trim()) ? data.start.trim() : workingHoursSchedule.start,
                    end: (typeof data.end === 'string' && data.end.trim()) ? data.end.trim() : workingHoursSchedule.end
                };
                workingHoursByClient = (data.byClient && typeof data.byClient === 'object') ? data.byClient : {};
            }
            lastScheduleFetchMs = now;
        }
    } catch (_) {}
    activeDisplaySchedule = urlClientFilter ? resolveScheduleForClient(urlClientFilter) : workingHoursSchedule;
    return activeDisplaySchedule;
}

let serverClockOffsetMs = 0;
const busLastSeenRemoteTs = {};
const busLastSeenLocalMs = {};

function isBusFreshAndActive(busId, bus, localNow) {
    if (!bus || bus.status === 'offline') return false;
    const ts = Number(bus.timestamp || 0);
    if (!ts || !Number.isFinite(ts)) return false;

    if (busLastSeenRemoteTs[busId] !== ts) {
        busLastSeenRemoteTs[busId] = ts;
        busLastSeenLocalMs[busId] = localNow;
    }

    const effectiveNow = localNow + serverClockOffsetMs;
    const serverAgeMs = effectiveNow - ts;
    const localAgeSinceChangeMs = localNow - (busLastSeenLocalMs[busId] || localNow);

    // Online if within 90s of server clock OR if timestamp has been actively advancing within the last 90s
    return (serverAgeMs >= -60000 && serverAgeMs < 90000) || (bus.status === 'active' && Math.abs(localNow - ts) < 180000 && localAgeSinceChangeMs < 90000);
}

async function pollBuses() {
    if (!isTabActive) return;

    const sched = await syncWorkingHoursSchedule();
    if (!isAnyClientTrackingOpen()) {
        isAfterHoursPause = true;
        Object.keys(currentFleetCache).forEach((id) => {
            delete currentFleetCache[id];
        });
        if (!isMapLoaded) {
            pendingFleetData = {};
        } else {
            updateFleetMarkers({});
        }
        latestOnlineCount = 0;
        updatePeekTriggerLabel();
        const updateTimer = document.getElementById('updateTimer');
        if (updateTimer) {
            updateTimer.textContent = `${formatWorkTime12h(sched.start)} – ${formatWorkTime12h(sched.end)}`;
        }
        if (activePollMs !== 5000) {
            activePollMs = 5000;
            if (isTabActive) startPolling();
        }
        lastUpdateTimestamp = Date.now();
        return;
    }
    isAfterHoursPause = false;

    let cloudData = {};
    let cloudAvailable = false;

    try {
        const response = await fetch(`${RTDB_REST_URL}?t=${Date.now()}`, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
            cache: 'no-store'
        });

        if (response.ok) {
            const dateHeader = response.headers.get('date');
            if (dateHeader) {
                const parsedServerMs = Date.parse(dateHeader);
                if (Number.isFinite(parsedServerMs)) {
                    serverClockOffsetMs = parsedServerMs - Date.now();
                }
            }
            const data = await response.json();
            if (data && typeof data === 'object') {
                cloudData = data;
                cloudAvailable = true;
            } else if (data === null) {
                // RTDB is empty: all buses have ended duty
                cloudData = {};
                cloudAvailable = true;
            }
        }
    } catch (err) {
        // Cloud fetch notice
    }

    // Merge cloud data with current local cache
    if (cloudAvailable) {
        // Prune cached buses that are no longer present in cloud data
        Object.keys(currentFleetCache).forEach((id) => {
            if (!cloudData[id]) {
                delete currentFleetCache[id];
            }
        });
        Object.assign(currentFleetCache, cloudData);
    }

    // Also merge any local browser storage pings
    try {
        const localRaw = localStorage.getItem('bt_live_buses');
        if (localRaw) {
            const localBuses = JSON.parse(localRaw);
            const now = Date.now();
            Object.keys(localBuses).forEach((id) => {
                const b = localBuses[id];
                if (b && isBusFreshAndActive(id, b, now)) {
                    if (!currentFleetCache[id] || (b.timestamp || 0) >= (currentFleetCache[id].timestamp || 0)) {
                        currentFleetCache[id] = b;
                    }
                }
            });
        }
    } catch (e) {}

    if (!isMapLoaded) {
        pendingFleetData = currentFleetCache;
    } else {
        updateFleetMarkers(currentFleetCache);
    }

    const now = Date.now();
    const nextPollMs = 5000;
    if (nextPollMs !== activePollMs) {
        activePollMs = nextPollMs;
        if (isTabActive) startPolling();
    }

    lastUpdateTimestamp = now;
}

// 7. Instant BroadcastChannel & Storage Event Listeners (0ms Local Tab-to-Tab Sync)
try {
    const syncChannel = new BroadcastChannel('bustracker_channel');
    syncChannel.onmessage = (event) => {
        if (!event.data) return;

        if (event.data.type === 'BUS_UPDATE') {
            const { busId, data } = event.data;
            currentFleetCache[busId] = data;
            if (isMapLoaded) {
                updateFleetMarkers(currentFleetCache);
            }
        } else if (event.data.type === 'BUS_OFFLINE') {
            const { busId } = event.data;
            if (currentFleetCache[busId]) {
                currentFleetCache[busId].status = 'offline';
            }
            if (busMarkers[busId]) {
                if (busMarkers[busId].rafId) cancelAnimationFrame(busMarkers[busId].rafId);
                busMarkers[busId].marker.remove();
                delete busMarkers[busId];
            }
            delete busTrackState[busId];
            if (selectedBusId === busId) {
                selectedBusId = null;
            }
            if (isMapLoaded) {
                updateFleetMarkers(currentFleetCache);
            }
        }
    };
} catch (e) {}

window.addEventListener('storage', (event) => {
    if (event.key === 'bt_live_buses') {
        readLocalAndSync();
    }
});

// 8. Update Map Markers & Bottom Drawer (Only Real Online Buses)
function updateFleetMarkers(fleet) {
    const busDrawerList = document.getElementById('busDrawerList');
    const activeFleetBadge = document.getElementById('activeFleetBadge');
    let onlineCount = 0;
    let movingCount = 0;
    let drawerHtml = '';
    const now = Date.now();

    const currentLiveIds = new Set();
    const activeCoordsList = [];

    if (fleet && typeof fleet === 'object') {
        const sortedBusIds = Object.keys(fleet).sort((a, b) => {
            const labelA = String((fleet[a] && fleet[a].busNumber) || a);
            const labelB = String((fleet[b] && fleet[b].busNumber) || b);
            return labelA.localeCompare(labelB, undefined, { numeric: true, sensitivity: 'base' });
        });

        sortedBusIds.forEach((busId) => {
            const bus = fleet[busId];
            if (!parseBusCoords(bus)) return;

            const busClientId = String(
                bus.clientId || (busId.includes('__') ? busId.split('__')[0] : 'miracles-uv-express')
            ).trim();
            if (urlClientFilter && busClientId !== urlClientFilter) return;
            if (!isWithinWorkingSchedule(resolveScheduleForClient(busClientId))) return;

            // Bus is online if reported within 90 seconds and not marked offline
            const isOnline = isBusFreshAndActive(busId, bus, now);
            if (!isOnline) return;

            const lngLat = btResolveFilteredBusCoords(busTrackState, busId, bus, now);
            if (!lngLat) return;

            currentLiveIds.add(busId);
            activeCoordsList.push(lngLat);
            onlineCount++;
            if (bus.speed && bus.speed > 0) movingCount++;

            if (!busMarkers[busId]) {
                const el = createBusMarkerElement(bus, busId);
                el.addEventListener('click', () => selectBus(busId, false));

                const popup = new maplibregl.Popup({ offset: 25, closeButton: false })
                    .setHTML(createPopupContent(busId, bus));

                const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
                    .setLngLat(lngLat)
                    .setPopup(popup)
                    .addTo(map);

                busMarkers[busId] = { marker, element: el, popup, data: bus, currentLngLat: lngLat, rafId: null };
            } else {
                const item = busMarkers[busId];
                btAnimateMarkerTo(item, lngLat);
                updateBusMarkerElement(item.element, bus);
                item.popup.setHTML(createPopupContent(busId, bus));
                item.data = bus;
            }

            // Build compact tray item
            const isSelected = selectedBusId === busId;
            const speedNum = Math.round(Number(bus.speed) || 0);
            const speedLabel = speedNum > 0 ? `${speedNum} km/h` : 'Stopped';
            drawerHtml += `
                <button type="button" class="drawer-bus-pill ${isSelected ? 'selected' : ''}" data-bus-id="${escHtml(busId)}">
                    <span class="pill-bus-num">${escHtml(bus.busNumber || busId)}</span>
                    <span class="pill-bus-speed">${escHtml(speedLabel)}</span>
                </button>
            `;
        });
    }

    // Clean markers for buses that went offline
    Object.keys(busMarkers).forEach((busId) => {
        if (!currentLiveIds.has(busId)) {
            if (busMarkers[busId].rafId) cancelAnimationFrame(busMarkers[busId].rafId);
            busMarkers[busId].marker.remove();
            delete busMarkers[busId];
        }
    });
    Object.keys(busTrackState).forEach((busId) => {
        if (!currentLiveIds.has(busId)) {
            delete busTrackState[busId];
        }
    });

    // If currently selected bus is no longer live, release selection immediately
    if (selectedBusId && !currentLiveIds.has(selectedBusId)) {
        selectedBusId = null;
    }

    latestOnlineCount = onlineCount;
    updatePeekTriggerLabel();

    if (busDrawerList) {
        if (onlineCount === 0) {
            busDrawerList.innerHTML = `
                <div class="drawer-empty-state">
                    <strong>No active buses on the road</strong>
                    Buses appear here live as drivers start duty.
                </div>
            `;
        } else {
            busDrawerList.innerHTML = drawerHtml;
        }
        if (!isDrawerClickBound) {
            isDrawerClickBound = true;
            busDrawerList.addEventListener('click', (evt) => {
                const pill = evt.target.closest('.drawer-bus-pill[data-bus-id]');
                if (pill) selectBus(pill.dataset.busId);
            });
            document.addEventListener('click', (evt) => {
                const focusBtn = evt.target.closest('.popup-focus-btn[data-bus-id]');
                if (focusBtn) selectBus(focusBtn.dataset.busId);
            });
        }
    }

    // Auto-center once on requested URL bus (?bus=bus_01) or active fleet when map first receives live units
    const urlParams = new URLSearchParams(window.location.search);
    const busParam = urlParams.get('bus');

    if (!hasAutoCenteredBus && busParam && currentLiveIds.has(busParam) && parseBusCoords(fleet[busParam]) && map) {
        hasAutoCenteredBus = true;
        stopUserGeoWatch();
        selectBus(busParam, true);
    } else if (!hasAutoCenteredBus && !userCoords && activeCoordsList.length > 0 && map) {
        hasAutoCenteredBus = true;
        focusCoordsList(activeCoordsList, 1200);
    } else if (busParam && !currentLiveIds.has(busParam)) {
        // Bus is offline or ended shift: clear URL parameter so it doesn't linger
        try {
            window.history.replaceState({}, document.title, window.location.pathname);
        } catch (e) {}
    }
}

// 9. Select & Focus Bus (One-time smooth flyTo, never hijacks camera repeatedly)
function selectBus(busId, ensurePopupOpen = true) {
    if (!busId || !busMarkers[busId]) {
        selectedBusId = null;
        setSelectedBusPill(null);
        return;
    }
    const item = busMarkers[busId];
    const lngLat = item.currentLngLat || parseBusCoords(item.data);
    if (!lngLat) return;

    selectedBusId = busId;
    hasAutoCenteredBus = true;
    hasUserMovedMap = true;
    setSelectedBusPill(busId);

    map.flyTo({
        center: lngLat,
        zoom: 15.5,
        padding: getResponsiveMapPadding(),
        duration: 1200
    });

    if (ensurePopupOpen) {
        const popup = item.marker.getPopup();
        if (popup && !popup.isOpen()) {
            item.marker.togglePopup();
        }
    }
}
window.focusBus = selectBus;

// 10. Visibility Change: Pause polling when user leaves or locks screen
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        isTabActive = false;
        clearInterval(pollInterval);
    } else {
        isTabActive = true;
        pollBuses();
        startPolling();
    }
});

// 11. Adaptive Polling Loop (5s when buses online, 15s when idle) & 1s Freshness Timer
let activePollMs = 5000;

function startPolling() {
    clearInterval(pollInterval);
    pollInterval = setInterval(pollBuses, activePollMs);
}

function startTimer() {
    const updateTimer = document.getElementById('updateTimer');
    if (!updateTimer) return;
    clearInterval(timerInterval);
    timerInterval = setInterval(() => {
        if (isAfterHoursPause) {
            const disp = activeDisplaySchedule || workingHoursSchedule;
            updateTimer.textContent = `${formatWorkTime12h(disp.start)} – ${formatWorkTime12h(disp.end)}`;
            return;
        }
        const elapsed = Math.max(0, Math.round((Date.now() - lastUpdateTimestamp) / 1000));
        updateTimer.textContent = `Updated ${elapsed}s ago`;
    }, 1000);
}

// 12. Quick Controls (Toggle Style, Fit Bounds, Geolocation)
document.getElementById('btnToggleStyle')?.addEventListener('click', () => {
    currentStyle = currentStyle === 'liberty' ? 'bright' : 'liberty';
    map.setStyle(MAP_STYLES[currentStyle]);
});

document.getElementById('btnFitBounds')?.addEventListener('click', () => {
    hasUserMovedMap = true;
    const busCoordsList = Object.values(busMarkers)
        .map((b) => b.currentLngLat || parseBusCoords(b.data))
        .filter(Boolean);
    const coords = [...busCoordsList];
    if (userCoords) {
        const isUserNearBuses = busCoordsList.length === 0 || busCoordsList.some(
            ([bLng, bLat]) => Math.abs(bLng - userCoords[0]) <= 1.5 && Math.abs(bLat - userCoords[1]) <= 1.5
        );
        if (isUserNearBuses) coords.push(userCoords);
    }
    if (coords.length > 0) {
        focusCoordsList(coords, 1000);
    }
});

document.getElementById('btnToggleDrawer')?.addEventListener('click', () => {
    const drawer = document.getElementById('passengerDrawer');
    const toggleBtn = document.getElementById('btnToggleDrawer');
    if (!drawer || !toggleBtn) return;
    const isOpen = drawer.classList.toggle('is-open');
    toggleBtn.setAttribute('aria-expanded', String(isOpen));
    updatePeekTriggerLabel();
});

document.addEventListener('keydown', (evt) => {
    if (evt.key !== 'Escape') return;
    const drawer = document.getElementById('passengerDrawer');
    const toggleBtn = document.getElementById('btnToggleDrawer');
    if (drawer && drawer.classList.contains('is-open')) {
        drawer.classList.remove('is-open');
        if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
        updatePeekTriggerLabel();
    }
});

document.getElementById('btnLocateUser')?.addEventListener('click', () => {
    hasUserMovedMap = true;
    selectedBusId = null;
    setSelectedBusPill(null);
    if (userCoords && map) {
        map.flyTo({
            center: userCoords,
            zoom: 15.5,
            padding: getResponsiveMapPadding(),
            duration: 900
        });
    }
    locateAndCenterUser(false);
});

// Boot
window.addEventListener('DOMContentLoaded', () => {
    if (window.location.pathname === '/track' || window.location.pathname === '/track/') {
        try {
            window.history.replaceState({}, document.title, '/miracles/track' + window.location.search + window.location.hash);
        } catch (e) {}
    }
    initMap();
    readLocalAndSync();
    pollBuses();
    startPolling();
    startTimer();
});
