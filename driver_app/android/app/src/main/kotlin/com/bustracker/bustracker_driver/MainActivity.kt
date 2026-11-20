package com.bustracker.bustracker_driver

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {

    private val channelName = "com.bustracker.driver/service"
    private val permissionReqCode = 9201
    private var pendingPermissionResult: MethodChannel.Result? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, channelName)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "ensurePermissions" -> {
                        ensureLocationAndNotificationPermissions(result)
                    }
                    "isLocationServiceEnabled" -> {
                        result.success(isHighAccuracyLocationReady())
                    }
                    "openLocationSettings" -> {
                        try {
                            startActivity(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
                        } catch (_: Exception) {}
                        result.success(true)
                    }
                    "requestIgnoreBatteryOptimizations" -> {
                        requestIgnoreBatteryOptimizations()
                        result.success(true)
                    }
                    "startForegroundGps" -> {
                        val busId = call.argument<String>("busId") ?: "bus_01"
                        val busNumberLabel = call.argument<String>("busNumberLabel") ?: "Bus 01"
                        val plateNumber = call.argument<String>("plateNumber") ?: "NBD-4821"
                        val driverName = call.argument<String>("driverName") ?: "Mang Cardo"
                        val clientId = call.argument<String>("clientId") ?: "miracles-uv-express"
                        val routeId = call.argument<String>("routeId") ?: clientId
                        val routeName = call.argument<String>("routeName") ?: clientId
                        val firebaseIdToken = call.argument<String>("firebaseIdToken") ?: ""
                        val firebaseRefreshToken = call.argument<String>("firebaseRefreshToken") ?: ""
                        val firebaseApiKey = call.argument<String>("firebaseApiKey") ?: ""
                        val workEnabled = call.argument<Boolean>("workEnabled")
                        val workStart = call.argument<String>("workStart")
                        val workEnd = call.argument<String>("workEnd")

                        val intent = Intent(this, LocationForegroundService::class.java).apply {
                            action = LocationForegroundService.ACTION_START
                            putExtra("busId", busId)
                            putExtra("busNumberLabel", busNumberLabel)
                            putExtra("plateNumber", plateNumber)
                            putExtra("driverName", driverName)
                            putExtra("clientId", clientId)
                            putExtra("routeId", routeId)
                            putExtra("routeName", routeName)
                            putExtra("firebaseIdToken", firebaseIdToken)
                            putExtra("firebaseRefreshToken", firebaseRefreshToken)
                            putExtra("firebaseApiKey", firebaseApiKey)
                            if (workEnabled != null) {
                                putExtra("workEnabled", workEnabled)
                            }
                            if (!workStart.isNullOrBlank()) {
                                putExtra("workStart", workStart)
                            }
                            if (!workEnd.isNullOrBlank()) {
                                putExtra("workEnd", workEnd)
                            }
                        }

                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            startForegroundService(intent)
                        } else {
                            startService(intent)
                        }
                        result.success(true)
                    }
                    "stopForegroundGps" -> {
                        val intent = Intent(this, LocationForegroundService::class.java).apply {
                            action = LocationForegroundService.ACTION_STOP
                        }
                        startService(intent)
                        result.success(true)
                    }
                    "getTelemetryStatus" -> {
                        val map = mapOf(
                            "isRunning" to LocationForegroundService.isRunning,
                            "busId" to LocationForegroundService.busId,
                            "busNumberLabel" to LocationForegroundService.busNumberLabel,
                            "plateNumber" to LocationForegroundService.plateNumber,
                            "driverName" to LocationForegroundService.driverName,
                            "lat" to LocationForegroundService.lastLat,
                            "lng" to LocationForegroundService.lastLng,
                            "speedKmh" to LocationForegroundService.lastSpeedKmh,
                            "heading" to LocationForegroundService.lastHeading,
                            "accuracyM" to LocationForegroundService.lastAccuracyM,
                            "packetCount" to LocationForegroundService.packetCount,
                            "lastPingTime" to LocationForegroundService.lastPingTime,
                            "cloudSynced" to LocationForegroundService.cloudSynced,
                            "workStart" to LocationForegroundService.workScheduleStart,
                            "workEnd" to LocationForegroundService.workScheduleEnd,
                            "workEnabled" to LocationForegroundService.workScheduleEnabled,
                            "hasSyncedSchedule" to LocationForegroundService.hasSyncedSchedule,
                            "scheduleFetchedAt" to LocationForegroundService.scheduleFetchedAtMs,
                            "serverClockOffsetMs" to LocationForegroundService.serverClockOffsetMs,
                            "autoStoppedReason" to LocationForegroundService.autoStoppedReason
                        )
                        result.success(map)
                    }
                    else -> result.notImplemented()
                }
            }
    }

    private fun isHighAccuracyLocationReady(): Boolean {
        val lm = getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return false
        if (!LocationManagerCompat.isLocationEnabled(lm)) return false
        val hasGps = runCatching { lm.isProviderEnabled(LocationManager.GPS_PROVIDER) }.getOrDefault(false)
        val hasFused = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching { lm.isProviderEnabled(LocationManager.FUSED_PROVIDER) }.getOrDefault(false)
        } else {
            false
        }
        return hasGps || hasFused
    }

    private fun ensureLocationAndNotificationPermissions(result: MethodChannel.Result) {
        val needed = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.ACCESS_FINE_LOCATION)
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
            != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                needed.add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }

        if (needed.isEmpty()) {
            result.success(true)
            return
        }

        pendingPermissionResult = result
        ActivityCompat.requestPermissions(this, needed.toTypedArray(), permissionReqCode)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == permissionReqCode) {
            val fineGranted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.ACCESS_FINE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
            pendingPermissionResult?.success(fineGranted)
            pendingPermissionResult = null
        }
    }

    @SuppressLint("BatteryLife")
    private fun requestIgnoreBatteryOptimizations() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                if (!pm.isIgnoringBatteryOptimizations(packageName)) {
                    val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                        data = Uri.parse("package:$packageName")
                    }
                    startActivity(intent)
                }
            } catch (_: Exception) {}
        }
    }
}
