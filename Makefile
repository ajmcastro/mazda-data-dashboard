.PHONY: import-notes map-download map-fonts models migrate-models codes-export codes-import car-mesh car-mesh-inspect compat setup profile ingest model timezone unmapped screenshots alerts reset-db api web dev types test lint format clean sample-data demo-ingest demo audit mobile-pack mobile-demo-pack mobile-demo-pack-3d mobile-install mobile-dev mobile-build mobile-golden mobile-golden-real mobile-test mobile-typecheck ios-duckdb ios-engine ios-demo ios-build ios-test ios-test-device ios-measure

# ---- car models (PLAN.md M21-M28) ----
# MODEL=cx60 acts on one model (ids are listed in config/models.yaml). Without it, ingest acts on every model and
# the commands that rebuild or check (model, alerts, timezone, unmapped, compat, mobile-pack) on every model that
# has a database; the ones that delete or need a single database (reset-db, mobile-golden-real) refuse when
# there are several.
MODELS = $(if $(MODEL),$(MODEL),$(shell cd backend && uv run python -m mazda_dash.models ids))
LOADED = $(if $(MODEL),$(MODEL),$(shell cd backend && uv run python -m mazda_dash.models ids --with-db))
ONE = $(if $(MODEL),--model $(MODEL),)

# the models, with where each one's data, database and configuration live
models:
	cd backend && uv run python -m mazda_dash.models show

# move a single-car install (data/*.csv, db/mazda.duckdb) into data/cx5/ and db/cx5.duckdb; shows the moves and asks first
migrate-models:
	cd backend && uv run python -m mazda_dash.models migrate

# which signals the views read are missing from a model's data, and which of its signals nothing reads yet
# share what you learned about the codes (only described codes; no VIN, no counts, no dates) ...
codes-export:
	cd backend && uv run python -m mazda_dash.codepack export $(if $(MODEL),--model $(MODEL),)

# ... and look at a file someone shared: lists new / same / differs and changes nothing unless you name entries,
# e.g. `make codes-import MODEL=cx5 FILE=../cx5-codes.yaml ARGS="--add warnings:\$$4E9"` or ARGS=--add-new
codes-import:
	cd backend && uv run python -m mazda_dash.codepack import $(if $(MODEL),--model $(MODEL),) --file $(abspath $(FILE)) $(ARGS)

# entries written on the iPhone, iPad or watch (PLAN.md M92): lists them and changes nothing unless asked,
# e.g. `make import-notes FILE=~/Downloads/mazda-notes-2026-12-21.json`, then ARGS=--add (or ARGS="--add <id>")
import-notes:
	@test -n "$(FILE)" || { echo "which file? make import-notes FILE=~/Downloads/mazda-notes-<day>.json"; exit 1; }
	cd backend && uv run python -m mazda_dash.notes --file "$(abspath $(patsubst ~/%,$(HOME)/%,$(FILE)))" $(ARGS)

# ---- the owner's own 3D model (PLAN.md M73): bought files in models3d/<id>/, gitignored; needs Blender ----
# look at the file first (`make car-mesh-inspect MODEL=cx5 SOURCE="export/Mazda CX-5 2026.fbx"` before mesh.yaml exists),
# then write models3d/<id>/mesh.yaml and make models3d/<id>/car.glb from it
car-mesh-inspect:
	cd backend && uv run python -m mazda_dash.carmesh inspect $(if $(MODEL),--model $(MODEL),) $(if $(SOURCE),--source "$(SOURCE)",)

car-mesh:
	cd backend && uv run python -m mazda_dash.carmesh convert $(if $(MODEL),--model $(MODEL),)

compat:
	cd backend && for m in $(LOADED); do uv run python -m mazda_dash.compat --model $$m || true; done

setup:
	cd backend && uv sync
	cd frontend && npm install

profile:
	cd backend && uv run python -m mazda_dash.profile "$$(uv run python -m mazda_dash.models data $(ONE))" ../docs/profile

test:
	cd backend && uv run pytest
	cd frontend && npm test

lint:
	cd backend && uv run ruff check .
	cd frontend && npm run lint && npm run typecheck

format:
	cd backend && uv run ruff format .

clean:
	rm -rf docs/profile backend/.pytest_cache backend/.ruff_cache

ingest:
	cd backend && for m in $(MODELS); do echo "== $$m"; uv run python -m mazda_dash.ingest --model $$m || exit 1; done

reset-db:
	cd backend && db="$$(uv run python -m mazda_dash.models db $(ONE))" && rm -f "$$db" "$$db.wal"

model:
	cd backend && for m in $(LOADED); do echo "== $$m"; uv run python -m mazda_dash.model --model $$m || exit 1; done

# Does car_timezone in config/models/<id>/settings.yaml fit your data? (suggests zones when it does not)
timezone:
	cd backend && for m in $(LOADED); do echo "== $$m"; uv run python -m mazda_dash.timezone_check --model $$m; done

unmapped:
	cd backend && for m in $(LOADED); do echo "== $$m"; uv run python -c "import duckdb, sys; [print(r) for r in duckdb.connect(sys.argv[1], read_only=True).execute('SELECT * FROM v_unmapped_codes ORDER BY kind, occurrences DESC').fetchall()]" "$$(uv run python -m mazda_dash.models db --model $$m)"; done

api:
	cd backend && uv run uvicorn mazda_dash.api.app:app --reload --port 8000

web:
	cd frontend && npm run dev

# API on :8000 and the Vite dev server on :5173 (proxies /api to the API)
dev:
	$(MAKE) -j2 api web

# Regenerate the frontend's TypeScript types from the API's OpenAPI schema
types:
	cd backend && uv run python -m mazda_dash.api.openapi > ../frontend/openapi.json
	cd frontend && npm run types

alerts:
	cd backend && for m in $(LOADED); do echo "== $$m"; uv run python -m mazda_dash.alerts --model $$m || exit 1; done

# Synthetic data in the same format as the Mazda exports (no personal data), committed in sample_data/
sample-data:
	cd backend && uv run python -m mazda_dash.sample ../sample_data

# Try the app without your own data: load sample_data/<model>/ into db/demo-<model>.duckdb (one per model, never
# your own databases: MAZDA_DB_PREFIX) and serve them. Each demo database is rebuilt from scratch: when the
# sample files change (a new version of the generator), loading them on top of the old ones would keep the old
# rows next to the new. Only files named demo-<model>.duckdb are removed (acknowledged demo alerts go with them).
demo-ingest:
	cd backend && for m in $$(uv run python -m mazda_dash.models ids); do echo "== $$m"; rm -f "../db/demo-$$m.duckdb" "../db/demo-$$m.duckdb.wal"; MAZDA_DB_PREFIX=demo- uv run python -m mazda_dash.ingest --model $$m --data ../sample_data/$$m --settings ../sample_data/$$m/settings.yaml || exit 1; done

demo: demo-ingest
	MAZDA_DB_PREFIX=demo- $(MAKE) -j2 api web

# Scan the repo and its git history for your VIN / location / other private values (see README)
audit:
	cd backend && uv run python -m mazda_dash.audit --data ../data --repo ..

# The offline map a drive's map is drawn on (M79), downloaded ONCE into maps/ (gitignored): Portugal (the mainland,
# Madeira and the Azores) cut out of the public Protomaps build of the OpenStreetMap data. Needs the pmtiles tool
# (`brew install pmtiles`). MAP_BUILD picks the build's date (default: two days ago), MAP_REGION another GeoJSON
# region, MAP_MAXZOOM fewer zoom levels for a smaller file. The dashboard itself never downloads anything.
MAP_BUILD ?= $(shell date -u -v-2d +%Y%m%d 2>/dev/null || date -u -d '2 days ago' +%Y%m%d)
MAP_REGION ?= scripts/portugal.geojson
map-download:
	@command -v pmtiles >/dev/null || { echo "needs the pmtiles tool: brew install pmtiles (https://github.com/protomaps/go-pmtiles)"; exit 1; }
	mkdir -p maps
	pmtiles extract https://build.protomaps.com/$(MAP_BUILD).pmtiles maps/portugal.pmtiles --region=$(MAP_REGION) $(if $(MAP_MAXZOOM),--maxzoom=$(MAP_MAXZOOM),)
	$(MAKE) map-fonts
	@echo "maps/portugal.pmtiles written; restart make dev and open a drive on the Trips page"

# The label fonts of the drive's map (M79), downloaded ONCE into maps/fonts/ (a few MB; also run by map-download)
map-fonts:
	cd backend && uv run python ../scripts/download_map_fonts.py ../maps/fonts

# ---- offline phone app (mobile/), see PLAN.md M12-M16 ----

# Data pack of YOUR database (db/<model>.cx5pack) to copy to the phone (AirDrop / Files). Contains your VIN.
# MESH=1 adds your own 3D model (models3d/<id>/car.glb, M73): such a pack is for your own phone only; a model without
# one is packed without it (M78)
mobile-pack:
	cd backend && for m in $(LOADED); do \
	  if [ -n "$(MESH)" ] && [ ! -f ../models3d/$$m/car.glb ]; then echo "$$m: no models3d/$$m/car.glb, packed without a 3D model"; mesh=; else mesh=$(if $(MESH),--with-mesh,); fi; \
	  uv run python -m mazda_dash.pack --model $$m $$mesh || exit 1; done

# The demo's data with your own 3D model, for your own phone only: db/demo-<id>-3d.cx5pack for each model that has
# models3d/<id>/car.glb. Never in mobile/public (that is what gets published) and never to be given away (M73).
mobile-demo-pack-3d: demo-ingest
	cd backend && for m in $(MODELS); do if [ -f ../models3d/$$m/car.glb ]; then MAZDA_DB_PREFIX=demo- uv run python -m mazda_dash.pack --model $$m --with-mesh --out ../db/demo-$$m-3d.cx5pack || exit 1; else echo "$$m: no models3d/$$m/car.glb, skipped"; fi; done

# Data packs of the synthetic demo databases (one per model): the phone app ships them as its "Load demo data"
mobile-demo-pack: demo-ingest
	cd backend && for m in $$(uv run python -m mazda_dash.models ids); do MAZDA_DB_PREFIX=demo- uv run python -m mazda_dash.pack --model $$m --out ../mobile/public/demo-$$m.cx5pack || exit 1; done

# the phone app's packages (installed on first use, again when package-lock.json changes)
mobile/node_modules: mobile/package-lock.json
	cd mobile && npm install
	@touch mobile/node_modules

mobile-install: mobile/node_modules

# Phone app on http://localhost:5174 (demo data bundled). HOST=1 lets a phone on the same Wi-Fi open it;
# stop it with Ctrl+C afterwards. Import your own pack from the app's Data screen (make mobile-pack).
mobile-dev: mobile/node_modules mobile-demo-pack
	cd mobile && npm run dev -- $(if $(HOST),--host,)

# Production build into mobile/dist (what gets hosted); includes the synthetic demo pack only
mobile-build: mobile/node_modules mobile-demo-pack
	cd mobile && npm run build

# ---- phone data engine (M13): the TypeScript re-implementation of the API, proven against the Python one ----

# Record what the real Python API answers on the sample data of every model (+ the pack the engine loads) into
# mobile/contract/<model>/
mobile-golden:
	cd backend && uv run python -m mazda_dash.contract --out ../mobile/contract

# Same on YOUR database (copied first), to catch what the small sample hides. Contains your VIN: mobile/contract/real
# is gitignored; delete it afterwards (rm -r mobile/contract/real).
mobile-golden-real:
	cd backend && uv run python -m mazda_dash.contract --db "$$(uv run python -m mazda_dash.models db $(ONE))" $(ONE) --out ../mobile/contract/real
	cd mobile && CONTRACT_DIR=contract/real npm test

mobile-typecheck: mobile/node_modules
	cd mobile && npm run typecheck

mobile-test: mobile/node_modules mobile-golden mobile-typecheck
	cd mobile && npm test

# ---- native apps (ios/, PLAN.md M86-M95): need Xcode; the web apps need none of this ----
# To install on a device, put your team in ios/Local.xcconfig first (see ios/Config.xcconfig).
IOS_SIM ?= platform=iOS Simulator,name=iPhone 18 Pro Max
IOS_XCODE = xcodebuild -project ios/MazdaDash.xcodeproj -scheme MazdaDash -derivedDataPath ios/.build/xcode
IOS_DUCKDB = ios/CarEngine/Frameworks/DuckDB.xcframework
IOS_APP = ios/.build/xcode/Build/Products/Release-iphoneos/MazdaDash.app

# DuckDB as a framework, built from its released source: once, and again after changing the version in the script
ios-duckdb:
	scripts/build_duckdb_ios.sh

$(IOS_DUCKDB):
	scripts/build_duckdb_ios.sh

# The phone app's data engine as one script for the native app (after a change in mobile/src/engine/ or views.sql)
ios-engine: mobile/node_modules
	cd mobile && node native/build.mjs ../ios/CarEngine/Sources/CarEngine/Resources/engine.js

# The synthetic demo packs, the only data inside the app
ios-demo: mobile-demo-pack
	mkdir -p ios/MazdaDash/Demo
	cp mobile/public/demo-*.cx5pack ios/MazdaDash/Demo/

# Everything Xcode needs, then a build for the simulator; after this ios/MazdaDash.xcodeproj also opens in Xcode
ios-build: $(IOS_DUCKDB) ios-engine ios-demo
	$(IOS_XCODE) -destination '$(IOS_SIM)' -quiet build
	python3 scripts/check_ios_texts.py

# The native engine must answer like the Python API (the goldens of mobile-test), in the simulator
ios-test: $(IOS_DUCKDB) ios-engine ios-demo mobile-golden
	mkdir -p ios/MazdaDashTests/Contract
	for m in $$(cd backend && uv run python -m mazda_dash.models ids); do \
	  cp mobile/contract/$$m/golden.json ios/MazdaDashTests/Contract/$$m-golden.json && \
	  cp mobile/contract/$$m/sample.cx5pack ios/MazdaDashTests/Contract/$$m-sample.cx5pack || exit 1; done
	$(IOS_XCODE) -destination '$(IOS_SIM)' -quiet test

# AR on a real device (the simulator has none): opens and closes it for every car on the device and takes pictures of
# each step, into ios/.build/room.xcresult. The pictures show what the camera sees: delete them afterwards.
# Turn on Do Not Disturb on the device first: the test taps the screen, and a notification could get a tap.
# It leaves the slower debug build on the device: make ios-measure puts the fast one back.
ios-test-device: $(IOS_DUCKDB) ios-engine ios-demo
	@test -n "$(DEVICE)" || { echo "which device? make ios-test-device DEVICE=<udid>"; exit 1; }
	@test ! -e ios/.build/room.xcresult || { echo "delete ios/.build/room.xcresult first"; exit 1; }
	$(subst -scheme MazdaDash,-scheme MazdaDashUI,$(IOS_XCODE)) -destination 'id=$(DEVICE)' -allowProvisioningUpdates -resultBundlePath ios/.build/room.xcresult -quiet test

# Install on a connected, unlocked iPhone or iPad and print how fast it is, on demo data: make ios-measure
# DEVICE=<udid> (listed by `xcrun devicectl list devices`)
ios-measure: $(IOS_DUCKDB) ios-engine ios-demo
	@test -n "$(DEVICE)" || { echo "which device? make ios-measure DEVICE=<udid>"; exit 1; }
	$(IOS_XCODE) -configuration Release -destination 'id=$(DEVICE)' -allowProvisioningUpdates -quiet build
	xcrun devicectl device install app --device "$(DEVICE)" $(IOS_APP) >/dev/null
	xcrun devicectl device process launch --console --terminate-existing --device "$(DEVICE)" \
	  "$$(defaults read "$(CURDIR)/$(IOS_APP)/Info" CFBundleIdentifier)" --measure

# Re-take the README screenshots from the synthetic demo data (needs Google Chrome; starts and stops its own
# servers on :8000, :5173 and :5174, so stop `make dev` first). Set CHROME_PATH if Chrome is elsewhere.
screenshots: demo-ingest mobile-demo-pack mobile-demo-pack-3d mobile/node_modules
	cd docs/screenshots && npm install --no-audit --no-fund && node capture.mjs
