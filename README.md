# BusTracker

GPS bus tracking, fleet operations console, conductor fare terminal, and driver mobile app built for Miracles UV Express along the Calaca – Lipa City corridor.

Live deployment: https://bustracker-ade78.web.app

![BusTracker landing page](docs/screenshots/home.png)

## Interface

### Operations Console (`/dashboard`)

Role-scoped console tracking live Firebase Realtime Database quotas, node footprints, client margins, monthly Firebase bills, driver QR logins, and an integrated fleet assistant.

![BusTracker operations console](docs/screenshots/dashboard.png)

### Commuter Live Map (`/miracles/track`) & Conductor Terminal (`/miracles/conductor`)

<table>
  <tr>
    <td width="69%" valign="top">
      <img src="docs/screenshots/live-map.png" alt="BusTracker commuter live map" width="100%" />
      <br />
      <sub>OpenFreeMap vector map with 5-second RTDB REST polling and bottom fleet drawer.</sub>
    </td>
    <td width="31%" valign="top">
      <img src="docs/screenshots/conductor.png" alt="Miracles conductor fare ticketing terminal" width="100%" />
      <br />
      <sub>Mobile fare keypad for Miracles units (Regular &amp; 20% discounted fares, BIR serial counter, voidable recent logs).</sub>
    </td>
  </tr>
</table>

## Design System

All web surfaces share the same palette, typography, and layout geometry so the landing page, live map, operations console, and conductor terminal feel consistent across desktop and mobile.

| Token | Hex | Usage |
| --- | --- | --- |
| `--page-bg` | `#EEF2F6` | Page background (Sky Mist) |
| `--paper` | `#FFFFFF` | Primary cards, fare tiles, tables, modals |
| `--ink` | `#0F1F38` | Primary typography, active pills, dark controls |
| `--ink-soft` | `#475972` | Secondary labels and body copy |
| `--dusk-deep` | `#2355B2` | Interactive focus, links, 20% discount state |
| `--route-green` | `#148056` | Healthy quota state and confirmation indicators |
| `--signal` | `#C78E18` | Warning thresholds (70–90% quota) |
| `--route-red` | `#C6302C` | Critical thresholds, void actions, delete controls |

- Typography: `Plus Jakarta Sans` for headings and UI labels; `Space Grotesk` and `JetBrains Mono` with tabular numerals for coordinates, telemetry quotas, pesos, and BIR serial numbers.
- Layout & surfaces: edge-to-edge frosted hairline navigation bar (`rgba(238, 242, 246, 0.86)` + `12px` blur), `1px` architectural hairlines (`rgba(15, 31, 56, 0.14)`), sharp `4px` button/control corners, and floating frosted summary pills on mobile surfaces.

## Routes

Routes are configured in `firebase.json` with clean URLs enabled.

| Path | Source | Purpose |
| --- | --- | --- |
| `/home` | `home/home.html` | Public landing page, scroll-driven 3D bus preview, and tracker inquiry form |
| `/dashboard` | `dashboard/index.html` | Role-based operations console (RTDB limits, accounting, telemetry, driver QR logins, AI assistant) |
| `/miracles/track` | `webtracker/index.html` | Commuter live map backed by 5-second REST polling |
| `/miracles/conductor` | `miracles/conductor/index.html` | Standalone conductor fare keypad for Miracles UV Express units |
| `/admin` | `webtracker/admin.html` | Lightweight web fleet tracker utility |

## Repository Layout

```text
.
├── home/                   Landing page HTML, CSS, JS, and 3D bus frame sequence
├── dashboard/              Operations & accounting console
│   └── companion/          3D companion canvas, chat UI, and Kokoro-82M Web Worker TTS
├── webtracker/             Passenger live map (MapLibre GL) and shared Firebase config
├── miracles/
│   └── conductor/          Standalone Miracles conductor fare ticketing terminal
├── driver_app/             Flutter Android driver app (QR sign-in and background GPS updates)
├── companion-bridge/       Cloudflare Worker proxy for Gemini chat responses
├── google-apps-script/     Apps Script mailer for tracker inquiry receipts and decisions
├── docs/screenshots/       Captured Chrome interface previews used in this README
├── email-config.js         Shared client email endpoint configuration
├── firebase.json           Hosting rewrites, cache headers, and Content-Security-Policy
└── database.rules.json     Firebase Realtime Database security and validation rules
```

## Tech Stack

- Frontend: vanilla HTML, CSS, and JavaScript (no bundler)
- Maps: MapLibre GL JS with OpenFreeMap vector tiles
- Backend & hosting: Firebase Hosting, Firebase Authentication, and Firebase Realtime Database (`asia-southeast1`)
- Driver app: Flutter / Dart (`sdk: ^3.10.4`) with `mobile_scanner` for QR onboarding
- Dashboard assistant: Cloudflare Worker calling Gemini Flash (`companion-bridge/worker.js`) with client-side Kokoro-82M speech synthesis in a Web Worker
- Transactional email: Google Apps Script Web App (`google-apps-script/Code.gs`)

## Running & Deploying

### Web app and RTDB rules

Requires Node.js and the Firebase CLI (`firebase-tools`). Default project alias is `bustracker-ade78` in `.firebaserc`.

```bash
# Serve locally
npx firebase-tools serve --only hosting

# Deploy hosting and Realtime Database rules
npx firebase-tools deploy --only hosting,database --project bustracker-ade78
```

### Flutter driver app

```bash
cd driver_app
flutter pub get
flutter run

# Build release APK
flutter build apk --release
```

### Cloudflare Worker (AI chat bridge)

`companion-bridge/worker.js` expects a `GEMINI_API_KEY` secret configured in Cloudflare Workers (`wrangler secret put GEMINI_API_KEY`).

### Google Apps Script (inquiry emails)

Deploy `google-apps-script/Code.gs` as a Web App accessible to anyone, and keep the deployment `/exec` URL synchronized in `email-config.js`.

## Database & Access Control

Realtime Database access is enforced in `database.rules.json` across three dashboard roles stored under `/roles/{uid}`:

- `owner`: full read/write across clients, roles, invites, requests, billing, RTDB metrics, settings, and audit logs
- `accounting`: billing records, client fees/plans/statuses, and request visibility
- `sysadmin`: GPS intervals, working-hours schedules, RTDB metrics, and driver accounts/directories

Key top-level paths:

- `/buses` — live vehicle coordinates, speed, heading, and status (public read; driver or admin write)
- `/trackingSchedule` — operating-hours schedule per client
- `/driverDirectory`, `/driverAccounts`, `/driverAuthRoutes` — driver authentication mapping without plaintext passwords or PINs
- `/clientRequests` — incoming tracker applications submitted from `/home`
- `/clients`, `/billing`, `/auditLog` — client directory, monthly Firebase bills, invoices, extra expenses, and change history
- `/miraclesTicketing/buses` — per-unit BIR ticket counters and shift logs synced from `/miracles/conductor`

## Implementation Notes

- `firebase.json` enforces a strict Content-Security-Policy without `'unsafe-inline'` in `script-src`; keep all JavaScript in external files and avoid inline event handlers.
- `/miracles/track` and `/miracles/conductor` talk to Firebase RTDB over REST rather than persistent WebSocket listeners to keep concurrent database connections near zero.
