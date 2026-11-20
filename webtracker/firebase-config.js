// ==========================================================================
// BusTracker WebTracker — Firebase Shared Configuration
// ==========================================================================

const firebaseConfig = {
    apiKey: "AIzaSyCydvGjdz6CajAzzuwAbCK6zh6n5OgSGE0",
    authDomain: "bustracker-ade78.firebaseapp.com",
    projectId: "bustracker-ade78",
    storageBucket: "bustracker-ade78.firebasestorage.app",
    messagingSenderId: "36188089619",
    appId: "1:36188089619:web:8bdfe334927f2612883ee6",
    // Primary Realtime Database URL (Singapore - asia-southeast1)
    databaseURL: "https://bustracker-ade78-default-rtdb.asia-southeast1.firebasedatabase.app"
};

// REST Polling Endpoint for Passenger View (5-second HTTP polling)
// Keeps database connections at 0 while supporting unlimited passengers
const RTDB_REST_URL = `${firebaseConfig.databaseURL}/buses.json`;
const RTDB_SCHEDULE_REST_URL = `${firebaseConfig.databaseURL}/trackingSchedule.json`;

// OpenFreeMap Free Vector Styles (100% Free Open Source, Zero API Keys Ever)
const MAP_STYLES = {
    liberty: "https://tiles.openfreemap.org/styles/liberty",   // Vibrant, crisp transit vector map
    positron: "https://tiles.openfreemap.org/styles/positron", // Ultra-clean minimalist light theme
    bright: "https://tiles.openfreemap.org/styles/bright"      // High contrast crisp streets
};

// Default Map Center [Longitude, Latitude] for MapLibre GL
const ROUTE_CENTER_LNG_LAT = [120.9794, 14.5839]; 
const DEFAULT_ZOOM = 13.2;

// Preset Route Waypoints (Route 01: Batman StarExpress & Route 02: Coastal Express)
const PRESET_ROUTES = {
    "route_01": {
        name: "Route 01 · Batman StarExpress",
        color: "#f26a1b", // Miracles Signal Orange
        stops: [
            { name: "Terminal A (North Hub)", coords: [120.9842, 14.5995] },
            { name: "City Center Stop", coords: [120.9794, 14.5839] },
            { name: "University Belt", coords: [120.9912, 14.5684] },
            { name: "South Terminal Station", coords: [121.0150, 14.5501] }
        ],
        path: [
            [120.9842, 14.5995],
            [120.9810, 14.5910],
            [120.9794, 14.5839],
            [120.9860, 14.5750],
            [120.9912, 14.5684],
            [121.0020, 14.5600],
            [121.0150, 14.5501]
        ]
    },
    "route_02": {
        name: "Route 02 · Coastal UV Express",
        color: "#3a6fcf", // Miracles Route Blue
        stops: [
            { name: "Bay Terminal", coords: [120.9820, 14.5350] },
            { name: "Crossroads Station", coords: [121.0020, 14.5600] },
            { name: "East Terminal", coords: [121.0350, 14.5720] }
        ],
        path: [
            [120.9820, 14.5350],
            [120.9920, 14.5480],
            [121.0020, 14.5600],
            [121.0180, 14.5660],
            [121.0350, 14.5720]
        ]
    }
};

// Real Fleet Storage - Returns empty object when no buses are online
function getMockFleetData() {
    return {};
}

// Shared GPS quality filter, anti-teleport guard & smooth marker interpolation
function btHaversineMeters(lngLatA, lngLatB) {
    if (!lngLatA || !lngLatB) return Infinity;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371000;
    const dLat = toRad(lngLatB[1] - lngLatA[1]);
    const dLng = toRad(lngLatB[0] - lngLatA[0]);
    const lat1 = toRad(lngLatA[1]);
    const lat2 = toRad(lngLatB[1]);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function btParseBusCoords(bus) {
    if (!bus || bus.lat == null || bus.lng == null) return null;
    const lat = Number(bus.lat);
    const lng = Number(bus.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    if (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6) return null;
    return [lng, lat];
}

function btResolveFilteredBusCoords(stateMap, busId, bus, now) {
    const rawLngLat = btParseBusCoords(bus);
    if (!rawLngLat || !stateMap) return null;

    const ts = Number(bus.timestamp || 0);
    const rawAcc = bus.accuracy != null && Number.isFinite(Number(bus.accuracy)) ? Number(bus.accuracy) : null;
    const acc = rawAcc != null && rawAcc > 0 ? rawAcc : null;
    const prev = stateMap[busId];

    if (!prev && acc != null && acc > 300) {
        return null;
    }

    if (prev) {
        if (ts > 0 && prev.timestamp > 0 && ts < prev.timestamp) {
            return prev.lngLat;
        }
        const ageSinceAccepted = now - prev.receivedAtMs;
        if (acc != null && acc > 150 && ageSinceAccepted < 180000) {
            return prev.lngLat;
        }

        const dist = btHaversineMeters(prev.lngLat, rawLngLat);
        if (prev.accuracy != null && acc != null && prev.accuracy <= 20 && acc > 85 && ageSinceAccepted < 20000 && dist > 45) {
            return prev.lngLat;
        }

        const dtSec = ts > prev.timestamp && prev.timestamp > 0
            ? Math.max(1, (ts - prev.timestamp) / 1000)
            : Math.max(1, ageSinceAccepted / 1000);
        const maxPlausible = Math.max(120, dtSec * 45 + (acc || 25) * 1.5);
        const isAccuracyUpgrade = prev.accuracy != null && acc != null && prev.accuracy >= 45 && acc <= 20 && dist <= (prev.accuracy * 2.5 + 100);

        if (dist > maxPlausible && !isAccuracyUpgrade) {
            const pend = prev.pendingJump;
            if (pend && (now - pend.atMs) <= 20000) {
                const candDist = btHaversineMeters(pend.lngLat, rawLngLat);
                const candDtSec = Math.max(1, (now - pend.atMs) / 1000);
                if (candDist <= Math.max(120, candDtSec * 45 + (acc || 25) * 1.5)) {
                    stateMap[busId] = { lngLat: rawLngLat, timestamp: ts, receivedAtMs: now, accuracy: acc, pendingJump: null };
                    return rawLngLat;
                }
            }
            prev.pendingJump = { lngLat: rawLngLat, atMs: now };
            return prev.lngLat;
        }
    }

    stateMap[busId] = {
        lngLat: rawLngLat,
        timestamp: ts || (prev ? prev.timestamp : 0),
        receivedAtMs: now,
        accuracy: acc,
        pendingJump: null
    };
    return rawLngLat;
}

function btAnimateMarkerTo(item, targetLngLat) {
    if (!item || !item.marker || !targetLngLat) return;
    const from = item.currentLngLat || targetLngLat;
    const dist = btHaversineMeters(from, targetLngLat);

    if (item.rafId) {
        cancelAnimationFrame(item.rafId);
        item.rafId = null;
    }
    if (dist < 0.8 || dist > 1500) {
        item.currentLngLat = targetLngLat;
        item.marker.setLngLat(targetLngLat);
        return;
    }

    const duration = 750;
    const startTime = performance.now();
    const step = (now) => {
        const rawT = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - rawT, 3);
        const cur = [
            from[0] + (targetLngLat[0] - from[0]) * eased,
            from[1] + (targetLngLat[1] - from[1]) * eased
        ];
        item.currentLngLat = cur;
        item.marker.setLngLat(cur);
        if (rawT < 1) {
            item.rafId = requestAnimationFrame(step);
        } else {
            item.rafId = null;
            item.currentLngLat = targetLngLat;
        }
    };
    item.rafId = requestAnimationFrame(step);
}
