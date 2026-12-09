# Phone app (`mobile/`)

The Mazda Data Dashboard as an offline web app for an iPhone: the same pages as the Mac app
(`../frontend/src`, shared through the `@frontend` alias), running on the data stored **on the
phone**. No server, no account, and no request to any host but its own. The Mac app is untouched.

It is a read-only viewer: it has every page of the Mac dashboard except **Import**, and it shows the service log
without the form that adds to it (both write files on the Mac). What you keep in files on the Mac (fuel log, service
log, fault-map placements, the 3D car's dimensions) reaches the phone inside the data pack.

How it works (details and measurements in `../PLAN.md`):

- `make mobile-pack` on the Mac exports each car model's database as `db/<model>.cx5pack` (for example `db/cx5.cx5pack`; the manifest names the model) (Parquet tables in a zip,
  GPS positions left out). It contains your VIN: keep it private.
- On the phone the app starts DuckDB (WebAssembly), loads the pack, rebuilds the SQL views from
  `backend/src/mazda_dash/model/views.sql`, and answers the pages' `/api/...` requests with
  `src/engine/`, a TypeScript port of the Python API proven identical by contract tests.
- **Compare** and **All cars** (More): the engine holds one car at a time, so each stored car's monthly figures (the answer of `/api/trends/monthly` without a period) and its `/api/garage` card (a few KiB together) are cached in IndexedDB the first time that car is loaded, keyed by the pack and by a version of the engine's answer. The first time you open one of these pages, cars that have never been loaded are loaded one after the other ("Preparing the comparison…") and the car you were looking at comes back; after that it opens at once, offline too. Replacing or deleting a pack discards its figures.
- **Trips**: the trip logs of an OBD adapter travel in the pack (the `obd_*` tables; GPS never, since it is never
  loaded on the Mac either), so the Trips page, its charts and figures work offline like the rest. A car whose pack
  holds trip logs and no Mazda data (a car known only from its logs) opens on Trips, with Trips as the first tab.
  A drive's **map** is the Mac's only: the phone has no positions, and its build replaces the map panel with
  `src/stubs/RouteMapBox.tsx` (the `mac-only-stubs` plugin in `vite.config.ts`), so MapLibre is not in it.
- The panels that learn from the data (warning patterns, unusual reports, steps in consumption, routines, whether a
  fault comes back, the voltage in the freeze frames, the next 30 days as a range) are computed on the phone from the
  same pack, by the same SQL views or the same code as the Mac: a pack made before them shows them too.
- The packs (one per car model) and the alert acknowledgements made on the phone (kept per model) are kept in the browser's IndexedDB. One model is loaded in the engine at a time, the one the address names (`#/?model=cx60`); a model selector at the top of the screen switches (it appears with two or more packs). Importing the pack of another model only stores it, so the address and the data on screen never disagree.

## Run it

```bash
make mobile-install        # once
make mobile-dev            # http://localhost:5174, with the synthetic demo data bundled
make mobile-dev HOST=1     # also reachable from a phone on the same Wi-Fi; stop with Ctrl+C afterwards
make mobile-build          # production build into mobile/dist (includes the service worker)
make mobile-test           # contract + app tests
```

Open the app, tap **Load demo data**, or **Import data pack** and choose a `.cx5pack`. The app is in English and
Portuguese (Portugal): *More → Data on this phone → Units and language*; its own text uses the shared
`@frontend/i18n` (see [CONTRIBUTING.md](../CONTRIBUTING.md), rule 15).
On a phone, AirDrop the pack to Files first. `HOST=1` exposes only the demo data; never serve a
real pack over the network.

## Layout

| Path | What |
|---|---|
| `src/main.tsx`, `src/App.tsx` | start-up and the phone layout (bottom tab bar, appearance button) around the shared pages |
| `src/pwa.ts`, `sw.template.js`, `public/manifest.webmanifest` | install and offline: the service worker (written into `dist/sw.js` at build time), its update prompt, the web app manifest |
| `src/controller.ts` | the data on the device: engine start, the stored packs (one per model), import / switch / delete |
| `src/storage.ts` | IndexedDB: packs (keyed by model) and acknowledgements (prefixed by model) |
| `src/engine-browser.ts` | DuckDB-WASM in a Web Worker (one query at a time) |
| `src/SummaryGate.tsx` | the pages about several cars (Compare, All cars): prepares the cached figures of the stored cars first |
| `src/DataScreen.tsx` | import, demo (the three demo cars), pack information per model, units and language, delete one or all |
| `src/messages.ts` | what the controller and the pack reader say, worded in the reader's language (they stay English and UI-free themselves) |
| `src/engine/` | the Python API in TypeScript (`api.ts` routes, one file per area, `pack.ts` loader) |
| `test/` | contract tests (replay the Python API's answers), controller and engine tests |

## The data engine and the contract tests

When you change an endpoint in `backend/src/mazda_dash/api/`, change its twin in `src/engine/` and run

```bash
make mobile-test          # records the Python API's answers on the sample data, then replays them here
make mobile-golden-real   # same on your own database; then: rm -r mobile/contract/real (it holds your VIN)
```

Any difference in the JSON (a value, a missing field, the order of rows) fails with the request and
the path of the first difference.

## Installing and offline use

A production build is an installable web app: on an iPhone open the hosted address in Safari, Share,
**Add to Home Screen**. It saves itself on the phone (about 37 MB, once; the Data screen says
"Works offline: yes" when it is done) and then opens with no connection. When a newer build is
published the app offers an **Update** button. Service workers need `https://` (or `localhost`), so
this works on the hosted site and on `localhost` in the iOS Simulator, not from
`make mobile-dev HOST=1` over plain http (there the app still runs, but is not installable).

Test it locally: `make mobile-build`, `cd mobile && npm run preview`, open `http://localhost:5174`,
load the demo data, stop the server, reload: everything still works.

iOS may remove a web app's stored data after a few weeks without use or when space runs low. The app
asks Safari to keep it, tells you if it was removed, and the `.cx5pack` file (keep it in Files) is
the real copy: importing it again takes a few seconds.

Icons: `python3 scripts/make_icons.py` redraws them into `public/`.

Note that this app and the Mac dashboard share their pages (`../frontend/src`), their SQL (`../backend/src/mazda_dash/model/views.sql`) and, through tests, their API: see [CONTRIBUTING.md](../CONTRIBUTING.md) for the rules about changing them.
