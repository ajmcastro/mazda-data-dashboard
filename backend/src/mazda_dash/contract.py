"""Golden responses of the real API, for the phone app's contract tests.

The phone app (``mobile/``) re-implements the API in TypeScript. This script runs the *Python*
API on the synthetic sample data for a wide matrix of requests and saves what it answered, plus
the data pack the phone engine loads. ``mobile/`` tests then replay every request against the
TypeScript engine and require the same JSON. The files are regenerated each time (they are not
committed), so the TypeScript engine is always compared with the current Python API.

Usage: python -m mazda_dash.contract --out ../mobile/contract
"""

import argparse
import dataclasses
import json
import os
import shutil
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode

import duckdb
from fastapi.testclient import TestClient

from .alerts import evaluate
from .api.app import app
from .ingest import ingest, load_diag
from .models import load_registry
from .pack import build_pack
from .sample import MAZDA_PROFILES
from .sample_report import Report, file_name, report_html

REPO = Path(__file__).resolve().parents[3]

RANGE_ENDPOINTS = [
    "/api/overview",
    "/api/trends/monthly",
    "/api/odometer/daily",
    "/api/fuel/monthly",
    "/api/trips/segments",
    "/api/status/timeline",
    "/api/status/tires",
    "/api/doors/timeline",
    "/api/alarms",
    "/api/warnings/frequency",
    "/api/warnings/daily",
    "/api/activity/pattern",
    "/api/status/occupancy",
    "/api/data/health",
    "/api/fuel/refuels",
    "/api/trips/pattern",
    "/api/warnings/episodes",
    "/api/status/unusual",
    "/api/warnings/events",
    "/api/dtcs/frequency",
    "/api/dtcs/events",
    "/api/dtcs/readouts",
]


# Tire-measurement clock readings (year, month, day, hour, minute, in the car's local time) that are
# hard: Lisbon's clocks go forward 01:00 -> 02:00 on 2026-03-29 (01:30 does not exist) and back
# 02:00 -> 01:00 on 2026-10-25 (01:30 happens twice), a leap day, and values that are impossible or
# mean "unknown" (255, year 0). They are added to the temporary database the goldens are recorded from
# (never to the sample files), so Python and the in-browser engine must convert them identically.
TIRE_CLOCK_EDGE_CASES = [
    (2026, 3, 29, 0, 30), (2026, 3, 29, 1, 30), (2026, 3, 29, 2, 30),
    (2026, 10, 25, 0, 30), (2026, 10, 25, 1, 30), (2026, 10, 25, 2, 30),
    (2026, 12, 31, 23, 59), (2028, 2, 29, 12, 0), (2026, 1, 1, 0, 0),
    (2027, 2, 29, 12, 0), (2026, 2, 30, 10, 0), (2026, 13, 1, 0, 0), (2026, 5, 32, 0, 0),
    (2026, 5, 1, 24, 0), (2026, 5, 1, 12, 60), (0, 255, 255, 255, 255), (1999, 6, 1, 12, 0),
]  # fmt: skip
CLOCK_SIGNALS = (
    "tprsdispyear",
    "tprsdispmonth",
    "tprsdispdate",
    "tprsdisphour",
    "tprsdispminute",
)


def add_tire_clock_snapshots(
    con, cases, start: datetime, invalid_part: int | None = None
) -> list[datetime]:
    """Insert one status snapshot per clock reading (a minute apart from `start`), with tire pressures
    so each becomes a reading. With ``invalid_part`` that part of every snapshot is flagged Invalid."""
    times = []
    for i, parts in enumerate(cases):
        t = start + timedelta(minutes=i)
        times.append(t)
        signals = dict(zip(CLOCK_SIGNALS, parts, strict=True))
        signals |= {
            "fltprsdispkp": 230,
            "frtprsdispkp": 231,
            "rltprsdispkp": 232,
            "rrtprsdispkp": 233,
        }
        for j, (signal, value) in enumerate(signals.items()):
            ok = not (invalid_part is not None and j == invalid_part)
            con.execute(
                "INSERT INTO signal_readings VALUES ('rts', 'EDGE', 'RemoteConfirm', ?, NULL, ?, ?, ?, ?)",
                [t, signal, str(value), value, ok],
            )
    return times


def _ranges(first: date, last: date) -> list[dict]:
    mid = first + (last - first) // 2
    month_start = date(mid.year, mid.month, 1)
    next_month = date(mid.year + (mid.month == 12), mid.month % 12 + 1, 1)
    return [
        {},
        {"from": mid.isoformat()},
        {"to": mid.isoformat()},
        {
            "from": month_start.isoformat(),
            "to": (next_month - timedelta(days=1)).isoformat(),
        },
        {
            "from": (first + timedelta(days=9)).isoformat(),
            "to": (last - timedelta(days=11)).isoformat(),
        },
        {"from": mid.isoformat(), "to": mid.isoformat()},
        {"from": first.isoformat(), "to": first.isoformat()},
        {"from": last.isoformat(), "to": last.isoformat()},
        {"from": "2031-01-01", "to": "2031-01-31"},
        {"from": "2000-01-01", "to": "2000-01-31"},
        {"from": "2000-01-01", "to": (first + timedelta(days=3)).isoformat()},
        {"from": mid.isoformat(), "to": "2031-01-01"},
        # invalid
        {"from": last.isoformat(), "to": first.isoformat()},
        {"from": "not-a-date"},
        {"to": "2026-13-45"},
    ]


def _normalise(body):
    """Things that legitimately differ between runs or implementations."""
    if isinstance(body, dict) and isinstance(body.get("detail"), list):
        return {
            "detail": "<validation>"
        }  # FastAPI's exact error structure is not part of the contract
    if isinstance(body, list):
        return [_normalise(x) for x in body]
    if isinstance(body, dict):
        return {
            k: ("<now>" if k == "acknowledged_at" and v is not None else _normalise(v))
            for k, v in body.items()
        }
    return body


class Recorder:
    def __init__(self, client: TestClient):
        self.client = client
        self.cases: list[dict] = []

    def get(self, path: str, **params) -> dict | list:
        qs = urlencode({k: v for k, v in params.items() if v is not None})
        url = f"{path}?{qs}" if qs else path
        return self.call("GET", url)

    def call(self, method: str, url: str):
        r = self.client.request(method, url)
        try:
            body = r.json()
        except ValueError:
            body = r.text
        self.cases.append(
            {
                "method": method,
                "url": url,
                "status": r.status_code,
                "body": _normalise(body),
            }
        )
        return body


def record(client: TestClient) -> list[dict]:
    rec = Recorder(client)
    span = rec.get("/api/span")
    first, last = (
        date.fromisoformat(span["first_day"]),
        date.fromisoformat(span["last_day"]),
    )
    ranges = _ranges(first, last)

    # --- period endpoints x periods
    for path in RANGE_ENDPOINTS:
        for r in ranges:
            rec.get(path, **r)

    mid = {"from": (first + timedelta(days=20)).isoformat()}
    # --- endpoint-specific parameters
    for limit in (1, 5, 5000, 0, 5001, "x"):
        rec.get("/api/trips/segments", limit=limit)
        rec.get("/api/doors/timeline", limit=limit)
    rec.get("/api/trips/segments", limit=3, **mid)
    codes = [w["code"] for w in rec.get("/api/warnings/frequency")]
    for code in codes[:6] + ["$NOPE", ""]:
        rec.get("/api/warnings/events", code=code, limit=7)
    for limit, offset in (
        (100, 0),
        (10, 0),
        (10, 10),
        (10, 100000),
        (1000, 0),
        (1001, 0),
        (10, -1),
    ):
        rec.get("/api/warnings/events", limit=limit, offset=offset)
    if codes:  # a car fed by its trip logs (M80) has no warning code
        rec.get("/api/warnings/events", code=codes[0], limit=5, offset=3, **mid)

    faults = rec.get("/api/dtcs/frequency")
    pairs = sorted({(f["ecu"], f["dtc_code"]) for f in faults})
    for ecu in sorted({e for e, _ in pairs}) + ["NOPE"]:
        rec.get("/api/dtcs/events", ecu=ecu, limit=50)
    for ecu, dtc in pairs + [("ADU", "ZZZZZ")]:
        rec.get("/api/dtcs/events", ecu=ecu, dtc_code=dtc)
        rec.get("/api/dtcs/events", ecu=ecu, dtc_code=dtc, **mid)
        rec.get("/api/dtcs/snapshots", ecu=ecu, dtc_code=dtc)
        rec.get("/api/dtcs/frames", ecu=ecu, dtc_code=dtc)
        rec.get("/api/dtcs/frame-summary", ecu=ecu, dtc_code=dtc)
    rec.get("/api/dtcs/events", limit=3)
    rec.get("/api/dtcs/events", limit=0)
    rec.get("/api/dtcs/snapshots")
    rec.get("/api/dtcs/snapshots", ecu="ADU")
    rec.get("/api/dtcs/frames", dtc_code="X")
    rec.get("/api/dtcs/frame-summary", dtc_code="X")

    readouts = rec.get("/api/dtcs/readouts")
    for tx in [r["transaction_id"] for r in readouts]:
        rec.get("/api/dtcs/context", transaction_id=tx)
    for tx in [r["transaction_id"] for r in readouts[:3]]:
        for hours in (0.25, 0.5, 6, 48, 0, 49, -1):
            rec.get("/api/dtcs/context", transaction_id=tx, window_hours=hours)
    rec.get("/api/dtcs/context", transaction_id="nope")
    rec.get("/api/dtcs/context")

    # --- one day (M49): every third day of the data, the days around its edges, a day with nothing, bad dates
    rec.get("/api/day")
    for offset in range(-2, (last - first).days + 3, 3):
        rec.get("/api/day", date=(first + timedelta(days=offset)).isoformat())
    rec.get("/api/day", date=last.isoformat())
    rec.get("/api/day", date="2031-01-01")
    for bad in ("x", "2026-02-30", ""):
        rec.get("/api/day", date=bad)

    # --- trip logs of an OBD adapter (M74): every drive, an unknown one, none named
    for trip in rec.get("/api/obd/trips")["trips"]:
        rec.get("/api/obd/trip", trip_id=trip["trip_id"])
    rec.get("/api/obd/trip", trip_id="nope")
    rec.get("/api/obd/trip")

    rec.get("/api/service-log")
    rec.get("/api/car-mesh")  # the sample cars have none: the same 404 on both apps
    rec.get("/api/signals/values")
    rec.get("/api/status/tire-forecast")
    rec.get("/api/forecast")
    rec.get("/api/trends/change-points")
    rec.get("/api/trips/routines")
    rec.get("/api/dtcs/comeback")
    rec.get("/api/dtcs/frame-voltage")
    rec.get("/api/forecast/month")
    rec.get("/api/codes/unmapped")
    rec.get("/api/maintenance/oil")
    rec.get("/api/status/car-warnings")
    rec.get("/api/garage")
    rec.get("/api/status/warning-flags")
    names = [f["flag"] for f in rec.get("/api/status/warning-flags")["flags"]]
    for name in names:
        rec.get("/api/status/warning-flags/hints", flag=name)
    for hours in (0.25, 0.5, 6, 48, 0, 49, -1, "x") if names else ():
        rec.get("/api/status/warning-flags/hints", flag=names[0], window_hours=hours)
    rec.get(
        "/api/status/warning-flags/hints", flag="vdt_2_warningpt_1_0"
    )  # a flag that never changes
    rec.get("/api/status/warning-flags/hints", flag="nope")
    rec.get("/api/status/warning-flags/hints")

    # --- diagnostic tool
    reports = rec.get("/api/diag/reports")
    rec.get("/api/diag/history")
    ids = [r["report_id"] for r in reports]
    for rid in ids + ["nope"]:
        rec.get(f"/api/diag/reports/{rid}")
        rec.get(f"/api/diag/reports/{rid}/frames")
    for a in ids:
        for b in ids:
            rec.get("/api/diag/compare", a=a, b=b)
    if ids:  # a car fed by its trip logs (M80) has no diagnostic report
        rec.get("/api/diag/compare", a=ids[0], b="nope")
        rec.get("/api/diag/compare", a="nope", b=ids[0])
        rec.get("/api/diag/compare", a=ids[0])

    # --- alerts: reads first, then the state changes in a fixed order
    for status in ("new", "acknowledged", "all", "bogus"):
        rec.get("/api/alerts", status=status)
    rec.get("/api/alerts")
    rec.get("/api/overview")
    new = rec.get("/api/alerts", status="new")
    if new:
        rec.call("POST", f"/api/alerts/{new[0]['alert_id']}/acknowledge")
        rec.call("POST", f"/api/alerts/{new[0]['alert_id']}/acknowledge")  # idempotent
        rec.get("/api/alerts", status="new")
        rec.get("/api/alerts", status="acknowledged")
        rec.get("/api/overview")
    rec.call("POST", "/api/alerts/999999/acknowledge")
    rec.call("POST", "/api/alerts/abc/acknowledge")
    rec.call("POST", "/api/alerts/acknowledge-all")
    rec.call("POST", "/api/alerts/acknowledge-all")
    rec.get("/api/alerts", status="all")
    rec.get("/api/overview")

    # --- routing
    rec.get("/api/nope")
    rec.call("POST", "/api/overview")
    rec.call("GET", "/api/alerts/1/acknowledge")
    return rec.cases


def add_obdlink_report(con, model_id: str, folder: Path) -> None:
    """M83: an OBDLink report next to the diagnostic tool's, the newest of the car's reports. Only in the recorded
    database, never in the sample files: both apps must then give Mazda's figures from the tool's report."""
    profile = MAZDA_PROFILES[model_id]
    r = Report(datetime(2026, 12, 19, 14, 48), 6491, 150, 60.0, 16.0, 12.0)
    path = folder / file_name(r, profile.timezone)
    path.write_text(report_html(r, profile.vin, profile.timezone), encoding="utf-8")
    load_diag(con, path)


def add_silent_unit(con) -> None:
    """M85: one more read-out, a minute after the newest, in which the first unit with a listed fault does not answer
    and every other unit says what it said before. Only in the recorded database, never in the sample files."""
    newest = con.execute("SELECT transaction_id FROM v_newest_readout").fetchone()
    silent = (
        newest
        and con.execute(
            "SELECT min(ecu) FROM dtc_readings WHERE transaction_id = ? AND kind = 'fault'",
            newest,
        ).fetchone()
    )
    if not silent or silent[0] is None:
        return
    con.execute(
        "INSERT INTO dtc_headers SELECT 'silent-unit', vin, copied_at + INTERVAL 1 MINUTE, acquired_at, "
        "triggered_at + INTERVAL 1 MINUTE, odometer_km FROM dtc_headers WHERE transaction_id = ?",
        newest,
    )
    con.execute(
        "INSERT INTO dtc_readings SELECT 'silent-unit', * EXCLUDE (transaction_id) FROM dtc_readings "
        "WHERE transaction_id = ? AND ecu <> ?",
        [*newest, *silent],
    )
    con.execute(
        "INSERT INTO dtc_readings VALUES ('silent-unit', ?, 'read_error', '19 02 8F', NULL, NULL, 4, NULL, NULL)",
        silent,
    )


def add_gauge_litres(con) -> None:
    """M96: the CX-60's litres counted by the gauge instead of the tank's size. Only in the recorded database, never
    in the sample files, so that both apps answer for a car with the setting and for one without."""
    con.execute("INSERT INTO ref_settings (key, value) VALUES ('gauge_litres', '48.5')")


def generate(out: Path, source_db: Path | None = None, model_id: str = "cx5") -> dict:
    """Record the goldens of one model into ``out``. With ``source_db`` (e.g. your real database) that
    database is used instead of the model's sample data; it is copied first because the alert requests
    change state."""
    # mesh_dir=None: the owner's bought 3D model (M73) never goes into a recorded pack
    model = dataclasses.replace(load_registry(REPO).get(model_id), mesh_dir=None)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "contract.duckdb"
        if source_db:
            shutil.copyfile(source_db, db)
        else:
            sample = REPO / "sample_data" / model.id
            ingest(sample, db, model.codes_dir, sample / "settings.yaml")
            evaluate(db, model.alerts_path)
        edge = duckdb.connect(str(db))
        add_tire_clock_snapshots(
            edge, TIRE_CLOCK_EDGE_CASES, datetime(2026, 4, 2, 3, 0, 0)
        )
        if not source_db and model.id in MAZDA_PROFILES:
            add_obdlink_report(edge, model.id, Path(tmp))
            add_silent_unit(edge)
        if not source_db and model.id == "cx60":
            add_gauge_litres(edge)
        edge.close()
        build_pack(db, out / "sample.cx5pack", model=model)
        previous = os.environ.get("MAZDA_DB")
        os.environ["MAZDA_DB"] = str(db)
        try:
            cases = record(TestClient(app))
        finally:
            if previous is None:
                del os.environ["MAZDA_DB"]
            else:
                os.environ["MAZDA_DB"] = previous
    (out / "golden.json").write_text(
        json.dumps(cases, indent=None, separators=(",", ":"))
    )
    return {"cases": len(cases), "bytes": (out / "golden.json").stat().st_size}


def sample_models() -> list[str]:
    """The models that have synthetic data to record goldens from."""
    return [
        m.id
        for m in load_registry(REPO).models
        if (REPO / "sample_data" / m.id).is_dir()
    ]


def generate_all(out: Path) -> dict[str, dict]:
    """One folder of goldens per model: ``out/<model>/``. Files left by the single-model layout
    (``out/golden.json``) are removed, or the old format would be replayed."""
    for stale in ("golden.json", "sample.cx5pack"):
        (out / stale).unlink(missing_ok=True)
    return {m: generate(out / m, None, m) for m in sample_models()}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", type=Path, default=REPO / "mobile" / "contract")
    ap.add_argument(
        "--db",
        type=Path,
        help="record from this database instead of the sample data (it is copied); written to --out itself",
    )
    ap.add_argument(
        "--model", help="the model the --db belongs to (default: the default model)"
    )
    args = ap.parse_args()
    if args.db:
        model = args.model or load_registry(REPO).default.id
        infos = {model: generate(args.out, args.db, model)}
    else:
        infos = generate_all(args.out)
    for model, info in infos.items():
        print(
            f"{model}: {info['cases']} golden responses ({info['bytes'] / 1024:.0f} KiB) + sample.cx5pack in {args.out}"
        )


if __name__ == "__main__":
    main()
