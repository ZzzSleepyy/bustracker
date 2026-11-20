package com.bustracker.bustracker_driver

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.location.LocationRequest as PlatformLocationRequest
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest as GmsLocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.ArrayDeque
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

class LocationForegroundService : Service(), LocationListener, SensorEventListener {

    companion object {
        const val CHANNEL_ID = "bustracker_driver_gps_channel"
        const val NOTIFICATION_ID = 4101
        const val ACTION_START = "com.bustracker.bustracker_driver.ACTION_START"
        const val ACTION_STOP = "com.bustracker.bustracker_driver.ACTION_STOP"

        const val RTDB_BASE_URL = "https://bustracker-ade78-default-rtdb.asia-southeast1.firebasedatabase.app"

        private const val SAMPLE_INTERVAL_MS = 2_000L
        private const val MIN_SAMPLE_INTERVAL_MS = 1_000L
        private const val MAX_SAMPLE_BATCH_MS = 2_000L
        private const val ACTIVE_SEND_INTERVAL_MS = 5_000L
        private const val STATIONARY_DEADBAND_M = 10.0

        private const val MAX_LOCKED_ACCURACY_M = 120.0f
        private const val MAX_COLD_START_ACCURACY_M = 350.0f
        private const val MAX_STARTUP_CACHE_AGE_MS = 300_000L
        private const val MAX_STARTUP_CACHE_ACC_M = 350.0f
        private const val MAX_LOCATION_AGE_MS = 30_000L
        private const val MAX_PLAUSIBLE_SPEED_MPS = 38.0
        private const val FUSED_FALLBACK_TIMEOUT_MS = 4_000L
        private const val SPEED_WINDOW_MS = 8_000L
        private const val MIN_SPEED_WINDOW_SPAN_MS = 2_200L
        private const val MIN_SPEED_SAMPLE_STEP_MS = 800L
        private const val HARDWARE_SPEED_HOLD_MS = 3_500L

        @Volatile var isRunning: Boolean = false
        @Volatile var busId: String = "bus_01"
        @Volatile var busNumberLabel: String = "Bus 01"
        @Volatile var plateNumber: String = "NBD-4821"
        @Volatile var driverName: String = "Mang Cardo"
        @Volatile var clientId: String = "miracles-uv-express"
        @Volatile var routeId: String = "miracles_corridor"
        @Volatile var routeName: String = "Calaca \u21C4 Lipa City"
        @Volatile var firebaseIdToken: String = ""
        @Volatile var firebaseRefreshToken: String = ""
        @Volatile var firebaseApiKey: String = ""
        @Volatile var tokenExpiresAtEpochMs: Long = 0L

        @Volatile var lastLat: Double = 0.0
        @Volatile var lastLng: Double = 0.0
        @Volatile var lastSpeedKmh: Int = 0
        @Volatile var lastHeading: Int = 0
        @Volatile var lastAccuracyM: Int = 0
        @Volatile var packetCount: Int = 0
        @Volatile var lastPingTime: String = "Waiting..."
        @Volatile var cloudSynced: Boolean = false
        @Volatile var workScheduleStart: String = "05:00"
        @Volatile var workScheduleEnd: String = "21:00"
        @Volatile var workScheduleEnabled: Boolean = true
        @Volatile var hasSyncedSchedule: Boolean = false
        @Volatile var autoStoppedReason: String? = null
        @Volatile var serverClockOffsetMs: Long = 0L
        @Volatile var scheduleFetchedAtMs: Long = 0L
    }

    private data class PendingJump(
        val lat: Double,
        val lng: Double,
        val accuracyM: Float,
        val elapsedMs: Long
    )

    private data class TelemetrySnapshot(
        val lat: Double,
        val lng: Double,
        val speedKmh: Int,
        val headingDeg: Int,
        val accuracyM: Int
    )

    private data class RawMotionSample(
        val lat: Double,
        val lng: Double,
        val accuracyM: Float,
        val elapsedMs: Long
    )

    private val isStopping = AtomicBoolean(false)
    private val gpsLock = Any()

    private var wakeLock: PowerManager.WakeLock? = null
    private var locationManager: LocationManager? = null
    private var fusedClient: FusedLocationProviderClient? = null
    private var fusedCallback: LocationCallback? = null
    private var usingGmsFused: Boolean = false
    private var fallbackLocationManagerAttached: Boolean = false
    private var companionGpsAttached: Boolean = false

    private var sensorManager: SensorManager? = null
    private val accelReading = FloatArray(3)
    private val magReading = FloatArray(3)
    private var hasAccelReading: Boolean = false
    private var hasMagReading: Boolean = false
    private val rotationMatrix = FloatArray(9)
    private val remappedRotationMatrix = FloatArray(9)
    private val orientationAngles = FloatArray(3)
    private var lastSensorProcessElapsedMs: Long = 0L
    private var hasSensorHeading: Boolean = false
    private var smoothedSensorSin: Double = 0.0
    private var smoothedSensorCos: Double = 1.0
    private var currentSensorHeadingDeg: Int = 0

    private var scheduler: ScheduledExecutorService? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    // 4-stage location filter & Kalman estimator state (protected by gpsLock)
    private var serviceStartElapsedMs: Long = 0L
    private var hasValidFix: Boolean = false
    private var kalmanInitialized: Boolean = false
    private var estLat: Double = 0.0
    private var estLng: Double = 0.0
    private var varianceM2: Double = 0.0
    private var lastAcceptedElapsedMs: Long = 0L
    private var lastGpsFixElapsedMs: Long = 0L
    private var lastRawAccuracyM: Float = 999f
    private var lastValidMovingHeading: Int = 0
    private var pendingJump: PendingJump? = null
    private val rawMotionWindow = ArrayDeque<RawMotionSample>()
    private var lastHardwareSpeedMps: Double = 0.0
    private var lastHardwareSpeedElapsedMs: Long = 0L
    private var lastNotificationUpdateElapsedMs: Long = 0L

    private var lastSentLat: Double? = null
    private var lastSentLng: Double? = null
    private var lastSentAccuracyM: Int = 999
    private var lastSendEpochMs: Long = 0L
    private var lastScheduleFetchEpochMs: Long = 0L
    private var lastForceLocationPollElapsedMs: Long = 0L

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action ?: ACTION_START
        if (action == ACTION_STOP) {
            stopShiftAndGoOffline(null)
            return START_NOT_STICKY
        }

        intent?.getStringExtra("busId")?.let { busId = it }
        intent?.getStringExtra("busNumberLabel")?.let { busNumberLabel = it }
        intent?.getStringExtra("plateNumber")?.let { plateNumber = it }
        intent?.getStringExtra("driverName")?.let { driverName = it }
        intent?.getStringExtra("clientId")?.takeIf { it.isNotBlank() }?.let { clientId = it }
        routeId = intent?.getStringExtra("routeId")?.takeIf { it.isNotBlank() } ?: clientId
        intent?.getStringExtra("routeName")?.takeIf { it.isNotBlank() }?.let { routeName = it }
        intent?.getStringExtra("firebaseIdToken")?.takeIf { it.isNotBlank() }?.let {
            firebaseIdToken = it
            tokenExpiresAtEpochMs = System.currentTimeMillis() + 50 * 60 * 1000L
        }
        intent?.getStringExtra("firebaseRefreshToken")?.takeIf { it.isNotBlank() }?.let { firebaseRefreshToken = it }
        intent?.getStringExtra("firebaseApiKey")?.takeIf { it.isNotBlank() }?.let { firebaseApiKey = it }
        if (intent != null && intent.hasExtra("workEnabled")) {
            workScheduleEnabled = intent.getBooleanExtra("workEnabled", workScheduleEnabled)
            hasSyncedSchedule = true
        }
        intent?.getStringExtra("workStart")?.takeIf { it.isNotBlank() }?.let { workScheduleStart = it }
        intent?.getStringExtra("workEnd")?.takeIf { it.isNotBlank() }?.let { workScheduleEnd = it }

        resetFilterAndSessionState()

        val notification = buildNotification(
            "$busNumberLabel ($plateNumber) \u00B7 $driverName",
            "Screen-off GPS active \u00B7 Locking satellites..."
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        acquireWakeLock()
        startBackgroundHeartbeat()
        startCompassSensorUpdates()
        startLocationUpdates()

        return START_STICKY
    }

    private fun resetFilterAndSessionState() {
        synchronized(gpsLock) {
            serviceStartElapsedMs = SystemClock.elapsedRealtime()
            hasValidFix = false
            kalmanInitialized = false
            estLat = 0.0
            estLng = 0.0
            varianceM2 = 0.0
            lastAcceptedElapsedMs = 0L
            lastGpsFixElapsedMs = 0L
            lastRawAccuracyM = 999f
            lastValidMovingHeading = 0
            pendingJump = null
            rawMotionWindow.clear()
            lastHardwareSpeedMps = 0.0
            lastHardwareSpeedElapsedMs = 0L
            lastNotificationUpdateElapsedMs = 0L
            lastSentLat = null
            lastSentLng = null
            lastSentAccuracyM = 999
            lastSendEpochMs = 0L
            lastForceLocationPollElapsedMs = 0L
            hasAccelReading = false
            hasMagReading = false
            lastSensorProcessElapsedMs = 0L
            hasSensorHeading = false
            smoothedSensorSin = 0.0
            smoothedSensorCos = 1.0
            currentSensorHeadingDeg = 0
        }
        lastScheduleFetchEpochMs = 0L
        lastLat = 0.0
        lastLng = 0.0
        lastSpeedKmh = 0
        lastHeading = 0
        lastAccuracyM = 0
        packetCount = 0
        lastPingTime = "Waiting..."
        cloudSynced = false
        autoStoppedReason = null
        isStopping.set(false)
        isRunning = true
    }

    @SuppressLint("WakelockTimeout")
    private fun acquireWakeLock() {
        try {
            if (wakeLock?.isHeld == true) return
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "BusTracker::DriverGpsWakeLock"
            ).apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) {}
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {}
        wakeLock = null
    }

    private fun startCompassSensorUpdates() {
        try {
            val sm = (getSystemService(Context.SENSOR_SERVICE) as? SensorManager) ?: return
            sensorManager = sm
            sm.unregisterListener(this)

            val rotSensor = sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
                ?: sm.getDefaultSensor(Sensor.TYPE_GEOMAGNETIC_ROTATION_VECTOR)
            if (rotSensor != null) {
                sm.registerListener(this, rotSensor, SensorManager.SENSOR_DELAY_UI)
            } else {
                val accel = sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
                val mag = sm.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD)
                if (accel != null && mag != null) {
                    sm.registerListener(this, accel, SensorManager.SENSOR_DELAY_UI)
                    sm.registerListener(this, mag, SensorManager.SENSOR_DELAY_UI)
                }
            }
        } catch (_: Exception) {}
    }

    override fun onSensorChanged(event: SensorEvent?) {
        if (event == null || !isRunning || isStopping.get()) return
        try {
            val type = event.sensor.type
            if (type == Sensor.TYPE_ACCELEROMETER && event.values.size >= 3) {
                if (!hasAccelReading) {
                    accelReading[0] = event.values[0]
                    accelReading[1] = event.values[1]
                    accelReading[2] = event.values[2]
                    hasAccelReading = true
                } else {
                    accelReading[0] = 0.8f * accelReading[0] + 0.2f * event.values[0]
                    accelReading[1] = 0.8f * accelReading[1] + 0.2f * event.values[1]
                    accelReading[2] = 0.8f * accelReading[2] + 0.2f * event.values[2]
                }
            } else if (type == Sensor.TYPE_MAGNETIC_FIELD && event.values.size >= 3) {
                if (!hasMagReading) {
                    magReading[0] = event.values[0]
                    magReading[1] = event.values[1]
                    magReading[2] = event.values[2]
                    hasMagReading = true
                } else {
                    magReading[0] = 0.8f * magReading[0] + 0.2f * event.values[0]
                    magReading[1] = 0.8f * magReading[1] + 0.2f * event.values[1]
                    magReading[2] = 0.8f * magReading[2] + 0.2f * event.values[2]
                }
            }

            val nowElapsed = SystemClock.elapsedRealtime()
            if (nowElapsed - lastSensorProcessElapsedMs < 120L) return

            val matrixReady = when (type) {
                Sensor.TYPE_ROTATION_VECTOR, Sensor.TYPE_GEOMAGNETIC_ROTATION_VECTOR -> {
                    val rv = if (event.values.size > 4) event.values.copyOfRange(0, 4) else event.values
                    SensorManager.getRotationMatrixFromVector(rotationMatrix, rv)
                    true
                }
                Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_MAGNETIC_FIELD -> {
                    hasAccelReading && hasMagReading &&
                        SensorManager.getRotationMatrix(rotationMatrix, null, accelReading, magReading)
                }
                else -> false
            }
            if (!matrixReady) return
            lastSensorProcessElapsedMs = nowElapsed

            // Handle both flat-held phones and upright windshield/dashboard mounts cleanly
            // When held upright, rear camera (-Z) points forward in the direction of travel.
            val activeMatrix = if (abs(rotationMatrix[8]) < 0.45f) {
                SensorManager.remapCoordinateSystem(
                    rotationMatrix,
                    SensorManager.AXIS_X,
                    SensorManager.AXIS_MINUS_Z,
                    remappedRotationMatrix
                )
                remappedRotationMatrix
            } else {
                rotationMatrix
            }

            SensorManager.getOrientation(activeMatrix, orientationAngles)
            val rawAzimuthRad = orientationAngles[0].toDouble()
            if (!rawAzimuthRad.isFinite()) return

            synchronized(gpsLock) {
                val isFirstSensorSample = !hasSensorHeading
                if (isFirstSensorSample) {
                    smoothedSensorSin = sin(rawAzimuthRad)
                    smoothedSensorCos = cos(rawAzimuthRad)
                    hasSensorHeading = true
                } else {
                    val alpha = 0.16
                    smoothedSensorSin = (1.0 - alpha) * smoothedSensorSin + alpha * sin(rawAzimuthRad)
                    smoothedSensorCos = (1.0 - alpha) * smoothedSensorCos + alpha * cos(rawAzimuthRad)
                }
                val deg = (((Math.toDegrees(atan2(smoothedSensorSin, smoothedSensorCos)).roundToInt()) % 360) + 360) % 360
                val delta = abs(deg - currentSensorHeadingDeg).let { min(it, 360 - it) }
                if (isFirstSensorSample || delta >= 2) {
                    currentSensorHeadingDeg = deg
                }
                if (lastSpeedKmh < 3) {
                    lastValidMovingHeading = currentSensorHeadingDeg
                    lastHeading = currentSensorHeadingDeg
                }
            }
        } catch (_: Exception) {}
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    @SuppressLint("MissingPermission")
    private fun seedImmediateCachedLocation() {
        try {
            val lm = locationManager ?: (getSystemService(Context.LOCATION_SERVICE) as? LocationManager)
            if (lm != null) {
                locationManager = lm
                val cachedGps = runCatching { lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) }.getOrNull()
                val cachedFused = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    runCatching { lm.getLastKnownLocation(LocationManager.FUSED_PROVIDER) }.getOrNull()
                } else {
                    null
                }
                val cachedNet = runCatching { lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER) }.getOrNull()
                val bestPrimary = listOfNotNull(cachedGps, cachedFused)
                    .filter { isAcceptableStartupCache(it) }
                    .minByOrNull { it.accuracy }
                val candidate = bestPrimary ?: cachedNet?.takeIf { isAcceptableStartupCache(it) }
                if (candidate != null) {
                    processLocationUpdate(
                        candidate,
                        fromFused = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                            candidate.provider == LocationManager.FUSED_PROVIDER
                    )
                }
            }
        } catch (_: Exception) {}
    }

    @SuppressLint("MissingPermission")
    private fun startLocationUpdates() {
        stopAllLocationListeners()
        usingGmsFused = false
        fallbackLocationManagerAttached = false

        seedImmediateCachedLocation()

        val gmsAvailable = runCatching {
            GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(this) == ConnectionResult.SUCCESS
        }.getOrDefault(false)

        if (gmsAvailable) {
            try {
                val client = LocationServices.getFusedLocationProviderClient(this)
                fusedClient = client
                val request = GmsLocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, SAMPLE_INTERVAL_MS)
                    .setMinUpdateIntervalMillis(MIN_SAMPLE_INTERVAL_MS)
                    .setMaxUpdateDelayMillis(MAX_SAMPLE_BATCH_MS)
                    .setMinUpdateDistanceMeters(0f)
                    .setWaitForAccurateLocation(false)
                    .build()

                val callback = object : LocationCallback() {
                    override fun onLocationResult(result: LocationResult) {
                        for (loc in result.locations) {
                            processLocationUpdate(loc, fromFused = true)
                        }
                    }
                }
                fusedCallback = callback
                usingGmsFused = true

                client.requestLocationUpdates(request, callback, Looper.getMainLooper())
                    .addOnFailureListener {
                        usingGmsFused = false
                        startLocationManagerFallback()
                    }

                client.lastLocation.addOnSuccessListener { cached ->
                    if (cached != null && isAcceptableStartupCache(cached)) {
                        processLocationUpdate(cached, fromFused = true)
                    }
                }
                client.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
                    .addOnSuccessListener { current ->
                        if (current != null) {
                            processLocationUpdate(current, fromFused = true)
                        }
                    }

                // Also attach hardware GNSS listener when available so Doppler speed works even on
                // devices where Play Services Fused omits Location.hasSpeed().
                attachCompanionGpsListener()
                return
            } catch (_: Exception) {
                usingGmsFused = false
            }
        }

        startLocationManagerFallback()
    }

    @SuppressLint("MissingPermission")
    private fun attachCompanionGpsListener() {
        if (companionGpsAttached) return
        try {
            val lm = locationManager ?: (getSystemService(Context.LOCATION_SERVICE) as? LocationManager) ?: return
            locationManager = lm
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER,
                    SAMPLE_INTERVAL_MS,
                    0f,
                    this,
                    Looper.getMainLooper()
                )
                companionGpsAttached = true
            }
        } catch (_: Exception) {}
    }

    @SuppressLint("MissingPermission")
    private fun startLocationManagerFallback() {
        if (fallbackLocationManagerAttached) return
        fallbackLocationManagerAttached = true
        try {
            val lm = (getSystemService(Context.LOCATION_SERVICE) as? LocationManager) ?: return
            locationManager = lm
            lm.removeUpdates(this)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                lm.isProviderEnabled(LocationManager.FUSED_PROVIDER)
            ) {
                try {
                    val req = PlatformLocationRequest.Builder(SAMPLE_INTERVAL_MS)
                        .setQuality(PlatformLocationRequest.QUALITY_HIGH_ACCURACY)
                        .setMinUpdateIntervalMillis(MIN_SAMPLE_INTERVAL_MS)
                        .setMinUpdateDistanceMeters(0f)
                        .build()
                    lm.requestLocationUpdates(LocationManager.FUSED_PROVIDER, req, mainExecutor, this)
                } catch (_: Exception) {}
            }

            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(
                    LocationManager.GPS_PROVIDER,
                    SAMPLE_INTERVAL_MS,
                    0f,
                    this,
                    Looper.getMainLooper()
                )
            }

            if (!hasValidFix && lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                lm.requestLocationUpdates(
                    LocationManager.NETWORK_PROVIDER,
                    SAMPLE_INTERVAL_MS,
                    0f,
                    this,
                    Looper.getMainLooper()
                )
            }

            seedImmediateCachedLocation()
        } catch (_: Exception) {}
    }

    private fun stopAllLocationListeners() {
        try {
            fusedCallback?.let { cb -> fusedClient?.removeLocationUpdates(cb) }
        } catch (_: Exception) {}
        fusedCallback = null
        try {
            locationManager?.removeUpdates(this)
        } catch (_: Exception) {}
        fallbackLocationManagerAttached = false
        companionGpsAttached = false
    }

    private fun stopCompassSensorUpdates() {
        try {
            sensorManager?.unregisterListener(this)
        } catch (_: Exception) {}
    }

    @SuppressLint("MissingPermission")
    private fun startBackgroundHeartbeat() {
        scheduler?.shutdownNow()
        scheduler = Executors.newSingleThreadScheduledExecutor()
        scheduler?.scheduleAtFixedRate({
            try {
                if (!isRunning || isStopping.get()) return@scheduleAtFixedRate
                val now = System.currentTimeMillis()
                if (!hasSyncedSchedule || now - lastScheduleFetchEpochMs >= 5_000L) {
                    lastScheduleFetchEpochMs = now
                    fetchWorkingHoursSchedule()
                }

                if (hasSyncedSchedule && !isWithinWorkingHours()) {
                    mainHandler.post {
                        stopShiftAndGoOffline("Working hours ($workScheduleStart \u2013 $workScheduleEnd) have passed. Shift ended automatically.")
                    }
                    return@scheduleAtFixedRate
                }

                val nowElapsed = SystemClock.elapsedRealtime()
                val needFallback = synchronized(gpsLock) {
                    !hasValidFix && (nowElapsed - serviceStartElapsedMs) >= FUSED_FALLBACK_TIMEOUT_MS
                }
                if (needFallback) {
                    if (!fallbackLocationManagerAttached) {
                        mainHandler.post { startLocationManagerFallback() }
                    }
                    if (nowElapsed - lastForceLocationPollElapsedMs >= 4_000L) {
                        lastForceLocationPollElapsedMs = nowElapsed
                        mainHandler.post {
                            seedImmediateCachedLocation()
                            try {
                                fusedClient?.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
                                    ?.addOnSuccessListener { loc ->
                                        if (loc != null) processLocationUpdate(loc, fromFused = true)
                                    }
                            } catch (_: Exception) {}
                        }
                    }
                }

                maybeTransmitCurrentSnapshot(forceIfIdleElapsed = true)
            } catch (_: Exception) {}
        }, 0L, 1L, TimeUnit.SECONDS)
    }

    override fun onLocationChanged(location: Location) {
        val isFused = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            location.provider == LocationManager.FUSED_PROVIDER
        processLocationUpdate(location, fromFused = isFused)
    }

    private fun processLocationUpdate(location: Location, fromFused: Boolean) {
        if (!isRunning || isStopping.get()) return
        val runnable = Runnable {
            if (!isRunning || isStopping.get()) return@Runnable
            if (!hasSyncedSchedule) {
                fetchWorkingHoursSchedule()
            }
            if (hasSyncedSchedule && !isWithinWorkingHours()) {
                mainHandler.post {
                    stopShiftAndGoOffline("Working hours ($workScheduleStart \u2013 $workScheduleEnd) have passed. Shift ended automatically.")
                }
                return@Runnable
            }
            val accepted = acceptAndFilterLocation(location, fromFused)
            if (accepted != null) {
                maybeTransmitCurrentSnapshot(forceIfIdleElapsed = false)
            }
        }
        val activeScheduler = scheduler
        if (activeScheduler != null && !activeScheduler.isShutdown) {
            activeScheduler.execute(runnable)
        } else {
            Thread(runnable).start()
        }
    }

    private fun isAcceptableStartupCache(loc: Location): Boolean {
        if (!loc.hasAccuracy() || !loc.accuracy.isFinite() || loc.accuracy <= 0f) return false
        if (loc.accuracy > MAX_STARTUP_CACHE_ACC_M) return false
        return getLocationAgeMs(loc) <= MAX_STARTUP_CACHE_AGE_MS
    }

    private fun getLocationAgeMs(loc: Location): Long {
        if (loc.elapsedRealtimeNanos > 0L) {
            return max(0L, (SystemClock.elapsedRealtimeNanos() - loc.elapsedRealtimeNanos) / 1_000_000L)
        }
        return max(0L, System.currentTimeMillis() - loc.time)
    }

    private fun acceptAndFilterLocation(location: Location, fromFused: Boolean): TelemetrySnapshot? {
        val lat = location.latitude
        val lng = location.longitude
        if (!lat.isFinite() || !lng.isFinite()) return null
        if (lat !in -90.0..90.0 || lng !in -180.0..180.0) return null
        if (abs(lat) < 1e-6 && abs(lng) < 1e-6) return null

        if (!location.hasAccuracy() || !location.accuracy.isFinite() || location.accuracy <= 0f) {
            return null
        }
        val acc = location.accuracy
        val ageMs = getLocationAgeMs(location)
        if (ageMs > MAX_LOCATION_AGE_MS) return null

        val nowElapsedMs = SystemClock.elapsedRealtime()
        val locElapsedMs = if (location.elapsedRealtimeNanos > 0L) {
            location.elapsedRealtimeNanos / 1_000_000L
        } else {
            max(0L, nowElapsedMs - ageMs)
        }

        val provider = location.provider ?: ""
        val isGpsLike = provider == LocationManager.GPS_PROVIDER || (fromFused && acc <= 25.0f)

        synchronized(gpsLock) {
            if (kalmanInitialized && locElapsedMs + 500L < lastAcceptedElapsedMs) {
                return null
            }

            val hasRecentLock = kalmanInitialized && (nowElapsedMs - lastAcceptedElapsedMs) <= 45_000L
            val maxAllowedAcc = if (hasRecentLock) MAX_LOCKED_ACCURACY_M else MAX_COLD_START_ACCURACY_M
            if (acc > maxAllowedAcc) {
                return null
            }

            if (provider == LocationManager.NETWORK_PROVIDER &&
                (hasValidFix && ((nowElapsedMs - lastGpsFixElapsedMs) <= 45_000L || lastRawAccuracyM <= 45.0f))
            ) {
                return null
            }
            if (hasRecentLock && lastRawAccuracyM <= 18.0f && acc > 32.0f && (locElapsedMs - lastAcceptedElapsedMs) < 15_000L) {
                return null
            }

            var wasResetToRelocation = false
            val hadPrevEstimate = kalmanInitialized
            val prevEstLat = estLat
            val prevEstLng = estLng

            if (kalmanInitialized) {
                val dtSec = ((locElapsedMs - lastAcceptedElapsedMs) / 1000.0).coerceIn(0.5, 600.0)
                val distFromEst = distanceMeters(estLat, estLng, lat, lng)
                val maxPlausible = max(35.0, dtSec * MAX_PLAUSIBLE_SPEED_MPS + acc + lastRawAccuracyM * 0.5)

                val coarseToFineRefinement =
                    lastRawAccuracyM >= 30.0f &&
                    acc <= 16.0f &&
                    distFromEst <= (lastRawAccuracyM * 2.5 + 80.0)

                if (distFromEst > maxPlausible && distFromEst > 60.0 && !coarseToFineRefinement) {
                    val prevCandidate = pendingJump
                    if (prevCandidate != null &&
                        (locElapsedMs - prevCandidate.elapsedMs) <= 15_000L &&
                        acc <= 38.0f
                    ) {
                        val candDtSec = ((locElapsedMs - prevCandidate.elapsedMs) / 1000.0).coerceIn(0.5, 30.0)
                        val distFromPending = distanceMeters(prevCandidate.lat, prevCandidate.lng, lat, lng)
                        if (distFromPending <= max(65.0, candDtSec * MAX_PLAUSIBLE_SPEED_MPS + acc * 2.0)) {
                            // Two consecutive spatially consistent fixes confirm real relocation (e.g. tunnel exit)
                            estLat = lat
                            estLng = lng
                            varianceM2 = max(9.0, (acc * acc).toDouble())
                            pendingJump = null
                            rawMotionWindow.clear()
                            lastHardwareSpeedMps = 0.0
                            lastHardwareSpeedElapsedMs = 0L
                            wasResetToRelocation = true
                        } else {
                            pendingJump = PendingJump(lat, lng, acc, locElapsedMs)
                            return null
                        }
                    } else {
                        pendingJump = if (acc <= 45.0f) PendingJump(lat, lng, acc, locElapsedMs) else null
                        return null
                    }
                } else {
                    pendingJump = null
                }
            }

            val hasDirectHardwareSpeed = provider != LocationManager.NETWORK_PROVIDER &&
                location.hasSpeed() &&
                location.speed.isFinite() &&
                location.speed in 0f..45f &&
                acc <= 65.0f
            val rawSpeedMps = if (hasDirectHardwareSpeed) location.speed.toDouble() else 0.0
            if (hasDirectHardwareSpeed) {
                lastHardwareSpeedMps = rawSpeedMps
                lastHardwareSpeedElapsedMs = locElapsedMs
            }

            val windowSpeedMps = updateAndComputeWindowSpeedMps(lat, lng, acc, locElapsedMs)
            val heldHardwareSpeedMps = if (!hasDirectHardwareSpeed &&
                acc <= 65.0f &&
                (locElapsedMs - lastHardwareSpeedElapsedMs) <= HARDWARE_SPEED_HOLD_MS &&
                lastHardwareSpeedMps >= 0.45
            ) {
                lastHardwareSpeedMps
            } else {
                0.0
            }

            val derivedSpeedMps = when {
                hasDirectHardwareSpeed && rawSpeedMps >= 0.45 -> rawSpeedMps
                hasDirectHardwareSpeed && rawSpeedMps < 0.25 && acc <= 15.0f ->
                    if (windowSpeedMps >= 1.4) windowSpeedMps else 0.0
                else -> max(heldHardwareSpeedMps, windowSpeedMps)
            }

            if (!kalmanInitialized) {
                estLat = lat
                estLng = lng
                varianceM2 = max(9.0, (acc * acc).toDouble())
                kalmanInitialized = true
            } else if (!wasResetToRelocation) {
                val dtSec = ((locElapsedMs - lastAcceptedElapsedMs) / 1000.0).coerceIn(0.5, 60.0)
                val stepDist = distanceMeters(estLat, estLng, lat, lng)
                val isStationaryJitter =
                    derivedSpeedMps < 0.7 &&
                    windowSpeedMps < 0.7 &&
                    stepDist < max(10.0, acc * 0.65)
                val qMps = if (isStationaryJitter) 0.25 else max(derivedSpeedMps, 2.5).coerceAtMost(32.0)
                varianceM2 += dtSec * qMps * qMps
                val measVar = max(9.0, (acc * acc).toDouble())
                val gain = (varianceM2 / (varianceM2 + measVar)).coerceIn(0.02, 0.98)

                estLat += gain * (lat - estLat)
                estLng += gain * (lng - estLng)
                varianceM2 *= (1.0 - gain)
            }

            lastAcceptedElapsedMs = locElapsedMs
            lastRawAccuracyM = acc
            if (isGpsLike) {
                lastGpsFixElapsedMs = nowElapsedMs
            }
            hasValidFix = true

            val roundedLat = (estLat * 1_000_000.0).roundToInt() / 1_000_000.0
            val roundedLng = (estLng * 1_000_000.0).roundToInt() / 1_000_000.0
            val filteredStepDist = if (hadPrevEstimate && !wasResetToRelocation) {
                distanceMeters(prevEstLat, prevEstLng, estLat, estLng)
            } else {
                0.0
            }

            val speedKmh = if (derivedSpeedMps < 0.55) {
                0
            } else {
                (derivedSpeedMps * 3.6).roundToInt().coerceIn(0, 140)
            }

            val windowBearingDeg = if (rawMotionWindow.size >= 2) {
                val oldest = rawMotionWindow.first()
                val newest = rawMotionWindow.last()
                if (distanceMeters(oldest.lat, oldest.lng, newest.lat, newest.lng) >= 3.5) {
                    computeBearingDeg(oldest.lat, oldest.lng, newest.lat, newest.lng)
                } else {
                    null
                }
            } else {
                null
            }

            when {
                speedKmh >= 3 && location.hasBearing() && location.bearing.isFinite() -> {
                    lastValidMovingHeading = ((location.bearing.roundToInt() % 360) + 360) % 360
                }
                hadPrevEstimate && !wasResetToRelocation && filteredStepDist >= 4.0 -> {
                    lastValidMovingHeading = computeBearingDeg(prevEstLat, prevEstLng, estLat, estLng)
                }
                windowBearingDeg != null -> {
                    lastValidMovingHeading = windowBearingDeg
                }
                hasSensorHeading -> {
                    lastValidMovingHeading = currentSensorHeadingDeg
                }
                location.hasBearing() && location.bearing.isFinite() -> {
                    lastValidMovingHeading = ((location.bearing.roundToInt() % 360) + 360) % 360
                }
            }

            val accuracyM = acc.roundToInt()
            val prevSpeedKmh = lastSpeedKmh
            lastLat = roundedLat
            lastLng = roundedLng
            lastSpeedKmh = speedKmh
            lastHeading = lastValidMovingHeading
            lastAccuracyM = accuracyM

            if ((nowElapsedMs - lastNotificationUpdateElapsedMs) >= 3_000L || (prevSpeedKmh == 0) != (speedKmh == 0)) {
                lastNotificationUpdateElapsedMs = nowElapsedMs
                val notifSub = "Speed: $speedKmh km/h \u00B7 \u00B1${accuracyM}m \u00B7 $packetCount sent"
                updateNotification("$busNumberLabel ($plateNumber) \u00B7 $driverName", notifSub)
            }

            return TelemetrySnapshot(
                lat = roundedLat,
                lng = roundedLng,
                speedKmh = speedKmh,
                headingDeg = lastValidMovingHeading,
                accuracyM = accuracyM
            )
        }
    }

    private fun updateAndComputeWindowSpeedMps(
        lat: Double,
        lng: Double,
        acc: Float,
        locElapsedMs: Long
    ): Double {
        if (acc <= 65.0f) {
            val lastSample = rawMotionWindow.lastOrNull()
            if (lastSample == null || (locElapsedMs - lastSample.elapsedMs) >= MIN_SPEED_SAMPLE_STEP_MS) {
                rawMotionWindow.addLast(RawMotionSample(lat, lng, acc, locElapsedMs))
            }
        }
        while (rawMotionWindow.size > 2 && (locElapsedMs - rawMotionWindow.first().elapsedMs) > SPEED_WINDOW_MS) {
            rawMotionWindow.removeFirst()
        }
        if (rawMotionWindow.size < 2) return 0.0

        val oldest = rawMotionWindow.first()
        val newest = rawMotionWindow.last()
        val spanSec = (newest.elapsedMs - oldest.elapsedMs) / 1000.0
        if (spanSec < MIN_SPEED_WINDOW_SPAN_MS / 1000.0) return 0.0

        val netDist = distanceMeters(oldest.lat, oldest.lng, newest.lat, newest.lng)
        var pathDist = 0.0
        var prevSample: RawMotionSample? = null
        for (sample in rawMotionWindow) {
            prevSample?.let { pathDist += distanceMeters(it.lat, it.lng, sample.lat, sample.lng) }
            prevSample = sample
        }
        val linearity = if (pathDist > 0.5) (netDist / pathDist).coerceIn(0.0, 1.0) else 0.0
        val noiseFloorM = max(4.5, (oldest.accuracyM + newest.accuracyM) * 0.24)
        val hasConsistentTravel = netDist > noiseFloorM && (linearity >= 0.56 || netDist >= max(10.0, acc * 0.85))
        if (!hasConsistentTravel) return 0.0

        return (netDist / spanSec).coerceIn(0.0, MAX_PLAUSIBLE_SPEED_MPS)
    }

    private fun maybeTransmitCurrentSnapshot(forceIfIdleElapsed: Boolean) {
        if (!isRunning || isStopping.get()) return
        val now = System.currentTimeMillis()

        val snap: TelemetrySnapshot
        val prevSendEpoch: Long
        synchronized(gpsLock) {
            if (!hasValidFix) return
            val roundedLat = (estLat * 1_000_000.0).roundToInt() / 1_000_000.0
            val roundedLng = (estLng * 1_000_000.0).roundToInt() / 1_000_000.0
            val accM = lastRawAccuracyM.roundToInt().coerceAtLeast(1)

            val elapsed = now - lastSendEpochMs
            val prevLat = lastSentLat
            val prevLng = lastSentLng
            val distSinceLastSend = if (prevLat != null && prevLng != null) {
                distanceMeters(prevLat, prevLng, roundedLat, roundedLng)
            } else {
                Double.MAX_VALUE
            }
            val isStationary = prevLat != null &&
                prevLng != null &&
                distSinceLastSend < STATIONARY_DEADBAND_M &&
                lastSpeedKmh < 3 &&
                (lastSentAccuracyM - accM) < 12
            val accuracyImprovedSharply = lastSendEpochMs > 0L &&
                (lastSentAccuracyM - accM) >= 15 &&
                elapsed >= 2_000L

            val shouldSend = when {
                lastSendEpochMs == 0L -> true
                accuracyImprovedSharply -> true
                forceIfIdleElapsed && elapsed >= ACTIVE_SEND_INTERVAL_MS -> true
                !forceIfIdleElapsed && elapsed >= 4_600L -> true
                else -> false
            }

            if (!shouldSend) return

            val txLat = if (isStationary && prevLat != null) prevLat else roundedLat
            val txLng = if (isStationary && prevLng != null) prevLng else roundedLng
            val txHeading = if (lastSpeedKmh < 3 && hasSensorHeading) currentSensorHeadingDeg else lastValidMovingHeading
            lastValidMovingHeading = txHeading
            lastHeading = txHeading
            lastLat = txLat
            lastLng = txLng

            prevSendEpoch = lastSendEpochMs
            lastSendEpochMs = now

            snap = TelemetrySnapshot(
                lat = txLat,
                lng = txLng,
                speedKmh = lastSpeedKmh,
                headingDeg = txHeading,
                accuracyM = accM
            )
        }

        val payload = JSONObject().apply {
            put("busNumber", busNumberLabel)
            put("plateNumber", plateNumber)
            put("driverName", driverName)
            put("clientId", clientId)
            put("routeId", routeId)
            put("routeName", routeName)
            put("lat", snap.lat)
            put("lng", snap.lng)
            put("speed", snap.speedKmh)
            put("heading", snap.headingDeg)
            put("accuracy", snap.accuracyM)
            put("timestamp", JSONObject().put(".sv", "timestamp"))
            put("status", "active")
        }

        val ok = putBusJsonToFirebase(busId, payload.toString())
        cloudSynced = ok
        if (ok) {
            synchronized(gpsLock) {
                lastSentLat = snap.lat
                lastSentLng = snap.lng
                lastSentAccuracyM = snap.accuracyM
            }
            packetCount += 1
            lastPingTime = SimpleDateFormat("hh:mm:ss a", Locale.US).format(Date(now))

            val notifSub = "Speed: ${snap.speedKmh} km/h \u00B7 \u00B1${snap.accuracyM}m \u00B7 $packetCount sent"
            updateNotification("$busNumberLabel ($plateNumber) \u00B7 $driverName", notifSub)
        } else {
            synchronized(gpsLock) {
                if (lastSendEpochMs == now) {
                    lastSendEpochMs = prevSendEpoch
                }
            }
        }
    }

    private fun distanceMeters(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
        val r = 6371000.0
        val dLat = Math.toRadians(lat2 - lat1)
        val dLng = Math.toRadians(lng2 - lng1)
        val a = sin(dLat / 2).pow(2.0) +
            cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) * sin(dLng / 2).pow(2.0)
        return r * 2 * atan2(sqrt(a), sqrt(1 - a))
    }

    private fun computeBearingDeg(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Int {
        val phi1 = Math.toRadians(lat1)
        val phi2 = Math.toRadians(lat2)
        val dLambda = Math.toRadians(lng2 - lng1)
        val y = sin(dLambda) * cos(phi2)
        val x = cos(phi1) * sin(phi2) - sin(phi1) * cos(phi2) * cos(dLambda)
        val deg = Math.toDegrees(atan2(y, x))
        return (((deg.roundToInt()) % 360) + 360) % 360
    }

    private fun fetchWorkingHoursSchedule() {
        var conn: HttpURLConnection? = null
        try {
            val url = URL("$RTDB_BASE_URL/trackingSchedule.json?t=${System.currentTimeMillis()}")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                useCaches = false
                setRequestProperty("Cache-Control", "no-cache")
                connectTimeout = 6000
                readTimeout = 6000
            }
            if (conn.responseCode in 200..299) {
                val serverDateMs = conn.date
                if (serverDateMs > 0L) {
                    serverClockOffsetMs = serverDateMs - System.currentTimeMillis()
                }
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                if (body.isNotBlank() && body != "null") {
                    val json = JSONObject(body)
                    val globalEnabled = json.optBoolean("enabled", true)
                    val clientObj = json.optJSONObject("byClient")?.optJSONObject(clientId)
                    val clientEnabled = clientObj?.optBoolean("enabled", true) ?: true
                    workScheduleEnabled = globalEnabled && clientEnabled
                    val targetJson = clientObj ?: json
                    targetJson.optString("start", "").trim().takeIf { it.isNotEmpty() && it != "null" }?.let {
                        workScheduleStart = it
                    }
                    targetJson.optString("end", "").trim().takeIf { it.isNotEmpty() && it != "null" }?.let {
                        workScheduleEnd = it
                    }
                    lastScheduleFetchEpochMs = System.currentTimeMillis()
                    scheduleFetchedAtMs = lastScheduleFetchEpochMs
                    hasSyncedSchedule = true
                }
            }
        } catch (_: Exception) {
        } finally {
            conn?.disconnect()
        }
    }

    private fun isWithinWorkingHours(): Boolean {
        if (!workScheduleEnabled) return true
        val cal = Calendar.getInstance().apply {
            timeInMillis = System.currentTimeMillis() + serverClockOffsetMs
        }
        val curMins = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
        val startMins = parseMinutes(workScheduleStart, 5 * 60)
        val endMins = parseMinutes(workScheduleEnd, 21 * 60)
        return if (startMins <= endMins) {
            curMins in startMins..endMins
        } else {
            curMins >= startMins || curMins <= endMins
        }
    }

    private fun parseMinutes(hhmm: String, fallback: Int): Int {
        val parts = hhmm.split(":")
        if (parts.size < 2) return fallback
        val h = parts[0].toIntOrNull() ?: return fallback
        val m = parts[1].toIntOrNull() ?: return fallback
        return h * 60 + m
    }

    @Synchronized
    private fun refreshFirebaseIdToken(): Boolean {
        val refresh = firebaseRefreshToken
        val key = firebaseApiKey
        if (refresh.isBlank() || key.isBlank()) return false
        var conn: HttpURLConnection? = null
        return try {
            val url = URL("https://securetoken.googleapis.com/v1/token?key=${URLEncoder.encode(key, "UTF-8")}")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 8000
                readTimeout = 8000
                setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=utf-8")
            }
            val formBody = "grant_type=refresh_token&refresh_token=${URLEncoder.encode(refresh, "UTF-8")}"
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(formBody)
                writer.flush()
            }
            if (conn.responseCode in 200..299) {
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                val json = JSONObject(body)
                val nextId = json.optString("id_token", "")
                val nextRefresh = json.optString("refresh_token", "")
                val expiresSec = json.optString("expires_in", "3600").toLongOrNull() ?: 3600L
                if (nextId.isNotBlank()) {
                    firebaseIdToken = nextId
                    if (nextRefresh.isNotBlank()) firebaseRefreshToken = nextRefresh
                    tokenExpiresAtEpochMs = System.currentTimeMillis() + ((expiresSec - 120L).coerceAtLeast(60L) * 1000L)
                    true
                } else {
                    false
                }
            } else {
                false
            }
        } catch (_: Exception) {
            false
        } finally {
            conn?.disconnect()
        }
    }

    private fun putBusJsonToFirebase(targetBusId: String, jsonBody: String, method: String = "PUT"): Boolean {
        val now = System.currentTimeMillis()
        if ((firebaseIdToken.isBlank() || (tokenExpiresAtEpochMs > 0L && now >= tokenExpiresAtEpochMs)) && firebaseRefreshToken.isNotBlank()) {
            refreshFirebaseIdToken()
        }
        val token = firebaseIdToken
        if (token.isBlank()) return false
        val encodedAuth = URLEncoder.encode(token, "UTF-8")
        val status = writeJsonToFirebaseWithStatus("$RTDB_BASE_URL/buses/$targetBusId.json?auth=$encodedAuth", jsonBody, method)
        if (status == 401 && refreshFirebaseIdToken()) {
            val nextAuth = URLEncoder.encode(firebaseIdToken, "UTF-8")
            return writeJsonToFirebaseWithStatus("$RTDB_BASE_URL/buses/$targetBusId.json?auth=$nextAuth", jsonBody, method) in 200..299
        }
        return status in 200..299
    }

    private fun writeJsonToFirebaseWithStatus(urlString: String, jsonBody: String, method: String): Int {
        var conn: HttpURLConnection? = null
        return try {
            val url = URL(urlString)
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = if (method == "PATCH") "POST" else method
                if (method == "PATCH") {
                    setRequestProperty("X-HTTP-Method-Override", "PATCH")
                }
                doOutput = true
                connectTimeout = 8000
                readTimeout = 8000
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(jsonBody)
                writer.flush()
            }
            conn.responseCode
        } catch (_: Exception) {
            -1
        } finally {
            conn?.disconnect()
        }
    }

    private fun patchOfflineToFirebaseSync(targetBusId: String) {
        try {
            val hadFix = synchronized(gpsLock) { hasValidFix }
            if (hadFix) {
                val payload = JSONObject().apply {
                    put("busNumber", busNumberLabel)
                    put("plateNumber", plateNumber)
                    put("driverName", driverName)
                    put("clientId", clientId)
                    put("routeId", routeId)
                    put("routeName", routeName)
                    put("lat", lastLat)
                    put("lng", lastLng)
                    put("speed", 0)
                    put("heading", lastHeading)
                    put("accuracy", lastAccuracyM)
                    put("timestamp", JSONObject().put(".sv", "timestamp"))
                    put("status", "offline")
                }
                putBusJsonToFirebase(targetBusId, payload.toString(), method = "PUT")
            } else {
                // Never overwrite a valid previously known location with (0.0, 0.0)
                val patchPayload = JSONObject().apply {
                    put("clientId", clientId)
                    put("speed", 0)
                    put("timestamp", JSONObject().put(".sv", "timestamp"))
                    put("status", "offline")
                }
                putBusJsonToFirebase(targetBusId, patchPayload.toString(), method = "PATCH")
            }
        } catch (_: Exception) {}
    }

    private fun stopShiftAndGoOffline(reason: String?) {
        if (isStopping.getAndSet(true)) return
        autoStoppedReason = reason
        isRunning = false
        cloudSynced = false
        val targetBus = busId
        stopAllLocationListeners()
        stopCompassSensorUpdates()
        scheduler?.shutdownNow()
        scheduler = null
        releaseWakeLock()
        Thread {
            try {
                patchOfflineToFirebaseSync(targetBus)
            } finally {
                mainHandler.post {
                    if (reason != null) {
                        postAutoStopNotification(reason)
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                    } else {
                        @Suppress("DEPRECATION")
                        stopForeground(true)
                    }
                    stopSelf()
                }
            }
        }.start()
    }

    private fun postAutoStopNotification(reason: String) {
        try {
            val openIntent = Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }
            val pendingIntent = PendingIntent.getActivity(this, 1, openIntent, pendingFlags)
            val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(this, CHANNEL_ID)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(this)
            }
            val alertNotif = builder
                .setContentTitle("$busNumberLabel \u00B7 Shift Ended Automatically")
                .setContentText(reason)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setOngoing(false)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .build()
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIFICATION_ID + 1, alertNotif)
        } catch (_: Exception) {}
    }

    override fun onDestroy() {
        if (isRunning && !isStopping.get()) {
            stopShiftAndGoOffline(null)
        } else {
            stopAllLocationListeners()
            stopCompassSensorUpdates()
            releaseWakeLock()
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    @Deprecated("Deprecated in Android API 29")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "BusTracker Active Duty GPS",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps bus GPS telemetry active while the phone screen is turned off."
                setShowBadge(false)
            }
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(title: String, text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val pendingIntent = PendingIntent.getActivity(this, 0, openIntent, pendingFlags)

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        return builder
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setContentIntent(pendingIntent)
            .build()
    }

    private fun updateNotification(title: String, text: String) {
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIFICATION_ID, buildNotification(title, text))
        } catch (_: Exception) {}
    }
}
