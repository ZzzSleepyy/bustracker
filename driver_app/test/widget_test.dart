import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:bustracker_driver/main.dart';

void main() {
  testWidgets('Driver app renders landing stage and login buttons',
      (WidgetTester tester) async {
    tester.view.padding = const FakeViewPadding(top: 132, bottom: 102);
    addTearDown(tester.view.resetPadding);

    await tester.pumpWidget(const BusTrackerDriverApp());
    await tester.pump(const Duration(milliseconds: 200));

    expect(find.text('BusTracker'), findsOneWidget);
    expect(find.text('DRIVER TELEMETRY'), findsNothing);
    expect(find.text('Log in'), findsOneWidget);
    expect(find.text('Scan QR Code'), findsOneWidget);

    final screenSize =
        tester.view.physicalSize / tester.view.devicePixelRatio;
    final sheetRect =
        tester.getRect(find.byKey(const Key('hero-bottom-sheet')));
    expect(sheetRect.bottom, equals(screenSize.height));
  });
}
