import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  runApp(const BusTrackerDriverApp());
}

const String kFirebaseRtdbBase =
    'https://bustracker-ade78-default-rtdb.asia-southeast1.firebasedatabase.app';
const String kFirebaseWebApiKey = 'AIzaSyCydvGjdz6CajAzzuwAbCK6zh6n5OgSGE0';

class BusUnitInfo {
  final String id;
  final String label;
  final String plate;
  final String defaultDriver;

  const BusUnitInfo({
    required this.id,
    required this.label,
    required this.plate,
    required this.defaultDriver,
  });

  Map<String, dynamic> toJson() => {
        'id': id,
        'label': label,
        'plate': plate,
        'defaultDriver': defaultDriver,
      };

  factory BusUnitInfo.fromJson(Map<String, dynamic> json) {
    return BusUnitInfo(
      id: json['id'] as String? ?? 'bus_01',
      label: json['label'] as String? ?? 'Bus 01',
      plate: json['plate'] as String? ?? 'N/A',
      defaultDriver: json['defaultDriver'] as String? ?? '',
    );
  }
}

const List<BusUnitInfo> kDefaultFleetUnits = [
  BusUnitInfo(
    id: 'bus_01',
    label: 'Bus 01',
    plate: 'NBD-4821',
    defaultDriver: 'Mang Cardo',
  ),
  BusUnitInfo(
    id: 'bus_02',
    label: 'Bus 02',
    plate: 'NBC-9102',
    defaultDriver: '',
  ),
  BusUnitInfo(
    id: 'bus_03',
    label: 'Bus 03',
    plate: 'NAA-3310',
    defaultDriver: '',
  ),
  BusUnitInfo(
    id: 'bus_04',
    label: 'Bus 04',
    plate: 'NBZ-7714',
    defaultDriver: '',
  ),
];

class BusTrackerDriverApp extends StatelessWidget {
  const BusTrackerDriverApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'BusTracker Driver',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        scaffoldBackgroundColor: const Color(0xFF0A1224),
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF2563EB),
          primary: const Color(0xFF0F1F38),
          secondary: const Color(0xFF2563EB),
        ),
        useMaterial3: true,
      ),
      home: const DriverHomeScreen(),
    );
  }
}

class DriverHomeScreen extends StatefulWidget {
  const DriverHomeScreen({super.key});

  @override
  State<DriverHomeScreen> createState() => _DriverHomeScreenState();
}

class _DriverHomeScreenState extends State<DriverHomeScreen>
    with TickerProviderStateMixin {
  static const MethodChannel _serviceChannel =
      MethodChannel('com.bustracker.driver/service');

  List<BusUnitInfo> _fleetUnits = List.from(kDefaultFleetUnits);
  String _selectedBusId = 'bus_01';
  final Map<String, String> _driverNamesByBus = {};

  final TextEditingController _usernameController = TextEditingController();
  final TextEditingController _passwordController = TextEditingController();
  bool _isPasswordObscured = true;

  bool _isAuthenticated = false;
  String _authenticatedUid = '';
  int _authenticatedPinRevision = 0;
  String _authenticatedDriverName = '';
  String _authenticatedUsername = '';
  String _authenticatedClientId = 'miracles-uv-express';
  String _authenticatedClientName = 'Miracles UV Express';
  String _authenticatedRouteId = '';
  String _authenticatedRouteName = '';
  Map<String, dynamic>? _cachedRawTrackingSchedule;
  String _firebaseIdToken = '';
  String _firebaseRefreshToken = '';
  int _firebaseTokenExpiresAtMs = 0;

  bool _isDutyActive = false;
  bool _cloudSynced = false;
  int _speedKmh = 0;
  int _heading = 0;
  int _accuracyM = 0;
  int _packetCount = 0;
  String _lastPingTime = 'Waiting...';
  String _workStart = '05:00';
  String _workEnd = '21:00';
  bool _workEnabled = true;
  bool _hasSyncedSchedule = false;
  int _lastScheduleFetchMs = 0;
  int _serverClockOffsetMs = 0;
  bool _isAutoStoppingShift = false;
  String _autoStoppedBanner = '';

  Timer? _statusPollTimer;
  Timer? _schedulePollTimer;

  final MobileScannerController _scannerController = MobileScannerController();
  late AnimationController _laserAnimationController;
  late Animation<double> _laserPositionAnimation;
  late AnimationController _bgAnimationController;
  bool _isTorchOn = false;

  BusUnitInfo get _currentUnit => _fleetUnits.firstWhere(
        (u) => u.id == _selectedBusId,
        orElse: () =>
            _fleetUnits.isNotEmpty ? _fleetUnits.first : kDefaultFleetUnits.first,
      );

  @override
  void initState() {
    super.initState();
    _usernameController.clear();
    _passwordController.clear();

    _laserAnimationController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1800),
    );

    _laserPositionAnimation = Tween<double>(begin: 10, end: 180).animate(
      CurvedAnimation(
        parent: _laserAnimationController,
        curve: Curves.easeInOut,
      ),
    );

    _bgAnimationController = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 10),
    )..repeat();

    _initStateAndSyncFirebase();
    _statusPollTimer = Timer.periodic(
      const Duration(milliseconds: 800),
      (_) => _pollNativeServiceStatus(),
    );
    _schedulePollTimer = Timer.periodic(
      const Duration(seconds: 5),
      (_) => _fetchWorkingHoursScheduleOnly(),
    );
  }

  @override
  void dispose() {
    _laserAnimationController.dispose();
    _bgAnimationController.dispose();
    _scannerController.dispose();
    _statusPollTimer?.cancel();
    _schedulePollTimer?.cancel();
    _usernameController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _initStateAndSyncFirebase() async {
    final prefs = await SharedPreferences.getInstance();

    final cachedUnitsJson = prefs.getString('bt_cached_fleet_units');
    if (cachedUnitsJson != null) {
      try {
        final decoded = jsonDecode(cachedUnitsJson) as List<dynamic>;
        final loaded = decoded
            .map((item) => BusUnitInfo.fromJson(item as Map<String, dynamic>))
            .toList();
        if (loaded.isNotEmpty) {
          _fleetUnits = _mergeFleetUnits(loaded);
        }
      } catch (_) {}
    }

    final savedJson = prefs.getString('bt_driver_names_by_bus');
    if (savedJson != null) {
      try {
        final decoded = jsonDecode(savedJson) as Map<String, dynamic>;
        decoded.forEach((key, value) {
          if (value is String && value.trim().isNotEmpty) {
            _driverNamesByBus[key] = value.trim();
          }
        });
      } catch (_) {}
    }

    final lastBus = prefs.getString('bt_last_selected_bus');
    if (lastBus != null && _fleetUnits.any((u) => u.id == lastBus)) {
      _selectedBusId = lastBus;
    } else if (_fleetUnits.isNotEmpty) {
      _selectedBusId = _fleetUnits.first.id;
    }

    await _pollNativeServiceStatus();
    await _fetchFirebaseDriversAndSchedule();
  }

  List<BusUnitInfo> _mergeFleetUnits(List<BusUnitInfo> remoteUnits) {
    final Map<String, BusUnitInfo> map = {};
    for (final u in kDefaultFleetUnits) {
      map[u.id] = u;
    }
    for (final u in remoteUnits) {
      map[u.id] = u;
    }
    final list = map.values.toList();
    list.sort((a, b) => a.id.compareTo(b.id));
    return list;
  }

  String _normalizeDriverUsernameKey(String raw) {
    return raw
        .trim()
        .toLowerCase()
        .replaceAll(RegExp(r'[^a-z0-9._-]+'), '')
        .replaceAll(RegExp(r'^[._-]+|[._-]+$'), '');
  }

  String _deriveDriverAuthEmail(String rawIdentifier) {
    final trimmed = rawIdentifier.trim().toLowerCase();
    if (trimmed.contains('@')) return trimmed;
    final cleanKey = _normalizeDriverUsernameKey(trimmed);
    if (cleanKey.isEmpty) return '';
    return '$cleanKey@drivers.bustracker.app';
  }

  Future<String> _resolveActiveAuthEmail(
    String rawIdentifier, {
    String? preferredAuthEmail,
  }) async {
    final preferred = (preferredAuthEmail ?? '').trim().toLowerCase();
    if (preferred.contains('@')) return preferred;
    final trimmed = rawIdentifier.trim().toLowerCase();
    if (trimmed.contains('@')) return trimmed;

    final cleanKey = _normalizeDriverUsernameKey(trimmed);
    if (cleanKey.isEmpty) return '';

    try {
      final cacheBust = DateTime.now().millisecondsSinceEpoch;
      final routeUri = Uri.parse(
        '$kFirebaseRtdbBase/driverAuthRoutes/$cleanKey.json?t=$cacheBust',
      );
      final res = await http
          .get(
            routeUri,
            headers: const {
              'Cache-Control': 'no-cache',
              'Pragma': 'no-cache',
            },
          )
          .timeout(const Duration(seconds: 4));
      if (res.statusCode == 200 && res.body != 'null' && res.body.trim().isNotEmpty) {
        final decoded = jsonDecode(res.body);
        if (decoded is Map<String, dynamic>) {
          final routed = (decoded['authEmail'] ?? '').toString().trim().toLowerCase();
          if (routed.contains('@')) return routed;
        }
      }
    } catch (_) {}

    return _deriveDriverAuthEmail(cleanKey);
  }

  Future<Map<String, dynamic>> _signInDriverWithFirebaseAuth(
    String identifier,
    String password, {
    String? preferredAuthEmail,
  }) async {
    final email = await _resolveActiveAuthEmail(
      identifier,
      preferredAuthEmail: preferredAuthEmail,
    );
    if (email.isEmpty || password.trim().isEmpty) {
      return {'error': 'Username or password incorrect.'};
    }

    try {
      final authUri = Uri.parse(
        'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=$kFirebaseWebApiKey',
      );
      final authRes = await http
          .post(
            authUri,
            headers: const {'Content-Type': 'application/json; charset=utf-8'},
            body: jsonEncode({
              'email': email,
              'password': password.trim(),
              'returnSecureToken': true,
            }),
          )
          .timeout(const Duration(seconds: 9));

      if (authRes.statusCode != 200) {
        return {'error': 'Username or password incorrect.'};
      }

      final authData = jsonDecode(authRes.body);
      if (authData is! Map<String, dynamic>) {
        return {'error': 'Username or password incorrect.'};
      }

      final idToken = (authData['idToken'] ?? '').toString().trim();
      final refreshToken = (authData['refreshToken'] ?? '').toString().trim();
      final uid = (authData['localId'] ?? '').toString().trim();
      final expiresSec =
          int.tryParse((authData['expiresIn'] ?? '3600').toString()) ?? 3600;

      if (idToken.isEmpty || uid.isEmpty) {
        return {'error': 'Username or password incorrect.'};
      }

      final cacheBust = DateTime.now().millisecondsSinceEpoch;
      final dirUri = Uri.parse(
        '$kFirebaseRtdbBase/driverDirectory/$uid.json?auth=${Uri.encodeQueryComponent(idToken)}&t=$cacheBust',
      );
      final dirRes = await http
          .get(
            dirUri,
            headers: const {
              'Cache-Control': 'no-cache',
              'Pragma': 'no-cache',
            },
          )
          .timeout(const Duration(seconds: 7));

      if (dirRes.statusCode != 200 ||
          dirRes.body == 'null' ||
          dirRes.body.trim().isEmpty) {
        return {
          'error':
              'This driver account has no active bus assignment in Dashboard.',
        };
      }

      final dirDecoded = jsonDecode(dirRes.body);
      if (dirDecoded is! Map<String, dynamic> ||
          dirDecoded['active'] == false ||
          (dirDecoded['busId'] ?? '').toString().trim().isEmpty) {
        return {
          'error':
              'No bus is assigned to this driver account in Dashboard.',
        };
      }

      final dirAuthEmail =
          (dirDecoded['authEmail'] ?? '').toString().trim().toLowerCase();
      if (dirAuthEmail.isNotEmpty && dirAuthEmail != email.toLowerCase()) {
        return {
          'error':
              'Previous PIN or login was replaced in Dashboard. Use the new PIN or QR.',
        };
      }

      final rawRev = dirDecoded['pinRevision'];
      final pinRevision = rawRev is num
          ? rawRev.toInt()
          : (int.tryParse('${dirDecoded['updatedAt'] ?? 0}') ?? 0);

      final nowMs = DateTime.now().millisecondsSinceEpoch;
      final safeRefreshWindowSec = math.max(60, expiresSec - 120);

      return {
        'uid': uid,
        'idToken': idToken,
        'refreshToken': refreshToken,
        'expiresAtMs': nowMs + safeRefreshWindowSec * 1000,
        'pinRevision': pinRevision,
        'directory': dirDecoded,
      };
    } catch (_) {
      return {
        'error':
            'Could not reach Firebase Authentication. Check your internet connection.',
      };
    }
  }

  Future<void> _refreshFirebaseIdTokenIfNeeded() async {
    if (_firebaseRefreshToken.isEmpty) return;
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if (_firebaseIdToken.isNotEmpty &&
        _firebaseTokenExpiresAtMs > 0 &&
        nowMs < _firebaseTokenExpiresAtMs) {
      return;
    }

    try {
      final tokenUri = Uri.parse(
        'https://securetoken.googleapis.com/v1/token?key=$kFirebaseWebApiKey',
      );
      final res = await http
          .post(
            tokenUri,
            headers: const {
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body:
                'grant_type=refresh_token&refresh_token=${Uri.encodeQueryComponent(_firebaseRefreshToken)}',
          )
          .timeout(const Duration(seconds: 8));
      if (res.statusCode == 200) {
        final decoded = jsonDecode(res.body);
        if (decoded is Map<String, dynamic>) {
          final nextId = (decoded['id_token'] ?? '').toString().trim();
          final nextRefresh =
              (decoded['refresh_token'] ?? '').toString().trim();
          final expiresSec =
              int.tryParse((decoded['expires_in'] ?? '3600').toString()) ??
                  3600;
          if (nextId.isNotEmpty) {
            _firebaseIdToken = nextId;
            if (nextRefresh.isNotEmpty) _firebaseRefreshToken = nextRefresh;
            _firebaseTokenExpiresAtMs =
                nowMs + math.max(60, expiresSec - 120) * 1000;
          }
        }
      }
    } catch (_) {}
  }

  String _formatTime12h(String hhmm) {
    final parts = hhmm.split(':');
    if (parts.length < 2) return hhmm;
    final h = int.tryParse(parts[0].trim()) ?? 0;
    final m = int.tryParse(parts[1].trim()) ?? 0;
    final period = h >= 12 ? 'PM' : 'AM';
    final hour12 = (h % 12 == 0) ? 12 : (h % 12);
    final hhStr = hour12.toString().padLeft(2, '0');
    final mmStr = m.toString().padLeft(2, '0');
    return '$hhStr:$mmStr $period';
  }

  String _scheduleSummaryText() {
    if (!_workEnabled) {
      return '24/7 Tracking · Synced with Dashboard';
    }
    final statusLabel = _isWithinWorkingHours() ? 'Shift Open' : 'After Hours';
    return '$statusLabel · ${_formatTime12h(_workStart)} – ${_formatTime12h(_workEnd)}';
  }

  Future<void> _applyTrackingScheduleFromDecoded(
    Map<String, dynamic> decoded, {
    String? clientIdOverride,
  }) async {
    final targetClientId = (clientIdOverride ??
            (_isAuthenticated ? _authenticatedClientId : ''))
        .trim();
    final globalEnabled = decoded['enabled'] != false;
    Map<String, dynamic> activeMap = decoded;
    var clientEnabled = true;

    final byClientRaw = decoded['byClient'];
    if (targetClientId.isNotEmpty && byClientRaw is Map) {
      final clientEntry = byClientRaw[targetClientId];
      if (clientEntry is Map) {
        activeMap = Map<String, dynamic>.from(clientEntry);
        clientEnabled = activeMap['enabled'] != false;
      }
    }

    final rawStart = activeMap['start']?.toString().trim() ?? '';
    final rawEnd = activeMap['end']?.toString().trim() ?? '';
    final nextEnabled = globalEnabled && clientEnabled;
    final nextStart =
        (rawStart.isNotEmpty && rawStart != 'null') ? rawStart : _workStart;
    final nextEnd =
        (rawEnd.isNotEmpty && rawEnd != 'null') ? rawEnd : _workEnd;
    _lastScheduleFetchMs = DateTime.now().millisecondsSinceEpoch;
    _hasSyncedSchedule = true;
    if (mounted) {
      setState(() {
        _workEnabled = nextEnabled;
        _workStart = nextStart;
        _workEnd = nextEnd;
      });
    } else {
      _workEnabled = nextEnabled;
      _workStart = nextStart;
      _workEnd = nextEnd;
    }

    if (_isDutyActive && _hasSyncedSchedule && !_isWithinWorkingHours()) {
      await _autoEndShiftForAfterHours();
    }
  }

  int? _parseHttpDateMs(String? raw) {
    if (raw == null || raw.trim().isEmpty) return null;
    final match = RegExp(
      r'^[A-Za-z]+,\s+(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s+GMT$',
    ).firstMatch(raw.trim());
    if (match == null) return null;
    const months = {
      'jan': 1,
      'feb': 2,
      'mar': 3,
      'apr': 4,
      'may': 5,
      'jun': 6,
      'jul': 7,
      'aug': 8,
      'sep': 9,
      'oct': 10,
      'nov': 11,
      'dec': 12,
    };
    final day = int.tryParse(match.group(1)!);
    final month = months[match.group(2)!.toLowerCase()];
    final year = int.tryParse(match.group(3)!);
    final hour = int.tryParse(match.group(4)!);
    final minute = int.tryParse(match.group(5)!);
    final second = int.tryParse(match.group(6)!);
    if (day == null ||
        month == null ||
        year == null ||
        hour == null ||
        minute == null ||
        second == null) {
      return null;
    }
    return DateTime.utc(year, month, day, hour, minute, second)
        .millisecondsSinceEpoch;
  }

  Future<void> _fetchWorkingHoursScheduleOnly({
    String? clientIdOverride,
  }) async {
    try {
      final cacheBust = DateTime.now().millisecondsSinceEpoch;
      final scheduleRes = await http
          .get(
            Uri.parse('$kFirebaseRtdbBase/trackingSchedule.json?t=$cacheBust'),
            headers: const {
              'Cache-Control': 'no-cache',
              'Pragma': 'no-cache',
            },
          )
          .timeout(const Duration(seconds: 6));
      if (scheduleRes.statusCode == 200 && scheduleRes.body != 'null') {
        final serverMs = _parseHttpDateMs(scheduleRes.headers['date']);
        if (serverMs != null) {
          _serverClockOffsetMs =
              serverMs - DateTime.now().millisecondsSinceEpoch;
        }
        final decoded = jsonDecode(scheduleRes.body);
        if (decoded is Map<String, dynamic>) {
          _cachedRawTrackingSchedule = decoded;
          await _applyTrackingScheduleFromDecoded(
            decoded,
            clientIdOverride: clientIdOverride,
          );
        }
      }
    } catch (_) {}
    await _verifyActiveSessionNotRevoked();
  }

  Future<bool> _verifyActiveSessionNotRevoked() async {
    if (!_isAuthenticated || _authenticatedUid.isEmpty) return true;
    await _refreshFirebaseIdTokenIfNeeded();
    if (_firebaseIdToken.isEmpty) return true;
    try {
      final cacheBust = DateTime.now().millisecondsSinceEpoch;
      final dirUri = Uri.parse(
        '$kFirebaseRtdbBase/driverDirectory/$_authenticatedUid.json?auth=${Uri.encodeQueryComponent(_firebaseIdToken)}&t=$cacheBust',
      );
      final res = await http
          .get(
            dirUri,
            headers: const {
              'Cache-Control': 'no-cache',
              'Pragma': 'no-cache',
            },
          )
          .timeout(const Duration(seconds: 5));

      bool revoked = false;
      if (res.statusCode == 401) {
        _firebaseTokenExpiresAtMs = 0;
        await _refreshFirebaseIdTokenIfNeeded();
        return true;
      } else if (res.statusCode == 403) {
        revoked = true;
      } else if (res.statusCode == 200) {
        final rawBody = res.body.trim();
        if (rawBody == 'null' || rawBody.isEmpty) {
          revoked = true;
        } else {
          final decoded = jsonDecode(rawBody);
          if (decoded is! Map<String, dynamic> ||
              decoded['active'] == false ||
              (decoded['busId'] ?? '').toString().trim().isEmpty) {
            revoked = true;
          } else {
            final rawRev = decoded['pinRevision'];
            final remoteRev = rawRev is num
                ? rawRev.toInt()
                : (int.tryParse('${decoded['updatedAt'] ?? 0}') ?? 0);
            if (_authenticatedPinRevision > 0 &&
                remoteRev > _authenticatedPinRevision) {
              revoked = true;
            }
          }
        }
      }

      if (revoked) {
        if (_isDutyActive) {
          try {
            await _serviceChannel.invokeMethod('stopForegroundGps');
          } catch (_) {}
          if (mounted) {
            setState(() {
              _isDutyActive = false;
              _cloudSynced = false;
            });
          }
        }
        if (mounted) {
          _signOut();
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'Your Driver PIN or login was updated in Dashboard. Sign in with the new PIN or QR.',
              ),
              backgroundColor: Color(0xFFDC2626),
            ),
          );
        }
        return false;
      }
    } catch (_) {}
    return true;
  }

  Future<void> _autoEndShiftForAfterHours() async {
    if (_isAutoStoppingShift || !_isDutyActive) return;
    _isAutoStoppingShift = true;
    final reason =
        'Working hours (${_formatTime12h(_workStart)} – ${_formatTime12h(_workEnd)}) have passed. Shift ended automatically.';
    try {
      await _serviceChannel.invokeMethod('stopForegroundGps');
      if (mounted) {
        setState(() {
          _isDutyActive = false;
          _cloudSynced = false;
          _autoStoppedBanner = reason;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(reason),
            backgroundColor: const Color(0xFFDC2626),
          ),
        );
      }
      await _pollNativeServiceStatus();
    } catch (_) {
    } finally {
      _isAutoStoppingShift = false;
    }
  }

  Future<void> _fetchFirebaseDriversAndSchedule() async {
    await _fetchWorkingHoursScheduleOnly();

    try {
      final busesRes = await http
          .get(Uri.parse('$kFirebaseRtdbBase/buses.json'))
          .timeout(const Duration(seconds: 6));
      if (busesRes.statusCode == 200 && busesRes.body != 'null') {
        final decoded = jsonDecode(busesRes.body);
        final remoteUnits = _parseBusesFromFirebase(decoded);
        final existingExtra = _fleetUnits
            .where((u) => !kDefaultFleetUnits.any((d) => d.id == u.id))
            .toList();
        final merged = _mergeFleetUnits([...existingExtra, ...remoteUnits]);

        if (mounted) {
          setState(() {
            _fleetUnits = merged;
            if (!_isAuthenticated && !_fleetUnits.any((u) => u.id == _selectedBusId)) {
              _selectedBusId = _fleetUnits.first.id;
            }
          });
        }

        final prefs = await SharedPreferences.getInstance();
        final unitsJson = jsonEncode(merged.map((u) => u.toJson()).toList());
        await prefs.setString('bt_cached_fleet_units', unitsJson);
        await _persistDriverNamesMap();
      }
    } catch (_) {}
  }

  List<BusUnitInfo> _parseBusesFromFirebase(dynamic decoded) {
    final List<BusUnitInfo> units = [];

    void addBus(String key, dynamic val) {
      if (val is Map<String, dynamic>) {
        final rawSlot = key.replaceFirst(RegExp(r'^.*__'), '');
        final busNumber = (val['busNumber'] as String?) ??
            (val['label'] as String?) ??
            (val['name'] as String?) ??
            'Bus ${rawSlot.replaceAll('bus_', '').replaceAll('bus', '').replaceAll('_', ' ').trim().toUpperCase()}';
        final plate = (val['plateNumber'] as String?) ??
            (val['plate'] as String?) ??
            'N/A';
        final remoteDriver = (val['driverName'] as String?)?.trim() ??
            (val['driver'] as String?)?.trim() ??
            '';

        units.add(
          BusUnitInfo(
            id: key,
            label: busNumber.isEmpty ? 'Bus $key' : busNumber,
            plate: plate,
            defaultDriver: remoteDriver,
          ),
        );

        if (remoteDriver.isNotEmpty &&
            (_driverNamesByBus[key] == null || _driverNamesByBus[key]!.isEmpty)) {
          _driverNamesByBus[key] = remoteDriver;
        }
      }
    }

    if (decoded is Map<String, dynamic>) {
      decoded.forEach((k, v) {
        if (v != null) addBus(k, v);
      });
    } else if (decoded is List<dynamic>) {
      for (int i = 0; i < decoded.length; i++) {
        if (decoded[i] != null) {
          final key = 'bus_${(i + 1).toString().padLeft(2, '0')}';
          addBus(key, decoded[i]);
        }
      }
    }

    return units;
  }

  Future<void> _persistDriverNamesMap() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(
      'bt_driver_names_by_bus',
      jsonEncode(_driverNamesByBus),
    );
  }

  bool _isWithinWorkingHours() {
    if (!_workEnabled) return true;
    final effectiveNow = DateTime.fromMillisecondsSinceEpoch(
      DateTime.now().millisecondsSinceEpoch + _serverClockOffsetMs,
    );
    final curMins = effectiveNow.hour * 60 + effectiveNow.minute;
    final startMins = _parseHhMm(_workStart, 5 * 60);
    final endMins = _parseHhMm(_workEnd, 21 * 60);
    if (startMins <= endMins) {
      return curMins >= startMins && curMins <= endMins;
    }
    return curMins >= startMins || curMins <= endMins;
  }

  int _parseHhMm(String hhmm, int fallback) {
    final parts = hhmm.split(':');
    if (parts.length < 2) return fallback;
    final h = int.tryParse(parts[0]) ?? 0;
    final m = int.tryParse(parts[1]) ?? 0;
    return h * 60 + m;
  }

  Future<void> _pollNativeServiceStatus() async {
    try {
      final raw = await _serviceChannel.invokeMethod<Map<dynamic, dynamic>>(
        'getTelemetryStatus',
      );
      if (raw == null || !mounted) return;

      final running = raw['isRunning'] == true;
      final autoReason = raw['autoStoppedReason'] as String?;

      if (_isDutyActive && !running && autoReason != null) {
        _autoStoppedBanner = autoReason;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(autoReason),
            backgroundColor: const Color(0xFFDC2626),
          ),
        );
      }

      final svcSyncedSchedule = raw['hasSyncedSchedule'] == true;
      final svcFetchedAt = (raw['scheduleFetchedAt'] as int?) ?? 0;
      final svcOffset = raw['serverClockOffsetMs'];
      if (svcSyncedSchedule && svcOffset is int && svcFetchedAt >= _lastScheduleFetchMs) {
        _serverClockOffsetMs = svcOffset;
        _hasSyncedSchedule = true;
      }
      final nextBusId = (raw['busId'] as String?) ?? _selectedBusId;
      final nextDriver = (raw['driverName'] as String?)?.trim() ?? '';
      final nextSpeed = (raw['speedKmh'] as int?) ?? 0;
      final nextHeading = (raw['heading'] as int?) ?? 0;
      final nextAccuracy = (raw['accuracyM'] as int?) ?? 0;
      final nextPacketCount = (raw['packetCount'] as int?) ?? 0;
      final nextLastPing = (raw['lastPingTime'] as String?) ?? 'Waiting...';
      final nextCloudSynced = raw['cloudSynced'] == true;
      final nextWorkStart = (raw['workStart'] as String?) ?? _workStart;
      final nextWorkEnd = (raw['workEnd'] as String?) ?? _workEnd;
      final nextWorkEnabled = raw['workEnabled'] != false;

      final applySchedule =
          svcSyncedSchedule && svcFetchedAt >= _lastScheduleFetchMs;
      final busShouldUpdate =
          running && _fleetUnits.any((u) => u.id == nextBusId) && nextBusId != _selectedBusId;
      final driverShouldUpdate =
          running && nextDriver.isNotEmpty && _authenticatedDriverName.isEmpty;

      final hasChanged = running != _isDutyActive ||
          (running && !_isAuthenticated) ||
          busShouldUpdate ||
          driverShouldUpdate ||
          nextSpeed != _speedKmh ||
          nextHeading != _heading ||
          nextAccuracy != _accuracyM ||
          nextPacketCount != _packetCount ||
          nextLastPing != _lastPingTime ||
          nextCloudSynced != _cloudSynced ||
          (applySchedule &&
              (nextWorkStart != _workStart ||
                  nextWorkEnd != _workEnd ||
                  nextWorkEnabled != _workEnabled));

      if (!hasChanged) {
        _syncBackgroundAnimationState();
        return;
      }

      setState(() {
        _isDutyActive = running;
        if (running) {
          _isAuthenticated = true;
          if (_fleetUnits.any((u) => u.id == nextBusId)) {
            _selectedBusId = nextBusId;
          }
          if (nextDriver.isNotEmpty && _authenticatedDriverName.isEmpty) {
            _authenticatedDriverName = nextDriver;
          }
        }
        _speedKmh = nextSpeed;
        _heading = nextHeading;
        _accuracyM = nextAccuracy;
        _packetCount = nextPacketCount;
        _lastPingTime = nextLastPing;
        _cloudSynced = nextCloudSynced;
        if (applySchedule) {
          _workStart = nextWorkStart;
          _workEnd = nextWorkEnd;
          _workEnabled = nextWorkEnabled;
        }
      });
      _syncBackgroundAnimationState();

      if (running &&
          _isDutyActive &&
          _hasSyncedSchedule &&
          !_isWithinWorkingHours()) {
        await _autoEndShiftForAfterHours();
      }
    } catch (_) {}
  }

  void _syncBackgroundAnimationState() {
    if (_isDutyActive) {
      if (_bgAnimationController.isAnimating) {
        _bgAnimationController.stop();
      }
      if (_laserAnimationController.isAnimating) {
        _laserAnimationController.stop();
      }
    } else {
      if (!_bgAnimationController.isAnimating) {
        _bgAnimationController.repeat();
      }
    }
  }

  Future<String?> _verifyAndLoginWithFirebase() async {
    final rawUsername = _usernameController.text.trim();
    final password = _passwordController.text.trim();

    if (rawUsername.isEmpty) {
      return 'Please enter your Driver Username from the Dashboard.';
    }
    if (password.isEmpty) {
      return 'Please enter your Access Password from the Dashboard.';
    }

    final results = await Future.wait<dynamic>([
      _signInDriverWithFirebaseAuth(rawUsername, password),
      _fetchWorkingHoursScheduleOnly(),
    ]);
    final authResult = results[0] as Map<String, dynamic>;
    if (authResult['error'] != null) {
      return authResult['error'].toString();
    }

    final directory = authResult['directory'] as Map<String, dynamic>;
    final assignedBusId = (directory['busId'] ?? '').toString().trim();
    if (assignedBusId.isEmpty) {
      return 'No bus is assigned to "$rawUsername" in the Dashboard. Assign a bus in Dashboard → Driver Login first.';
    }

    final resolvedDriverName =
        (directory['driverName'] ?? '').toString().trim().isNotEmpty
            ? (directory['driverName'] as String).trim()
            : rawUsername;
    final resolvedUsername =
        (directory['username'] ?? '').toString().trim().isNotEmpty
            ? (directory['username'] as String).trim()
            : rawUsername;
    final resolvedClientId =
        (directory['clientId'] ?? 'miracles-uv-express').toString().trim();
    final resolvedClientName =
        (directory['clientName'] ?? resolvedClientId).toString().trim();
    final resolvedRouteId = (directory['routeId'] ?? '').toString().trim().isNotEmpty
        ? (directory['routeId']).toString().trim()
        : resolvedClientId;
    final resolvedRouteName = (directory['routeName'] ?? '').toString().trim().isNotEmpty
        ? (directory['routeName']).toString().trim()
        : resolvedClientName;
    final assignedBusNumber = (directory['busNumber'] ?? '').toString().trim();
    final assignedPlate = (directory['plateNumber'] ?? '').toString().trim();

    if (_cachedRawTrackingSchedule != null) {
      await _applyTrackingScheduleFromDecoded(
        _cachedRawTrackingSchedule!,
        clientIdOverride: resolvedClientId,
      );
    } else {
      await _fetchWorkingHoursScheduleOnly(clientIdOverride: resolvedClientId);
    }

    await _assignAuthenticatedBus(
      busId: assignedBusId,
      busNumber: assignedBusNumber,
      plateNumber: assignedPlate,
      driverName: resolvedDriverName,
    );

    setState(() {
      _firebaseIdToken = (authResult['idToken'] ?? '').toString();
      _firebaseRefreshToken = (authResult['refreshToken'] ?? '').toString();
      _firebaseTokenExpiresAtMs = (authResult['expiresAtMs'] as int?) ?? 0;
      _authenticatedUid = (authResult['uid'] ?? '').toString();
      _authenticatedPinRevision = (authResult['pinRevision'] as int?) ?? 0;
      _authenticatedDriverName = resolvedDriverName;
      _authenticatedUsername = resolvedUsername;
      _authenticatedClientId = resolvedClientId;
      _authenticatedClientName = resolvedClientName;
      _authenticatedRouteId = resolvedRouteId;
      _authenticatedRouteName = resolvedRouteName;
      _isAuthenticated = true;
    });

    _usernameController.clear();
    _passwordController.clear();

    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Authenticated: $_authenticatedDriverName · ${_currentUnit.label} ($_authenticatedClientName)',
          ),
          backgroundColor: const Color(0xFF059669),
        ),
      );
    }

    return null;
  }

  Future<void> _applyScannedQrPayload(String raw) async {
    String? detectedBusId;
    String? detectedUsername;
    String? detectedPin;
    String? detectedAuthEmail;

    try {
      final js = jsonDecode(raw);
      if (js is Map<String, dynamic>) {
        detectedBusId = (js['bus'] ?? js['busId'])?.toString();
        detectedUsername = (js['user'] ?? js['username'])?.toString();
        detectedPin = (js['pin'] ?? js['password'])?.toString();
        detectedAuthEmail = js['authEmail']?.toString();
      }
    } catch (_) {}

    if (detectedBusId == null) {
      try {
        final uri = Uri.parse(raw);
        if (uri.queryParameters.isNotEmpty) {
          detectedBusId =
              uri.queryParameters['bus'] ?? uri.queryParameters['busId'];
          detectedUsername =
              uri.queryParameters['user'] ?? uri.queryParameters['username'];
          detectedPin =
              uri.queryParameters['pin'] ?? uri.queryParameters['password'];
          detectedAuthEmail = uri.queryParameters['authEmail'];
        }
      } catch (_) {}
    }

    if (detectedBusId == null ||
        detectedBusId.trim().isEmpty ||
        detectedUsername == null ||
        detectedUsername.trim().isEmpty ||
        detectedPin == null ||
        detectedPin.trim().isEmpty) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Invalid or unauthenticated QR code. Generate an updated Bus QR from the Dashboard.',
          ),
          backgroundColor: Color(0xFFDC2626),
        ),
      );
      return;
    }

    final results = await Future.wait<dynamic>([
      _signInDriverWithFirebaseAuth(
        detectedUsername,
        detectedPin,
        preferredAuthEmail: detectedAuthEmail,
      ),
      _fetchWorkingHoursScheduleOnly(),
    ]);
    final authResult = results[0] as Map<String, dynamic>;
    if (authResult['error'] != null) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'QR authentication failed. Please generate a fresh Bus QR from the Dashboard.',
          ),
          backgroundColor: Color(0xFFDC2626),
        ),
      );
      return;
    }

    final directory = authResult['directory'] as Map<String, dynamic>;
    final finalBusId = (directory['busId'] ?? '').toString().trim();
    if (finalBusId.isEmpty || finalBusId != detectedBusId.trim()) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'QR bus assignment does not match the verified driver record in Dashboard.',
          ),
          backgroundColor: Color(0xFFDC2626),
        ),
      );
      return;
    }

    final finalDriverName =
        (directory['driverName'] ?? 'Driver').toString().trim();
    final finalUsername =
        (directory['username'] ?? detectedUsername).toString().trim();
    final finalClientId =
        (directory['clientId'] ?? 'miracles-uv-express').toString().trim();
    final finalClientName =
        (directory['clientName'] ?? finalClientId).toString().trim();
    final finalRouteId = (directory['routeId'] ?? '').toString().trim().isNotEmpty
        ? (directory['routeId']).toString().trim()
        : finalClientId;
    final finalRouteName = (directory['routeName'] ?? '').toString().trim().isNotEmpty
        ? (directory['routeName']).toString().trim()
        : finalClientName;
    final finalBusNumber =
        (directory['busNumber'] ?? '').toString().trim();
    final finalPlate =
        (directory['plateNumber'] ?? '').toString().trim();

    if (_cachedRawTrackingSchedule != null) {
      await _applyTrackingScheduleFromDecoded(
        _cachedRawTrackingSchedule!,
        clientIdOverride: finalClientId,
      );
    } else {
      await _fetchWorkingHoursScheduleOnly(clientIdOverride: finalClientId);
    }

    await _assignAuthenticatedBus(
      busId: finalBusId,
      busNumber: finalBusNumber,
      plateNumber: finalPlate,
      driverName: finalDriverName,
    );

    setState(() {
      _firebaseIdToken = (authResult['idToken'] ?? '').toString();
      _firebaseRefreshToken = (authResult['refreshToken'] ?? '').toString();
      _firebaseTokenExpiresAtMs = (authResult['expiresAtMs'] as int?) ?? 0;
      _authenticatedUid = (authResult['uid'] ?? '').toString();
      _authenticatedPinRevision = (authResult['pinRevision'] as int?) ?? 0;
      _authenticatedDriverName = finalDriverName;
      _authenticatedUsername = finalUsername;
      _authenticatedClientId = finalClientId;
      _authenticatedClientName = finalClientName;
      _authenticatedRouteId = finalRouteId;
      _authenticatedRouteName = finalRouteName;
      _isAuthenticated = true;
    });

    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          'QR Verified: $finalDriverName · ${_currentUnit.label} ($finalClientName)',
        ),
        backgroundColor: const Color(0xFF059669),
      ),
    );
  }

  Future<void> _assignAuthenticatedBus({
    required String busId,
    String? busNumber,
    String? plateNumber,
    required String driverName,
  }) async {
    final existingIdx = _fleetUnits.indexWhere((u) => u.id == busId);
    final rawSlot = busId.replaceFirst(RegExp(r'^.*__'), '');
    final rawNum =
        rawSlot.replaceAll('bus_', '').replaceAll('_', ' ').trim().toUpperCase();
    final fallbackLabel = rawNum.isEmpty ? 'Bus Unit' : 'Bus $rawNum';
    final cleanLabel =
        (busNumber ?? '').trim().isNotEmpty ? busNumber!.trim() : null;
    final cleanPlate = (plateNumber ?? '').trim().isNotEmpty &&
            plateNumber!.trim().toUpperCase() != 'N/A'
        ? plateNumber.trim()
        : null;

    if (existingIdx == -1) {
      final newUnit = BusUnitInfo(
        id: busId,
        label: cleanLabel ?? fallbackLabel,
        plate: cleanPlate ?? 'N/A',
        defaultDriver: driverName,
      );
      if (mounted) {
        setState(() {
          _fleetUnits = [..._fleetUnits, newUnit]
            ..sort((a, b) => a.id.compareTo(b.id));
        });
      } else {
        _fleetUnits.add(newUnit);
      }
    } else if (cleanLabel != null || cleanPlate != null) {
      final prev = _fleetUnits[existingIdx];
      final updated = BusUnitInfo(
        id: prev.id,
        label: cleanLabel ?? prev.label,
        plate: cleanPlate ?? prev.plate,
        defaultDriver: driverName.isNotEmpty ? driverName : prev.defaultDriver,
      );
      if (mounted) {
        setState(() {
          _fleetUnits[existingIdx] = updated;
        });
      } else {
        _fleetUnits[existingIdx] = updated;
      }
    }

    if (mounted) {
      setState(() {
        _selectedBusId = busId;
      });
    } else {
      _selectedBusId = busId;
    }

    _driverNamesByBus[busId] = driverName;
    await _persistDriverNamesMap();

    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('bt_last_selected_bus', busId);
  }

  void _signOut() {
    _usernameController.clear();
    _passwordController.clear();
    setState(() {
      _isAuthenticated = false;
      _authenticatedUid = '';
      _authenticatedPinRevision = 0;
      _authenticatedDriverName = '';
      _authenticatedUsername = '';
      _authenticatedClientId = 'miracles-uv-express';
      _authenticatedClientName = 'Miracles UV Express';
      _authenticatedRouteId = '';
      _authenticatedRouteName = '';
      _autoStoppedBanner = '';
      _firebaseIdToken = '';
      _firebaseRefreshToken = '';
      _firebaseTokenExpiresAtMs = 0;
    });
    final cached = _cachedRawTrackingSchedule;
    if (cached != null) {
      _applyTrackingScheduleFromDecoded(cached, clientIdOverride: '');
    }
  }

  void _openUsernamePasswordModal() {
    String? modalError;
    bool isCheckingFirebase = false;

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (ctx) {
        return StatefulBuilder(
          builder: (context, setModalState) {
            Future<void> submitModalLogin() async {
              if (isCheckingFirebase) return;
              setModalState(() {
                isCheckingFirebase = true;
                modalError = null;
              });

              final err = await _verifyAndLoginWithFirebase();
              if (!ctx.mounted) return;

              if (err != null) {
                setModalState(() {
                  isCheckingFirebase = false;
                  modalError = err;
                });
              } else {
                Navigator.of(ctx).pop();
              }
            }

            final bottomSafe = MediaQuery.paddingOf(context).bottom;
            final keyboardInset = MediaQuery.viewInsetsOf(context).bottom;
            return Padding(
              padding: EdgeInsets.fromLTRB(
                24,
                20,
                24,
                (keyboardInset > 0 ? keyboardInset + 20 : bottomSafe + 24),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Center(
                    child: Container(
                      width: 38,
                      height: 4,
                      decoration: BoxDecoration(
                        color: const Color(0x330F1F38),
                        borderRadius: BorderRadius.circular(2),
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    'Driver Login',
                    style: TextStyle(
                      fontSize: 22,
                      fontWeight: FontWeight.w800,
                      color: Color(0xFF0F1F38),
                    ),
                  ),
                  const SizedBox(height: 4),
                  const Text(
                    'Enter the Driver Username & Password assigned in your Dashboard',
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w500,
                      color: Color(0xFF647794),
                    ),
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    'DRIVER USERNAME',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                      color: Color(0xFF647794),
                      letterSpacing: 0.6,
                    ),
                  ),
                  const SizedBox(height: 6),
                  TextField(
                    controller: _usernameController,
                    autocorrect: false,
                    textInputAction: TextInputAction.next,
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF0F1F38),
                    ),
                    decoration: InputDecoration(
                      hintText: 'Enter Dashboard Username',
                      prefixIcon:
                          const Icon(Icons.person_outline_rounded, size: 20),
                      filled: true,
                      fillColor: const Color(0xFFF8FAFD),
                      contentPadding: const EdgeInsets.symmetric(
                        horizontal: 14,
                        vertical: 12,
                      ),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(8),
                        borderSide: const BorderSide(color: Color(0x2E0F1F38)),
                      ),
                    ),
                  ),
                  const SizedBox(height: 14),
                  const Text(
                    'ACCESS PASSWORD',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                      color: Color(0xFF647794),
                      letterSpacing: 0.6,
                    ),
                  ),
                  const SizedBox(height: 6),
                  TextField(
                    controller: _passwordController,
                    obscureText: _isPasswordObscured,
                    onSubmitted: (_) => submitModalLogin(),
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF0F1F38),
                    ),
                    decoration: InputDecoration(
                      hintText: 'Enter Dashboard Password',
                      prefixIcon:
                          const Icon(Icons.lock_outline_rounded, size: 20),
                      suffixIcon: IconButton(
                        icon: Icon(
                          _isPasswordObscured
                              ? Icons.visibility_off_outlined
                              : Icons.visibility_outlined,
                          size: 20,
                        ),
                        onPressed: () {
                          setModalState(() {
                            _isPasswordObscured = !_isPasswordObscured;
                          });
                        },
                      ),
                      filled: true,
                      fillColor: const Color(0xFFF8FAFD),
                      contentPadding: const EdgeInsets.symmetric(
                        horizontal: 14,
                        vertical: 12,
                      ),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(8),
                        borderSide: const BorderSide(color: Color(0x2E0F1F38)),
                      ),
                    ),
                  ),
                  if (modalError != null) ...[
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 10,
                      ),
                      decoration: BoxDecoration(
                        color: const Color(0x14DC2626),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: const Color(0x4DDC2626)),
                      ),
                      child: Row(
                        children: [
                          const Icon(
                            Icons.error_outline_rounded,
                            color: Color(0xFFDC2626),
                            size: 18,
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              modalError!,
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w700,
                                color: Color(0xFFDC2626),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 20),
                  ElevatedButton(
                    style: ElevatedButton.styleFrom(
                      backgroundColor: const Color(0xFF0F1F38),
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(vertical: 16),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(999),
                      ),
                      elevation: 0,
                    ),
                    onPressed: isCheckingFirebase ? null : submitModalLogin,
                    child: isCheckingFirebase
                        ? const SizedBox(
                            height: 18,
                            width: 18,
                            child: CircularProgressIndicator(
                              strokeWidth: 2.2,
                              color: Colors.white,
                            ),
                          )
                        : const Text(
                            'Log in →',
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                  ),
                ],
              ),
            );
          },
        );
      },
    );
  }

  void _openCameraQrScannerModal() {
    _laserAnimationController.repeat(reverse: true);
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (ctx) {
        final bottomSafe = MediaQuery.paddingOf(ctx).bottom;
        return Padding(
          padding: EdgeInsets.fromLTRB(20, 16, 20, bottomSafe + 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  width: 38,
                  height: 4,
                  decoration: BoxDecoration(
                    color: const Color(0x330F1F38),
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
              const SizedBox(height: 16),
              const Text(
                'Scan Bus QR Code',
                style: TextStyle(
                  fontSize: 20,
                  fontWeight: FontWeight.w800,
                  color: Color(0xFF0F1F38),
                ),
              ),
              const SizedBox(height: 14),
              Container(
                height: 220,
                clipBehavior: Clip.antiAlias,
                decoration: BoxDecoration(
                  color: const Color(0xFF0F1F38),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: const Color(0xFF2563EB), width: 1.5),
                ),
                child: Stack(
                  children: [
                    MobileScanner(
                      controller: _scannerController,
                      onDetect: (capture) {
                        for (final barcode in capture.barcodes) {
                          final raw = barcode.rawValue;
                          if (raw != null && raw.trim().isNotEmpty) {
                            Navigator.of(ctx).pop();
                            _applyScannedQrPayload(raw.trim());
                            break;
                          }
                        }
                      },
                    ),
                    Center(
                      child: Container(
                        width: 160,
                        height: 160,
                        decoration: BoxDecoration(
                          border: Border.all(
                            color: const Color(0xFF059669),
                            width: 2.5,
                          ),
                          borderRadius: BorderRadius.circular(12),
                        ),
                      ),
                    ),
                    AnimatedBuilder(
                      animation: _laserPositionAnimation,
                      builder: (context, child) {
                        return Positioned(
                          top: _laserPositionAnimation.value,
                          left: 20,
                          right: 20,
                          child: Container(
                            height: 2,
                            decoration: const BoxDecoration(
                              color: Color(0xFF059669),
                              boxShadow: [
                                BoxShadow(
                                  color: Color(0xFF059669),
                                  blurRadius: 8,
                                  spreadRadius: 2,
                                ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
                    Positioned(
                      top: 10,
                      right: 10,
                      child: IconButton(
                        style: IconButton.styleFrom(
                          backgroundColor: const Color(0xAA0F1F38),
                        ),
                        icon: Icon(
                          _isTorchOn
                              ? Icons.flash_on_rounded
                              : Icons.flash_off_rounded,
                          color: Colors.white,
                          size: 20,
                        ),
                        onPressed: () {
                          _scannerController.toggleTorch();
                          setState(() {
                            _isTorchOn = !_isTorchOn;
                          });
                        },
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    ).whenComplete(() {
      if (mounted) {
        _laserAnimationController.stop();
      }
    });
  }

  Future<void> _startDutyAndForegroundService() async {
    if (!_isAuthenticated) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Please log in with your Dashboard credentials first.'),
          backgroundColor: Color(0xFFDC2626),
        ),
      );
      return;
    }

    await _fetchWorkingHoursScheduleOnly();
    if (!mounted) return;
    final stillValid = await _verifyActiveSessionNotRevoked();
    if (!mounted || !stillValid) return;

    if (!_isWithinWorkingHours()) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Working hours (${_formatTime12h(_workStart)} – ${_formatTime12h(_workEnd)}) have passed. Shift cannot start outside working hours.',
          ),
          backgroundColor: const Color(0xFFDC2626),
        ),
      );
      return;
    }

    if (_autoStoppedBanner.isNotEmpty && mounted) {
      setState(() {
        _autoStoppedBanner = '';
      });
    }

    final driverName = _authenticatedDriverName.trim().isNotEmpty
        ? _authenticatedDriverName.trim()
        : (_driverNamesByBus[_selectedBusId] ?? 'Driver');
    _driverNamesByBus[_selectedBusId] = driverName;
    await _persistDriverNamesMap();

    final granted = await _serviceChannel.invokeMethod<bool>(
          'ensurePermissions',
        ) ??
        false;
    if (!granted) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Precise Location permission is required (not Approximate) for accurate Bus GPS tracking.',
          ),
          backgroundColor: Color(0xFFDC2626),
        ),
      );
      return;
    }

    final gpsReady = await _serviceChannel.invokeMethod<bool>(
          'isLocationServiceEnabled',
        ) ??
        true;
    if (!gpsReady) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: const Text(
            'Phone GPS / Location is turned off. Please enable Location before starting duty.',
          ),
          backgroundColor: const Color(0xFFDC2626),
          action: SnackBarAction(
            label: 'Settings',
            textColor: Colors.white,
            onPressed: () {
              _serviceChannel.invokeMethod('openLocationSettings');
            },
          ),
        ),
      );
      return;
    }

    await _refreshFirebaseIdTokenIfNeeded();
    if (_firebaseIdToken.isEmpty) {
      _signOut();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Session expired. Please log in again before starting duty.'),
          backgroundColor: Color(0xFFDC2626),
        ),
      );
      return;
    }

    await _serviceChannel.invokeMethod('requestIgnoreBatteryOptimizations');

    final unit = _currentUnit;
    final activeClientId = _authenticatedClientId.isNotEmpty
        ? _authenticatedClientId
        : 'miracles-uv-express';
    final activeRouteId = _authenticatedRouteId.isNotEmpty
        ? _authenticatedRouteId
        : activeClientId;
    final activeRouteName = _authenticatedRouteName.isNotEmpty
        ? _authenticatedRouteName
        : (_authenticatedClientName.isNotEmpty
            ? _authenticatedClientName
            : activeClientId);
    await _serviceChannel.invokeMethod('startForegroundGps', {
      'busId': unit.id,
      'busNumberLabel': unit.label,
      'plateNumber': unit.plate,
      'driverName': driverName,
      'clientId': activeClientId,
      'routeId': activeRouteId,
      'routeName': activeRouteName,
      'firebaseIdToken': _firebaseIdToken,
      'firebaseRefreshToken': _firebaseRefreshToken,
      'firebaseApiKey': kFirebaseWebApiKey,
      'workEnabled': _workEnabled,
      'workStart': _workStart,
      'workEnd': _workEnd,
    });

    await _pollNativeServiceStatus();
  }

  Future<void> _stopDutyAndForegroundService() async {
    await _serviceChannel.invokeMethod('stopForegroundGps');
    await _pollNativeServiceStatus();
  }

  String _cardinalDirection(int deg) {
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return dirs[((deg % 360) / 45).round() % 8];
  }

  @override
  Widget build(BuildContext context) {
    final withinHours = _isWithinWorkingHours();
    final unit = _currentUnit;
    final showBottomSheet = !_isDutyActive && !_isAuthenticated;
    final bottomInset = MediaQuery.paddingOf(context).bottom;
    final horizontalSafe = MediaQuery.paddingOf(context).horizontal;

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle(
        statusBarColor: Colors.transparent,
        statusBarIconBrightness: Brightness.light,
        statusBarBrightness: Brightness.dark,
        systemNavigationBarColor: Colors.transparent,
        systemNavigationBarDividerColor: Colors.transparent,
        systemNavigationBarContrastEnforced: false,
        systemNavigationBarIconBrightness:
            showBottomSheet ? Brightness.dark : Brightness.light,
      ),
      child: Scaffold(
        backgroundColor: const Color(0xFF0A1224),
        body: Stack(
          fit: StackFit.expand,
          children: [
            Positioned.fill(
              child: IgnorePointer(
                child: RepaintBoundary(
                  child: _isDutyActive
                      ? const CustomPaint(
                          painter: _FlowingRoutesBackgroundPainter(
                            progress: 0.0,
                            showMovingLines: false,
                          ),
                        )
                      : AnimatedBuilder(
                          animation: _bgAnimationController,
                          builder: (context, _) {
                            return CustomPaint(
                              painter: _FlowingRoutesBackgroundPainter(
                                progress: _bgAnimationController.value,
                                showMovingLines: true,
                              ),
                            );
                          },
                        ),
                ),
              ),
            ),
            SafeArea(
              top: true,
              left: false,
              right: false,
              bottom: false,
              child: showBottomSheet
                  ? _DriverLoginEntryStage(
                      bottomInset: bottomInset,
                      horizontalSafe: horizontalSafe,
                      onLoginPressed: _openUsernamePasswordModal,
                      onScanQrPressed: _openCameraQrScannerModal,
                    )
                  : Column(
                      children: [
                        Padding(
                          padding: EdgeInsets.symmetric(
                            horizontal: 20 + horizontalSafe / 2,
                            vertical: 12,
                          ),
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              const Row(
                                children: [
                                  Text(
                                    'BusTracker®',
                                    style: TextStyle(
                                      fontWeight: FontWeight.w800,
                                      fontSize: 18,
                                      color: Colors.white,
                                      letterSpacing: -0.4,
                                    ),
                                  ),
                                  SizedBox(width: 8),
                                  Text(
                                    'DRIVER',
                                    style: TextStyle(
                                      fontSize: 11,
                                      fontWeight: FontWeight.w800,
                                      color: Color(0xFF60A5FA),
                                      letterSpacing: 0.9,
                                    ),
                                  ),
                                ],
                              ),
                              if (_isAuthenticated && !_isDutyActive)
                                TextButton(
                                  onPressed: _signOut,
                                  child: const Text(
                                    'Log Out',
                                    style: TextStyle(
                                      fontWeight: FontWeight.w700,
                                      color: Color(0xFFF87171),
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ),
                        Expanded(
                          child: _isDutyActive
                              ? Center(
                                  child: SingleChildScrollView(
                                    padding: EdgeInsets.fromLTRB(
                                      18 + horizontalSafe / 2,
                                      8,
                                      18 + horizontalSafe / 2,
                                      18 + bottomInset,
                                    ),
                                    child: ConstrainedBox(
                                      constraints:
                                          const BoxConstraints(maxWidth: 420),
                                      child: _buildActiveHudCard(unit),
                                    ),
                                  ),
                                )
                              : Center(
                                  child: SingleChildScrollView(
                                    padding: EdgeInsets.fromLTRB(
                                      18 + horizontalSafe / 2,
                                      8,
                                      18 + horizontalSafe / 2,
                                      18 + bottomInset,
                                    ),
                                    child: ConstrainedBox(
                                      constraints:
                                          const BoxConstraints(maxWidth: 420),
                                      child: _buildDutySetupCard(
                                        unit,
                                        withinHours,
                                      ),
                                    ),
                                  ),
                                ),
                        ),
                      ],
                    ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildDutySetupCard(BusUnitInfo unit, bool withinHours) {
    final displayDriver = _authenticatedDriverName.trim().isNotEmpty
        ? _authenticatedDriverName.trim()
        : (_driverNamesByBus[unit.id] ?? 'Driver');
    final displaySubtitle = _authenticatedUsername.trim().isNotEmpty
        ? '@$_authenticatedUsername · $_authenticatedClientName'
        : 'Verified · $_authenticatedClientName ($_authenticatedClientId)';

    return Container(
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0x1F0F1F38)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x120F1F38),
            blurRadius: 28,
            offset: Offset(0, 10),
          ),
        ],
      ),
      child: Padding(
        padding: const EdgeInsets.all(22),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Row(
                      children: [
                        const CircleAvatar(
                          radius: 18,
                          backgroundColor: Color(0xFFF1F5F9),
                          child: Icon(
                            Icons.person_rounded,
                            color: Color(0xFF0F1F38),
                            size: 20,
                          ),
                        ),
                        const SizedBox(width: 10),
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              displayDriver,
                              style: const TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w800,
                                color: Color(0xFF0F1F38),
                              ),
                            ),
                            Text(
                              displaySubtitle,
                              style: const TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                                color: Color(0xFF059669),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                    TextButton(
                      onPressed: _signOut,
                      child: const Text(
                        'Switch Driver',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          color: Color(0xFFDC2626),
                        ),
                      ),
                    ),
                  ],
                ),

                const SizedBox(height: 16),
                const Divider(height: 1, color: Color(0x1A0F1F38)),
                const SizedBox(height: 16),

                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text(
                      'ASSIGNED BUS UNIT',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w800,
                        color: Color(0xFF647794),
                        letterSpacing: 0.6,
                      ),
                    ),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(
                        !_workEnabled
                            ? '24/7 Tracking'
                            : (withinHours
                                ? 'Open · ${_formatTime12h(_workStart)}–${_formatTime12h(_workEnd)}'
                                : 'After Hours · ${_formatTime12h(_workStart)}–${_formatTime12h(_workEnd)}'),
                        textAlign: TextAlign.right,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                          color: !_workEnabled
                              ? const Color(0xFF2563EB)
                              : (withinHours
                                  ? const Color(0xFF059669)
                                  : const Color(0xFFDC2626)),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 14,
                    vertical: 13,
                  ),
                  decoration: BoxDecoration(
                    color: const Color(0xFFF4F7FB),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: const Color(0x260F1F38)),
                  ),
                  child: Row(
                    children: [
                      Container(
                        width: 40,
                        height: 40,
                        decoration: BoxDecoration(
                          color: const Color(0xFF0F1F38),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: const Icon(
                          Icons.directions_bus_rounded,
                          color: Colors.white,
                          size: 20,
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Flexible(
                                  child: Text(
                                    unit.label,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(
                                      fontSize: 15.5,
                                      fontWeight: FontWeight.w800,
                                      color: Color(0xFF0F1F38),
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 7,
                                    vertical: 2.5,
                                  ),
                                  decoration: BoxDecoration(
                                    color: Colors.white,
                                    borderRadius: BorderRadius.circular(6),
                                    border: Border.all(
                                      color: const Color(0x240F1F38),
                                    ),
                                  ),
                                  child: Text(
                                    unit.plate,
                                    style: const TextStyle(
                                      fontSize: 10.5,
                                      fontWeight: FontWeight.w800,
                                      color: Color(0xFF334155),
                                      letterSpacing: 0.4,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                            const SizedBox(height: 3),
                            Text(
                              'Assigned to ${_authenticatedUsername.isNotEmpty ? "@$_authenticatedUsername" : displayDriver} · $_authenticatedClientName',
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                fontSize: 11.5,
                                fontWeight: FontWeight.w600,
                                color: Color(0xFF647794),
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 4,
                        ),
                        decoration: BoxDecoration(
                          color: const Color(0x16059669),
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: const Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.lock_outline_rounded,
                              size: 12,
                              color: Color(0xFF059669),
                            ),
                            SizedBox(width: 4),
                            Text(
                              'ASSIGNED',
                              style: TextStyle(
                                fontSize: 10,
                                fontWeight: FontWeight.w800,
                                color: Color(0xFF059669),
                                letterSpacing: 0.4,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),

                const SizedBox(height: 16),

                if (_autoStoppedBanner.isNotEmpty) ...[
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: const Color(0x14DC2626),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: const Color(0x4DDC2626)),
                    ),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Icon(
                          Icons.schedule_outlined,
                          size: 18,
                          color: Color(0xFFDC2626),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _autoStoppedBanner,
                            style: const TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                              color: Color(0xFFB91C1C),
                              height: 1.3,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                ] else
                  const SizedBox(height: 4),

                ElevatedButton.icon(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF0F1F38),
                    foregroundColor: Colors.white,
                    padding: const EdgeInsets.symmetric(vertical: 16),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(999),
                    ),
                    elevation: 0,
                  ),
                  onPressed: _startDutyAndForegroundService,
                  icon: const Icon(Icons.play_arrow_rounded, size: 20),
                  label: const Text(
                    'Start Duty & Enable GPS →',
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
      ),
    );
  }

  Widget _buildActiveHudCard(BusUnitInfo unit) {
    final driver = _authenticatedDriverName.trim().isNotEmpty
        ? _authenticatedDriverName.trim()
        : (_driverNamesByBus[unit.id] ?? 'Driver');

    return Container(
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0x1F0F1F38)),
        boxShadow: const [
          BoxShadow(
            color: Color(0x120F1F38),
            blurRadius: 28,
            offset: Offset(0, 10),
          ),
        ],
      ),
      child: Padding(
        padding: const EdgeInsets.all(22),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 5,
                  ),
                  decoration: BoxDecoration(
                    color: const Color(0x1A059669),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: const Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.circle, size: 8, color: Color(0xFF059669)),
                      SizedBox(width: 6),
                      Text(
                        'GPS ACTIVE',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w800,
                          color: Color(0xFF059669),
                        ),
                      ),
                    ],
                  ),
                ),
                Text(
                  _cloudSynced ? '● Cloud Live' : '● Syncing...',
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w700,
                    color: _cloudSynced
                        ? const Color(0xFF059669)
                        : const Color(0xFF2563EB),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Icon(
                  !_workEnabled
                      ? Icons.all_inclusive_rounded
                      : Icons.schedule_rounded,
                  size: 13.5,
                  color: !_workEnabled
                      ? const Color(0xFF2563EB)
                      : (_isWithinWorkingHours()
                          ? const Color(0xFF059669)
                          : const Color(0xFFDC2626)),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    _scheduleSummaryText(),
                    style: const TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w600,
                      color: Color(0xFF647794),
                    ),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: const Color(0xFFF8FAFD),
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: const Color(0x1F0F1F38)),
              ),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        unit.label,
                        style: const TextStyle(
                          fontSize: 19,
                          fontWeight: FontWeight.w800,
                          color: Color(0xFF0F1F38),
                        ),
                      ),
                      const SizedBox(height: 3),
                      Text(
                        '$driver · ${unit.plate}',
                        style: const TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: Color(0xFF647794),
                        ),
                      ),
                    ],
                  ),
                  Column(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Text(
                        '$_speedKmh',
                        style: const TextStyle(
                          fontSize: 32,
                          fontWeight: FontWeight.w800,
                          color: Color(0xFF2563EB),
                          height: 1,
                        ),
                      ),
                      const Text(
                        'KM/H',
                        style: TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.w800,
                          color: Color(0xFF647794),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
            GridView.count(
              crossAxisCount: 2,
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              childAspectRatio: 2.3,
              mainAxisSpacing: 8,
              crossAxisSpacing: 8,
              children: [
                _metricTile(
                  'GPS ACCURACY',
                  _accuracyM > 0 ? '±${_accuracyM}m' : 'Acquiring...',
                ),
                _metricTile(
                  'HEADING',
                  '$_heading° ${_cardinalDirection(_heading)}',
                ),
                _metricTile('LAST PING', _lastPingTime),
                _metricTile('PACKETS SENT', '$_packetCount sent'),
              ],
            ),
            const SizedBox(height: 16),
            OutlinedButton(
              style: OutlinedButton.styleFrom(
                foregroundColor: const Color(0xFFDC2626),
                backgroundColor: const Color(0x14DC2626),
                side: const BorderSide(color: Color(0x59DC2626)),
                padding: const EdgeInsets.symmetric(vertical: 14),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8),
                ),
              ),
              onPressed: _stopDutyAndForegroundService,
              child: const Text(
                'End Shift & Go Offline',
                style: TextStyle(
                  fontSize: 14.5,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _metricTile(String label, String value) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: const Color(0x1F0F1F38)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(
            label,
            style: const TextStyle(
              fontSize: 10,
              fontWeight: FontWeight.w800,
              color: Color(0xFF647794),
              letterSpacing: 0.6,
            ),
          ),
          const SizedBox(height: 3),
          Text(
            value,
            style: const TextStyle(
              fontSize: 13.5,
              fontWeight: FontWeight.w800,
              color: Color(0xFF0F1F38),
            ),
          ),
        ],
      ),
    );
  }
}

class _FlowingRoutesBackgroundPainter extends CustomPainter {
  final double progress;
  final bool showMovingLines;

  const _FlowingRoutesBackgroundPainter({
    required this.progress,
    this.showMovingLines = true,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width;
    final h = size.height;

    final bgRect = Offset.zero & size;
    final bgPaint = Paint()
      ..shader = const LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: [
          Color(0xFF0A1224),
          Color(0xFF09152B),
          Color(0xFF070E1C),
        ],
      ).createShader(bgRect);
    canvas.drawRect(bgRect, bgPaint);

    _drawLineCuts(canvas, size);

    if (!showMovingLines) {
      return;
    }

    final t = progress;
    final breath = math.sin(t * math.pi * 2);
    final rightRibbonPath = _buildCenteredRibbonPath(w, h, breath, side: 1);
    final leftRibbonPath = _buildCenteredRibbonPath(w, h, breath, side: -1);

    _drawMovingLineRail(
      canvas,
      size,
      leftRibbonPath,
      const [
        Color(0x2838BDF8),
        Color(0x55818CF8),
        Color(0x282DD4BF),
      ],
      width: 1.25,
    );
    _drawMovingLineRail(
      canvas,
      size,
      rightRibbonPath,
      const [
        Color(0x3022D3EE),
        Color(0x6638BDF8),
        Color(0x456366F1),
        Color(0x352DD4BF),
      ],
      width: 1.45,
    );

    _drawCometPulse(
      canvas,
      rightRibbonPath,
      progress: t,
      tailFraction: 0.20,
      headColor: const Color(0xFF67E8F9),
      tailColor: const Color(0xFF3B82F6),
    );
    _drawCometPulse(
      canvas,
      rightRibbonPath,
      progress: (t + 0.50) % 1.0,
      tailFraction: 0.18,
      headColor: const Color(0xFF93C5FD),
      tailColor: const Color(0xFF6366F1),
    );
    _drawCometPulse(
      canvas,
      leftRibbonPath,
      progress: (t + 0.25) % 1.0,
      tailFraction: 0.20,
      headColor: const Color(0xFF5EEAD4),
      tailColor: const Color(0xFF0EA5E9),
      reverse: true,
    );
    _drawCometPulse(
      canvas,
      leftRibbonPath,
      progress: (t + 0.75) % 1.0,
      tailFraction: 0.18,
      headColor: const Color(0xFF93C5FD),
      tailColor: const Color(0xFF4F46E5),
      reverse: true,
    );
  }

  void _drawLineCuts(Canvas canvas, Size size) {
    const double cellSize = 40.0;
    final minorPaint = Paint()
      ..color = const Color(0x1460A5FA)
      ..strokeWidth = 0.75;
    final majorPaint = Paint()
      ..color = const Color(0x2660A5FA)
      ..strokeWidth = 0.9;
    final tickPaint = Paint()
      ..color = const Color(0x3D93C5FD)
      ..strokeWidth = 1.0;

    final centerX = size.width * 0.5;
    final centerY = size.height * 0.5;
    final halfCols = (centerX / cellSize).ceil();
    final halfRows = (centerY / cellSize).ceil();

    for (int i = -halfCols; i <= halfCols; i++) {
      final x = centerX + i * cellSize;
      final isMajor = i % 4 == 0;
      canvas.drawLine(
        Offset(x, 0),
        Offset(x, size.height),
        isMajor ? majorPaint : minorPaint,
      );
    }

    for (int j = -halfRows; j <= halfRows; j++) {
      final y = centerY + j * cellSize;
      final isMajor = j % 4 == 0;
      canvas.drawLine(
        Offset(0, y),
        Offset(size.width, y),
        isMajor ? majorPaint : minorPaint,
      );
    }

    const double tickHalf = 3.5;
    for (int i = -halfCols; i <= halfCols; i++) {
      if (i % 4 != 0) continue;
      final x = centerX + i * cellSize;
      for (int j = -halfRows; j <= halfRows; j++) {
        if (j % 4 != 0) continue;
        final y = centerY + j * cellSize;
        canvas.drawLine(
          Offset(x - tickHalf, y),
          Offset(x + tickHalf, y),
          tickPaint,
        );
        canvas.drawLine(
          Offset(x, y - tickHalf),
          Offset(x, y + tickHalf),
          tickPaint,
        );
      }
    }
  }

  Path _buildCenteredRibbonPath(
    double w,
    double h,
    double breath, {
    required int side,
  }) {
    final cx = w * 0.5;
    final bowX = cx + side * w * 0.28 + side * breath * 4.0;
    final shoulderX = cx + side * w * 0.08 + side * breath * 1.5;

    return Path()
      ..moveTo(cx - side * w * 0.16, -h * 0.08)
      ..cubicTo(
        cx - side * w * 0.16,
        h * 0.04,
        cx - side * w * 0.08,
        h * 0.13,
        cx,
        h * 0.20,
      )
      ..cubicTo(
        shoulderX,
        h * 0.27,
        bowX,
        h * 0.33,
        bowX,
        h * 0.41,
      )
      ..cubicTo(
        bowX,
        h * 0.49,
        shoulderX,
        h * 0.55,
        cx,
        h * 0.62,
      )
      ..cubicTo(
        cx - side * w * 0.08,
        h * 0.69,
        cx - side * w * 0.16,
        h * 0.80,
        cx - side * w * 0.16,
        h * 1.08,
      );
  }

  void _drawMovingLineRail(
    Canvas canvas,
    Size size,
    Path path,
    List<Color> colors, {
    required double width,
  }) {
    final shader = LinearGradient(
      begin: Alignment.topCenter,
      end: Alignment.bottomCenter,
      colors: colors,
    ).createShader(Offset.zero & size);

    canvas.drawPath(
      path,
      Paint()
        ..shader = shader
        ..style = PaintingStyle.stroke
        ..strokeWidth = width
        ..strokeCap = StrokeCap.round,
    );
  }

  void _drawCometPulse(
    Canvas canvas,
    Path path, {
    required double progress,
    required double tailFraction,
    required Color headColor,
    required Color tailColor,
    bool reverse = false,
  }) {
    final metrics = path.computeMetrics().toList();
    if (metrics.isEmpty) return;
    final metric = metrics.first;
    final totalLen = metric.length;
    if (totalLen <= 0) return;

    final tailLen = totalLen * tailFraction;
    final sweepTotal = totalLen + tailLen;
    final double rawHeadOffset;
    final double startDist;
    final double endDist;

    if (!reverse) {
      rawHeadOffset = sweepTotal * progress;
      startDist = (rawHeadOffset - tailLen).clamp(0.0, totalLen);
      endDist = rawHeadOffset.clamp(0.0, totalLen);
    } else {
      rawHeadOffset = totalLen - sweepTotal * progress;
      startDist = rawHeadOffset.clamp(0.0, totalLen);
      endDist = (rawHeadOffset + tailLen).clamp(0.0, totalLen);
    }

    final headDist = reverse ? startDist : endDist;
    final tailDist = reverse ? endDist : startDist;
    final headTangent = metric.getTangentForOffset(headDist);
    final tailTangent = metric.getTangentForOffset(tailDist);
    if (headTangent == null || tailTangent == null) return;

    if (endDist > startDist + 2) {
      final subPath = metric.extractPath(startDist, endDist);
      final trailShader = ui.Gradient.linear(
        tailTangent.position,
        headTangent.position,
        [
          tailColor.withValues(alpha: 0.0),
          tailColor.withValues(alpha: 0.52),
          headColor.withValues(alpha: 0.96),
        ],
        const [0.0, 0.55, 1.0],
      );

      canvas.drawPath(
        subPath,
        Paint()
          ..shader = trailShader
          ..style = PaintingStyle.stroke
          ..strokeWidth = 5.5
          ..strokeCap = StrokeCap.round
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5),
      );
      canvas.drawPath(
        subPath,
        Paint()
          ..shader = trailShader
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.2
          ..strokeCap = StrokeCap.round,
      );
    }

    if (rawHeadOffset >= 0.0 && rawHeadOffset <= totalLen) {
      final pos = headTangent.position;
      canvas.drawCircle(
        pos,
        10,
        Paint()
          ..color = headColor.withValues(alpha: 0.32)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 7),
      );
      canvas.drawCircle(
        pos,
        3.4,
        Paint()..color = headColor,
      );
      canvas.drawCircle(
        pos,
        1.4,
        Paint()..color = Colors.white,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _FlowingRoutesBackgroundPainter oldDelegate) {
    if (oldDelegate.showMovingLines != showMovingLines) return true;
    if (!showMovingLines) return false;
    return oldDelegate.progress != progress;
  }
}

class _DriverLoginEntryStage extends StatefulWidget {
  final double bottomInset;
  final double horizontalSafe;
  final VoidCallback onLoginPressed;
  final VoidCallback onScanQrPressed;

  const _DriverLoginEntryStage({
    required this.bottomInset,
    required this.horizontalSafe,
    required this.onLoginPressed,
    required this.onScanQrPressed,
  });

  @override
  State<_DriverLoginEntryStage> createState() => _DriverLoginEntryStageState();
}

class _DriverLoginEntryStageState extends State<_DriverLoginEntryStage>
    with SingleTickerProviderStateMixin {
  late final AnimationController _entryController;
  late final Animation<double> _wordOpacity;
  late final Animation<double> _wordScale;
  late final Animation<double> _pinPop;
  late final Animation<double> _pinOpacity;
  late final Animation<double> _heroShift;
  late final Animation<double> _topBarOpacity;
  late final Animation<double> _subProgress;
  late final Animation<double> _sheetSlide;
  late final Animation<double> _btn1Progress;
  late final Animation<double> _btn2Progress;
  bool _hasStarted = false;

  @override
  void initState() {
    super.initState();
    _entryController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1320),
    );

    _wordOpacity = CurvedAnimation(
      parent: _entryController,
      curve: const Interval(0.03, 0.28, curve: Curves.easeOut),
    );
    _wordScale = Tween<double>(begin: 0.95, end: 1.0).animate(
      CurvedAnimation(
        parent: _entryController,
        curve: const Interval(0.03, 0.30, curve: Curves.easeOutCubic),
      ),
    );

    _pinPop = CurvedAnimation(
      parent: _entryController,
      curve: const Interval(0.20, 0.56, curve: Curves.easeOutBack),
    );
    _pinOpacity = CurvedAnimation(
      parent: _entryController,
      curve: const Interval(0.20, 0.31, curve: Curves.easeOut),
    );

    _heroShift = CurvedAnimation(
      parent: _entryController,
      curve: const Interval(0.54, 0.95, curve: Curves.easeOutCubic),
    );
    _topBarOpacity = CurvedAnimation(
      parent: _entryController,
      curve: const Interval(0.64, 0.92, curve: Curves.easeOut),
    );
    _subProgress = CurvedAnimation(
      parent: _entryController,
      curve: const Interval(0.67, 0.94, curve: Curves.easeOutCubic),
    );
    _sheetSlide = CurvedAnimation(
      parent: _entryController,
      curve: const Interval(0.56, 0.96, curve: Curves.easeOutCubic),
    );
    _btn1Progress = CurvedAnimation(
      parent: _entryController,
      curve: const Interval(0.70, 0.94, curve: Curves.easeOutCubic),
    );
    _btn2Progress = CurvedAnimation(
      parent: _entryController,
      curve: const Interval(0.76, 1.0, curve: Curves.easeOutCubic),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_hasStarted) {
      _hasStarted = true;
      if (MediaQuery.disableAnimationsOf(context)) {
        _entryController.value = 1.0;
      } else {
        _entryController.forward();
      }
    }
  }

  @override
  void dispose() {
    _entryController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _entryController,
      builder: (context, _) {
        final heroDy = (1.0 - _heroShift.value) * 86.0;
        final subDy = (1.0 - _subProgress.value) * 8.0;
        final sheetDy = (1.0 - _sheetSlide.value) * 210.0;
        final btn1Dy = (1.0 - _btn1Progress.value) * 8.0;
        final btn2Dy = (1.0 - _btn2Progress.value) * 8.0;

        return Column(
          children: [
            Opacity(
              opacity: _topBarOpacity.value.clamp(0.0, 1.0),
              child: Padding(
                padding: EdgeInsets.symmetric(
                  horizontal: 20 + widget.horizontalSafe / 2,
                  vertical: 12,
                ),
                child: const Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Row(
                      children: [
                        Text(
                          'BusTracker®',
                          style: TextStyle(
                            fontWeight: FontWeight.w800,
                            fontSize: 18,
                            color: Colors.white,
                            letterSpacing: -0.4,
                          ),
                        ),
                        SizedBox(width: 8),
                        Text(
                          'DRIVER',
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.w800,
                            color: Color(0xFF60A5FA),
                            letterSpacing: 0.9,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            Expanded(
              child: Transform.translate(
                offset: Offset(0, heroDy),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Opacity(
                      opacity: _wordOpacity.value.clamp(0.0, 1.0),
                      child: Transform.scale(
                        scale: _wordScale.value,
                        child: _BusTrackerWeaveLogo(
                          pinPopValue: _pinPop.value,
                          pinOpacity: _pinOpacity.value.clamp(0.0, 1.0),
                        ),
                      ),
                    ),
                    const SizedBox(height: 8),
                    Opacity(
                      opacity: _subProgress.value.clamp(0.0, 1.0),
                      child: Transform.translate(
                        offset: Offset(0, subDy),
                        child: const Text(
                          'Screen-Off GPS Transponder',
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w500,
                            color: Color(0xFFB4C6DF),
                            letterSpacing: -0.1,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            SizedBox(
              key: const Key('hero-bottom-sheet'),
              width: double.infinity,
              child: Transform.translate(
                offset: Offset(0, sheetDy),
                child: Container(
                  width: double.infinity,
                  decoration: const BoxDecoration(
                    color: Colors.white,
                    border: Border(
                      top: BorderSide(color: Color(0x4D38BDF8), width: 1),
                    ),
                    borderRadius:
                        BorderRadius.vertical(top: Radius.circular(28)),
                  ),
                  padding: EdgeInsets.fromLTRB(
                    24,
                    22,
                    24,
                    widget.bottomInset > 0 ? widget.bottomInset + 12 : 20,
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Opacity(
                        opacity: _btn1Progress.value.clamp(0.0, 1.0),
                        child: Transform.translate(
                          offset: Offset(0, btn1Dy),
                          child: ElevatedButton(
                            style: ElevatedButton.styleFrom(
                              backgroundColor: const Color(0xFF0F1F38),
                              foregroundColor: Colors.white,
                              padding: const EdgeInsets.symmetric(vertical: 16),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(999),
                              ),
                              elevation: 0,
                            ),
                            onPressed: widget.onLoginPressed,
                            child: const Text(
                              'Log in',
                              style: TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 10),
                      Opacity(
                        opacity: _btn2Progress.value.clamp(0.0, 1.0),
                        child: Transform.translate(
                          offset: Offset(0, btn2Dy),
                          child: OutlinedButton(
                            style: OutlinedButton.styleFrom(
                              foregroundColor: const Color(0xFF0F1F38),
                              backgroundColor: Colors.white,
                              side: const BorderSide(
                                color: Color(0x330F1F38),
                                width: 1.5,
                              ),
                              padding: const EdgeInsets.symmetric(vertical: 16),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(999),
                              ),
                            ),
                            onPressed: widget.onScanQrPressed,
                            child: const Text(
                              'Scan QR Code',
                              style: TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 16),
                      const Text(
                        'By continuing, you agree to BusTracker\'s\nOperating Standards and Terms of Service',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: 11.5,
                          color: Color(0xFF647794),
                          height: 1.35,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}

class _BusTrackerWeaveLogo extends StatelessWidget {
  final double pinPopValue;
  final double pinOpacity;

  const _BusTrackerWeaveLogo({
    required this.pinPopValue,
    required this.pinOpacity,
  });

  static const TextStyle _baseWordStyle = TextStyle(
    fontSize: 40,
    fontWeight: FontWeight.w800,
    color: Colors.white,
    letterSpacing: -1.35,
    height: 1.05,
    shadows: [
      Shadow(
        color: Color(0xB3040A17),
        blurRadius: 18,
        offset: Offset(0, 3),
      ),
    ],
  );

  static const TextStyle _frontTrackerStyle = TextStyle(
    fontSize: 40,
    fontWeight: FontWeight.w800,
    color: Colors.white,
    letterSpacing: -1.35,
    height: 1.05,
    shadows: [
      Shadow(
        color: Color(0xBA040A17),
        blurRadius: 9,
        offset: Offset(-2.2, 2.2),
      ),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final textScaler = MediaQuery.textScalerOf(context);
    final resolvedBase = DefaultTextStyle.of(context).style.merge(_baseWordStyle);
    final resolvedFront =
        DefaultTextStyle.of(context).style.merge(_frontTrackerStyle);

    final measurePainter = TextPainter(
      text: TextSpan(text: 'BusTracker', style: resolvedBase),
      textDirection: TextDirection.ltr,
      textScaler: textScaler,
      maxLines: 1,
    )..layout();

    final sBoxes = measurePainter.getBoxesForSelection(
      const TextSelection(baseOffset: 2, extentOffset: 3),
    );
    final tBoxes = measurePainter.getBoxesForSelection(
      const TextSelection(baseOffset: 3, extentOffset: 4),
    );

    final double totalW = measurePainter.width;
    final double totalH = measurePainter.height;
    final double sRight = sBoxes.isNotEmpty ? sBoxes.first.right : totalW * 0.30;
    final double tLeft = tBoxes.isNotEmpty ? tBoxes.first.left : totalW * 0.31;
    final double tTop = tBoxes.isNotEmpty ? tBoxes.first.top : 0.0;
    final double tHeight =
        tBoxes.isNotEmpty ? (tBoxes.first.bottom - tBoxes.first.top) : totalH;

    // Standard Compact proportion scaled dynamically to rendered text height
    final double pinW = tHeight * 0.86;
    final double pinH = tHeight * 1.05;

    final double seamX = ((sRight + tLeft) / 2) + 2.5;
    final double anchorY = tTop + (tHeight * 0.48);
    final double clipX = (sRight + tLeft) / 2;

    // Pop-out spring interpolation (originates behind 'T', settles at -20 deg in front of 's')
    final double popT = pinPopValue;
    final double pinScale = ui.lerpDouble(0.18, 1.0, popT)!.clamp(0.05, 1.15);
    final double angleDeg = ui.lerpDouble(4.0, -20.0, popT)!;
    final double angleRad = angleDeg * math.pi / 180.0;
    final double shiftX = ui.lerpDouble(-pinW * 0.18, -pinW * 0.55, popT)!;
    final double shiftY = ui.lerpDouble(-pinH * 0.38, -pinH * 0.56, popT)!;

    return SizedBox(
      width: totalW,
      height: totalH,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          // Layer 1 (Back): Single semantic Text('BusTracker') — 'Bus' sits behind the pin
          Text(
            'BusTracker',
            style: resolvedBase,
            textScaler: textScaler,
            maxLines: 1,
            softWrap: false,
          ),

          // Layer 2 (Middle): Tilted -20 deg Cobalt GPS Pin (in front of 's', behind 'T')
          Positioned(
            left: seamX + shiftX,
            top: anchorY + shiftY,
            width: pinW,
            height: pinH,
            child: IgnorePointer(
              child: Opacity(
                opacity: pinOpacity,
                child: Transform(
                  alignment: const Alignment(0.20, 0.60),
                  transform: Matrix4.identity()
                    ..rotateZ(angleRad)
                    ..scaleByDouble(pinScale, pinScale, 1.0, 1.0),
                  child: const CustomPaint(
                    painter: _CobaltGpsPinPainter(),
                  ),
                ),
              ),
            ),
          ),

          // Layer 3 (Front): 'Tracker' painted over the tucked right edge of the pin
          Positioned.fill(
            child: IgnorePointer(
              child: CustomPaint(
                painter: _FrontTrackerOverlayPainter(
                  textStyle: resolvedFront,
                  textScaler: textScaler,
                  clipStartX: clipX,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _CobaltGpsPinPainter extends CustomPainter {
  const _CobaltGpsPinPainter();

  @override
  void paint(Canvas canvas, Size size) {
    final sx = size.width / 46.0;
    final sy = size.height / 56.0;

    final path = Path()
      ..moveTo(23.0 * sx, 2.0 * sy)
      ..cubicTo(
        12.2 * sx,
        2.0 * sy,
        3.5 * sx,
        10.6 * sy,
        3.5 * sx,
        21.2 * sy,
      )
      ..cubicTo(
        3.5 * sx,
        34.0 * sy,
        23.0 * sx,
        53.5 * sy,
        23.0 * sx,
        53.5 * sy,
      )
      ..cubicTo(
        23.0 * sx,
        53.5 * sy,
        42.5 * sx,
        34.0 * sy,
        42.5 * sx,
        21.2 * sy,
      )
      ..cubicTo(
        42.5 * sx,
        10.6 * sy,
        33.8 * sx,
        2.0 * sy,
        23.0 * sx,
        2.0 * sy,
      )
      ..close();

    // Soft depth shadow cast onto 's' behind the pin
    canvas.save();
    canvas.translate(-2.0 * sx, 4.0 * sy);
    canvas.drawPath(
      path,
      Paint()
        ..color = const Color(0xA6040A17)
        ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5.5),
    );
    canvas.restore();

    // Cobalt gradient fill
    final fillShader = ui.Gradient.linear(
      Offset.zero,
      Offset(size.width, size.height),
      const [Color(0xFF3B82F6), Color(0xFF1D4ED8)],
    );
    canvas.drawPath(path, Paint()..shader = fillShader);

    // Subtle crisp ice-blue rim
    canvas.drawPath(
      path,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.6 * ((sx + sy) / 2)
        ..color = const Color(0xA6BFDBFE),
    );

    // Minimalist inner GPS core
    final center = Offset(23.0 * sx, 20.5 * sy);
    final avgScale = (sx + sy) / 2;
    canvas.drawCircle(
      center,
      6.8 * avgScale,
      Paint()..color = const Color(0x5C0A1224),
    );
    canvas.drawCircle(
      center,
      3.1 * avgScale,
      Paint()..color = const Color(0xFFDBEAFE),
    );
  }

  @override
  bool shouldRepaint(covariant _CobaltGpsPinPainter oldDelegate) => false;
}

class _FrontTrackerOverlayPainter extends CustomPainter {
  final TextStyle textStyle;
  final TextScaler textScaler;
  final double clipStartX;

  const _FrontTrackerOverlayPainter({
    required this.textStyle,
    required this.textScaler,
    required this.clipStartX,
  });

  @override
  void paint(Canvas canvas, Size size) {
    final painter = TextPainter(
      text: TextSpan(text: 'BusTracker', style: textStyle),
      textDirection: TextDirection.ltr,
      textScaler: textScaler,
      maxLines: 1,
    )..layout();

    canvas.save();
    canvas.clipRect(
      Rect.fromLTRB(clipStartX, -24, size.width + 24, size.height + 24),
    );
    painter.paint(canvas, Offset.zero);
    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant _FrontTrackerOverlayPainter oldDelegate) {
    return oldDelegate.textStyle != textStyle ||
        oldDelegate.textScaler != textScaler ||
        oldDelegate.clipStartX != clipStartX;
  }
}
