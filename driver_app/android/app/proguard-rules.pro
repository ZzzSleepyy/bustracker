# Flutter wrapper & plugin keep rules
-keep class io.flutter.app.** { *; }
-keep class io.flutter.plugin.** { *; }
-keep class io.flutter.util.** { *; }
-keep class io.flutter.view.** { *; }
-keep class io.flutter.** { *; }
-keep class io.flutter.plugins.** { *; }

# BusTracker native service & MainActivity
-keep class com.bustracker.bustracker_driver.** { *; }

# Google Play Services Location & ML Kit Barcode Scanner (mobile_scanner)
-keep class com.google.android.gms.location.** { *; }
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.libraries.barhopper.** { *; }
-keep class androidx.camera.** { *; }

-dontwarn io.flutter.**
-dontwarn androidx.camera.**
-dontwarn com.google.mlkit.**
-dontwarn dev.steenbakker.mobile_scanner.**
