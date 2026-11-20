// ==========================================================================
// BusTracker WebTracker — Owner & Live Fleet Telemetry Logic (admin.js)
// 100% Free Open-Source Vector Map Engine: MapLibre GL JS + OpenFreeMap
// Firebase Realtime Database WebSocket SDK (Instant 8-Bus Telemetry)
// Multi-Channel Synchronization: WebSockets + BroadcastChannel + LocalStorage
// Cloud Firestore Real-Time Listener (Daily Ticket Collections)
// ==========================================================================

let adminMap;
let adminMarkers = {};
let adminBusTrackState = {};
let stopMarkers = [];
let rtdb = null;
let firestore = null;
let activeBusesData = {};
let isAdminMapLoaded = false;
let pendingAdminData = null;
let hasAdminAutoCentered = false;
let isAdminRosterBound = false;
let adminServerOffsetMs = 0;
const adminBusLastSeenRemoteTs = {};
const adminBusLastSeenLocalMs = {};

function formatAdminHeading(degRaw) {
    const deg = ((Math.round(Number(degRaw) || 0) % 360) + 360) % 360;
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const dir = dirs[Math.round(deg / 45) % 8];
    return `${deg}° ${dir}`;
}

function isAdminBusOnline(busKey, bus, localNow) {
    if (!bus || bus.status === 'offline') return false;
    const ts = Number(bus.timestamp || 0);
    if (!ts || !Number.isFinite(ts)) return false;
    if (adminBusLastSeenRemoteTs[busKey] !== ts) {
        adminBusLastSeenRemoteTs[busKey] = ts;
        adminBusLastSeenLocalMs[busKey] = localNow;
    }
    const serverAgeMs = (localNow + adminServerOffsetMs) - ts;
    const localAgeMs = localNow - (adminBusLastSeenLocalMs[busKey] || localNow);
    return (serverAgeMs >= -60000 && serverAgeMs < 90000) || (bus.status === 'active' && Math.abs(localNow - ts) < 180000 && localAgeMs < 90000);
}

function escHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// 1. Initialize Firebase Services
function initFirebase() {
    if (!firebase.apps.length) {
        firebase.initializeApp(firebaseConfig);
    }
    try {
        rtdb = firebase.database();
    } catch (e) {
        console.warn('Realtime Database initialization notice:', e);
    }

    try {
        firestore = firebase.firestore();
    } catch (e) {
        console.warn('Firestore initialization notice:', e);
    }
}

// 2. Initialize MapLibre GL Map for Admin
function initAdminMap() {
    adminMap = new maplibregl.Map({
        container: 'adminMap',
        style: MAP_STYLES.liberty,
        center: ROUTE_CENTER_LNG_LAT,
        zoom: DEFAULT_ZOOM,
        pitch: 0,
        bearing: 0,
        attributionControl: false
    });

    adminMap.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
    adminMap.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');

    adminMap.on('load', () => {
        isAdminMapLoaded = true;
        
        // Read local storage data immediately
        readAdminLocalData();

        if (pendingAdminData) {
            renderFleet(pendingAdminData);
            pendingAdminData = null;
        }
    });
}

// Read local data fallback
function readAdminLocalData() {
    try {
        const localRaw = localStorage.getItem('bt_live_buses');
        if (localRaw) {
            const localData = JSON.parse(localRaw);
            const now = Date.now();
            Object.keys(localData || {}).forEach((id) => {
                const b = localData[id];
                if (b && (now - (b.timestamp || 0)) < 90000) {
                    if (!activeBusesData[id] || (b.timestamp || 0) >= (activeBusesData[id].timestamp || 0)) {
                        activeBusesData[id] = b;
                    }
                }
            });
            if (isAdminMapLoaded) {
                renderFleet(activeBusesData);
            }
        }
    } catch (e) {}
}

// 3. Setup Multi-Channel Listeners (BroadcastChannel + LocalStorage)
try {
    const syncChannel = new BroadcastChannel('bustracker_channel');
    syncChannel.onmessage = (event) => {
        if (!event.data) return;
        if (event.data.type === 'BUS_UPDATE') {
            const { busId, data } = event.data;
            activeBusesData[busId] = data;
            if (isAdminMapLoaded) {
                renderFleet(activeBusesData);
            }
        } else if (event.data.type === 'BUS_OFFLINE') {
            const { busId } = event.data;
            if (activeBusesData[busId]) {
                activeBusesData[busId].status = 'offline';
            }
            if (isAdminMapLoaded) {
                renderFleet(activeBusesData);
            }
        }
    };
} catch (e) {}

window.addEventListener('storage', (event) => {
    if (event.key === 'bt_live_buses') {
        readAdminLocalData();
    }
});

// 4. Setup Firebase Realtime Database WebSockets
function setupRealtimeDatabaseListener() {
    const wsIndicator = document.getElementById('adminWsIndicator');
    const wsStatus = document.getElementById('adminWsStatus');

    if (!rtdb) {
        if (wsStatus) wsStatus.textContent = "Local Telemetry Active";
        readAdminLocalData();
        return;
    }

    rtdb.ref('.info/serverTimeOffset').on('value', (snap) => {
        const val = Number(snap.val() || 0);
        if (Number.isFinite(val)) {
            adminServerOffsetMs = val;
        }
    });

    // Connection State Listener
    rtdb.ref('.info/connected').on('value', (snap) => {
        if (snap.val() === true) {
            if (wsIndicator) wsIndicator.className = 'telemetry-indicator';
            if (wsStatus) wsStatus.textContent = "WebSocket Connected (Instant)";
        } else {
            if (wsIndicator) wsIndicator.className = 'telemetry-indicator paused';
            if (wsStatus) wsStatus.textContent = "Local Sync Active (Cloud Pending)";
        }
    });

    // Live Fleet Listener (All 8 Buses)
    rtdb.ref('buses').on('value', (snapshot) => {
        const cloudData = snapshot.val() || {};
        activeBusesData = Object.assign({}, cloudData);

        if (!isAdminMapLoaded) {
            pendingAdminData = activeBusesData;
        } else {
            renderFleet(activeBusesData);
        }
    }, (error) => {
        console.warn('RTDB Read notice (Awaiting live units):', error);
        readAdminLocalData();
    });
}

// 5. Render Fleet Markers & Side Panel Roster
function renderFleet(buses) {
    const fleetListEl = document.getElementById('adminFleetList');
    const now = Date.now();
    let rosterHtml = '';
    const activeCoordsList = [];

    const defaultBusList = [
        "bus_01", "bus_02", "bus_03", "bus_04",
        "bus_05", "bus_06", "bus_07", "bus_08"
    ];
    const extraBusKeys = Object.keys(buses || {})
        .filter((k) => k && !defaultBusList.includes(k))
        .sort();
    const allBusKeys = [...defaultBusList, ...extraBusKeys];

    allBusKeys.forEach((busKey, idx) => {
        const slotPart = String(busKey).replace(/^.*__/, '');
        const busNumStr = slotPart.replace(/^bus_0(?=\d$)/, 'Bus 0').replace(/^bus_/, 'Bus ');
        const bus = buses[busKey] || {
            busNumber: busNumStr,
            plateNumber: `NCB-${1000 + idx * 45}`,
            driverName: "Unassigned",
            speed: 0,
            timestamp: 0,
            status: "offline"
        };

        const isOnline = isAdminBusOnline(busKey, bus, now);
        const statusClass = isOnline ? 'online' : 'offline';
        const statusLabel = isOnline ? `${Number(bus.speed) || 0} km/h` : 'Offline';
        const clientTag = bus.routeName || bus.clientId || (String(busKey).includes('__') ? String(busKey).split('__')[0] : '');

        rosterHtml += `
            <div class="fleet-bus-row" data-bus-key="${escHtml(busKey)}" id="row-${escHtml(busKey)}">
                <div class="fleet-bus-info">
                    <strong>${escHtml(bus.busNumber || busNumStr)}${clientTag ? ` <small style="opacity:0.75;font-weight:500;">· ${escHtml(clientTag)}</small>` : ''}</strong>
                    <span>${escHtml(bus.plateNumber || 'No Plate')} · ${escHtml(bus.driverName || 'Driver')}</span>
                </div>
                <div class="fleet-bus-status">
                    <span class="status-badge-pill ${statusClass}">${escHtml(statusLabel)}</span>
                </div>
            </div>
        `;

        // Update Map Marker only if bus is actively online with clean filtered coordinates
        const lngLat = isOnline ? btResolveFilteredBusCoords(adminBusTrackState, busKey, bus, now) : null;
        if (isOnline && lngLat) {
            activeCoordsList.push(lngLat);
            const accNote = bus.accuracy > 0 ? `<br>Accuracy: ±${escHtml(Math.round(Number(bus.accuracy)))}m` : '';
            const headingNote = `<br>Heading: ${escHtml(formatAdminHeading(bus.heading))}`;

            if (!adminMarkers[busKey]) {
                const el = createAdminBusMarkerElement(bus, busNumStr);
                el.addEventListener('click', () => focusAdminBus(busKey, false));

                const popup = new maplibregl.Popup({ offset: 25, closeButton: false })
                    .setHTML(`<strong>${escHtml(bus.busNumber || busNumStr)}</strong><br>Driver: ${escHtml(bus.driverName || 'N/A')}<br>Speed: ${escHtml(Number(bus.speed) || 0)} km/h${headingNote}${accNote}`);

                const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
                    .setLngLat(lngLat)
                    .setPopup(popup)
                    .addTo(adminMap);

                adminMarkers[busKey] = { marker, element: el, data: bus, currentLngLat: lngLat, rafId: null };
            } else {
                const item = adminMarkers[busKey];
                btAnimateMarkerTo(item, lngLat);
                updateAdminBusMarkerElement(item.element, bus);
                item.marker.getPopup()?.setHTML(`<strong>${escHtml(bus.busNumber || busNumStr)}</strong><br>Driver: ${escHtml(bus.driverName || 'N/A')}<br>Speed: ${escHtml(Number(bus.speed) || 0)} km/h${headingNote}${accNote}`);
                item.data = bus;
            }
        } else {
            // Remove offline marker from map
            if (adminMarkers[busKey]) {
                if (adminMarkers[busKey].rafId) cancelAnimationFrame(adminMarkers[busKey].rafId);
                adminMarkers[busKey].marker.remove();
                delete adminMarkers[busKey];
            }
            delete adminBusTrackState[busKey];
        }
    });

    if (fleetListEl) {
        fleetListEl.innerHTML = rosterHtml;
        if (!isAdminRosterBound) {
            isAdminRosterBound = true;
            fleetListEl.addEventListener('click', (evt) => {
                const row = evt.target.closest('.fleet-bus-row[data-bus-key]');
                if (row) focusAdminBus(row.dataset.busKey);
            });
        }
    }

    // Auto-center on first active bus if admin hasn't zoomed
    if (!hasAdminAutoCentered && activeCoordsList.length > 0 && adminMap) {
        if (activeCoordsList.length === 1) {
            adminMap.flyTo({ center: activeCoordsList[0], zoom: 15.5, duration: 1200 });
            hasAdminAutoCentered = true;
        } else {
            const bounds = activeCoordsList.reduce((b, coord) => b.extend(coord), new maplibregl.LngLatBounds(activeCoordsList[0], activeCoordsList[0]));
            adminMap.fitBounds(bounds, { padding: 80, maxZoom: 16 });
            hasAdminAutoCentered = true;
        }
    }
}

// 6. Create DOM Marker
function createAdminBusMarkerElement(bus, defaultNum) {
    const el = document.createElement('div');
    el.className = 'bus-marker-wrapper';

    const busNum = bus.busNumber || defaultNum;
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

function updateAdminBusMarkerElement(el, bus) {
    const busNum = bus.busNumber || 'Bus';
    const speed = bus.speed !== undefined ? `${bus.speed} km/h` : '0 km/h';

    const badgeEl = el.querySelector('.bus-marker-badge');
    if (badgeEl) {
        badgeEl.textContent = `${busNum} · ${speed}`;
    }
}

// 7. Focus On Selected Bus
function focusAdminBus(busKey, ensurePopupOpen = true) {
    document.querySelectorAll('.fleet-bus-row').forEach(r => r.classList.remove('active'));
    document.getElementById(`row-${busKey}`)?.classList.add('active');

    if (adminMarkers[busKey]) {
        const item = adminMarkers[busKey];
        adminMap.flyTo({
            center: item.currentLngLat || [Number(item.data.lng), Number(item.data.lat)],
            zoom: 16,
            duration: 1200
        });
        if (ensurePopupOpen) {
            const popup = item.marker.getPopup();
            if (popup && !popup.isOpen()) {
                item.marker.togglePopup();
            }
        }
    } else if (activeBusesData[busKey] && Number.isFinite(Number(activeBusesData[busKey].lat)) && Number.isFinite(Number(activeBusesData[busKey].lng))) {
        adminMap.flyTo({
            center: [Number(activeBusesData[busKey].lng), Number(activeBusesData[busKey].lat)],
            zoom: 16,
            duration: 1200
        });
    }
}
window.focusAdminBus = focusAdminBus;

// 8. Setup Cloud Firestore Real-Time Listener (Daily Ticket Collections)
function setupFirestoreTicketListener() {
    if (!firestore) return;

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    firestore.collection('tickets')
        .where('timestamp', '>=', startOfToday.getTime())
        .onSnapshot((snapshot) => {
            let totalRevenue = 0;
            let totalPassengers = snapshot.size;
            let totalDiscounts = 0;
            let recentHtml = '';

            snapshot.forEach((doc) => {
                const ticket = doc.data();
                const fare = Number(ticket.fare || 0);
                totalRevenue += fare;
                if (ticket.passengerType && ticket.passengerType !== 'Regular') {
                    totalDiscounts++;
                }
            });

            // Update KPI cards
            const kpiRev = document.getElementById('kpiTotalRevenue');
            const kpiRevSub = document.getElementById('kpiRevenueSub');
            const kpiPax = document.getElementById('kpiTotalPassengers');
            const kpiDisc = document.getElementById('kpiTotalDiscounts');

            if (kpiRev) kpiRev.textContent = `₱${totalRevenue.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
            if (kpiRevSub) kpiRevSub.textContent = `${totalPassengers} tickets issued today`;
            if (kpiPax) kpiPax.textContent = totalPassengers;
            if (kpiDisc) kpiDisc.textContent = totalDiscounts;

            // Render 4 most recent tickets
            const docsArray = [];
            snapshot.forEach(d => docsArray.push(d.data()));
            docsArray.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

            const recent4 = docsArray.slice(0, 4);
            if (recent4.length > 0) {
                recent4.forEach((t) => {
                    const timeStr = t.timestamp ? new Date(t.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
                    recentHtml += `
                        <div style="background:#ffffff; border:1px solid #1b2d50; border-radius:0.4rem; padding:0.4rem 0.6rem; display:flex; justify-content:space-between; align-items:center;">
                            <div>
                                <strong>${escHtml(t.busNumber || 'Bus')}</strong> · <span style="color:#f26a1b;">${escHtml(t.origin || 'A')} &rarr; ${escHtml(t.destination || 'B')}</span>
                                <div style="font-size:0.65rem; color:#6e7e96;">${escHtml(t.passengerType || 'Regular')} · ${escHtml(timeStr)}</div>
                            </div>
                            <strong style="color:#1f9d6b; font-family:var(--font-mono);">₱${Number(t.fare || 0).toFixed(2)}</strong>
                        </div>
                    `;
                });
                const recentListEl = document.getElementById('recentTicketsList');
                if (recentListEl) recentListEl.innerHTML = recentHtml;
            }
        }, (error) => {
            console.warn('Firestore ticket listener note:', error);
        });
}

// 9. Quick Map Controls
const bindAdminFitButton = (id) => {
    document.getElementById(id)?.addEventListener('click', () => {
        const coords = Object.values(adminMarkers).map(b => b.currentLngLat || [Number(b.data.lng), Number(b.data.lat)]);
        if (coords.length === 1) {
            adminMap.flyTo({ center: coords[0], zoom: 15.5, duration: 1000 });
        } else if (coords.length > 1) {
            const bounds = coords.reduce((b, coord) => b.extend(coord), new maplibregl.LngLatBounds(coords[0], coords[0]));
            adminMap.fitBounds(bounds, { padding: 60, maxZoom: 16 });
        }
    });
};
bindAdminFitButton('adminFitBounds');
bindAdminFitButton('btnAdminFitBounds');

// Boot (Fail-closed Owner / System Admin gate)
window.addEventListener('DOMContentLoaded', () => {
    initFirebase();
    const splashEl = document.getElementById('adminAuthSplash');
    const appRoot = document.getElementById('adminAppRoot');
    let hasBooted = false;

    if (typeof firebase === 'undefined' || !firebase.auth || !rtdb) {
        if (splashEl) splashEl.textContent = 'Authentication unavailable. Redirecting...';
        setTimeout(() => window.location.replace('/home'), 600);
        return;
    }

    firebase.auth().onAuthStateChanged(async (user) => {
        if (!user) {
            window.location.replace('/home');
            return;
        }
        try {
            const roleSnap = await rtdb.ref(`roles/${user.uid}`).once('value');
            const role = roleSnap.val();
            if (role !== 'owner' && role !== 'sysadmin') {
                if (splashEl) splashEl.textContent = 'Access denied: Administrator role required.';
                setTimeout(() => window.location.replace('/home'), 800);
                return;
            }
            if (!hasBooted) {
                hasBooted = true;
                if (splashEl) splashEl.remove();
                if (appRoot) appRoot.hidden = false;
                initAdminMap();
                setupRealtimeDatabaseListener();
                setupFirestoreTicketListener();
            }
        } catch (err) {
            if (splashEl) splashEl.textContent = 'Authorization verification failed.';
            setTimeout(() => window.location.replace('/home'), 800);
        }
    });
});
