# Native app for iPhone and iPad (in progress)

A native app next to the dashboard and the offline web app, which do not need it. The plan and the decisions are in
[PLAN.md](../PLAN.md), "Native apps for iPhone, iPad and Apple Watch" (M86-M95). So far it has the Overview, the car
in 3D part by part with the rest of Status (M88, M89), Alerts, Faults, Warnings, Day (M89), All cars and Settings
(M87); the web app has the other pages (Trends, Compare, Trips, Diagnostics, Report, Data health).

To use it with your own car, run `make mobile-pack` on the Mac and AirDrop `db/<model>.cx5pack` to the device
(`make mobile-pack MESH=1` adds your own 3D model, for your own devices only).

## Build it

You need Xcode 27 with the iOS simulator, and what the rest of the project needs (`make setup`).

| Command (from the repository root) | What it does |
|---|---|
| `make ios-build` | builds everything below, then the app for the simulator; afterwards `ios/MazdaDash.xcodeproj` also opens in Xcode |
| `make ios-duckdb` | builds DuckDB for iOS from its released source (once, a few minutes) |
| `make ios-engine` | bundles the phone app's data engine; run it after changing `mobile/src/engine/` or `views.sql` |
| `make ios-test` | replays the Python API's recorded answers on the native engine, in the simulator |
| `make ios-measure DEVICE=<udid>` | installs on a connected, unlocked device and prints how fast it is |

To install on a device, create `ios/Local.xcconfig` (git-ignored) with your own team:

```
DEVELOPMENT_TEAM = ABCDE12345
BUNDLE_ID_PREFIX = com.yourname
```

## How it works

- `CarEngine/`: a Swift package that answers the dashboard's `/api/...` requests from a data pack. The logic is the
  phone app's TypeScript engine (`mobile/src/engine/`), run by JavaScriptCore; the SQL runs on native DuckDB. There is
  no Swift copy of the API to keep in step.
- `../mobile/native/`: bundles that engine, and composes each screen (`screens.ts`) with the web pages' own words.
- `MazdaDash/`: the app, which draws those screens. `MazdaDashTests/`: the contract tests and the app's own.
- `MazdaWidgets/`: the Home and Lock Screen widgets. They read the summaries the app writes to its app group
  (`cars.json`, no VIN) and never run the engine. `Shared/` is compiled into the app and the widgets.
- Reminders (Settings, off by default) and Siri ("How is my car", "Next oil change", "Open a car") come from the same
  summaries. The app group is registered by Xcode's automatic signing on the first device build.
- `MazdaWatch/` and `MazdaWatchWidgets/`: the Apple Watch app and its complications. The iPhone sends them the cars'
  summaries; alerts acknowledged on the watch come back to the iPhone. The watch app is inside the iPhone app and is
  installed from the iPhone's Watch app.
- Notes (M92): fill-ups and service notes written on the iPhone, iPad or watch; "Send to the Mac" shares one file,
  which `make import-notes FILE=<file>` lists and, with `ARGS=--add`, adds to the car's YAML files.

The app makes no network request, and only the synthetic demo packs are inside it.
