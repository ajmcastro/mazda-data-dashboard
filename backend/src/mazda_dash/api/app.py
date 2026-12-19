"""Read-only JSON API over the DuckDB model views.

Endpoints that describe a period take optional ``from`` / ``to`` days (see ``dates.py``).
Endpoints that describe a *state* (active faults, alerts, the diagnostic-tool report, the
description lookups) deliberately ignore them."""

import datetime as dt
import os
import re
from datetime import timedelta
from pathlib import Path
from typing import Literal

import duckdb
from fastapi import Body, Depends, FastAPI, HTTPException, Query, Response
from fastapi.responses import FileResponse

from ..forecast import FORECAST_SQL as PACE_SQL
from ..importer import ImportBusy, ImportRefused, import_upload, past_imports
from ..model.settings import add_service_entry, load_service_log
from ..models import Model
from ..route import MAX_ACCURACY_M, find_log, read_fixes, without_ends
from ..tires import FORECAST_SQL, MIN_READINGS, MIN_SPAN_DAYS, WINDOW_DAYS
from . import models as m
from .changes import change_points
from .comeback import fault_comeback
from .dates import DateRange, date_range
from .day import day
from .db import Selected, db_path, get_con, get_rw_con, has_table, one, rows
from .driving import driving_pattern
from .episodes import warning_episodes
from .health import data_health
from .month import month_forecast
from .obd import obd_trip, obd_trips
from .refuels import refuels
from .routines import driving_routines
from .selection import registry
from .service import service_log
from .trends import PRICED, monthly_metrics
from .unusual import unusual_reports
from .voltage import frame_voltage

app = FastAPI(title="Mazda data dashboard API", version="0.2.0")
Con = Depends(get_con)
RwCon = Depends(get_rw_con)
Range = Depends(date_range)


@app.get("/api/health", response_model=m.Health)
def health(model: Model = Selected):
    path = db_path(model)
    return m.Health(
        status="ok", database=str(path), has_data=path.exists(), writable=writable()
    )


def writable() -> bool:
    """Whether this server may edit a model's own files (the service log). Not in the demo or under a test's
    database override (their databases were not built from the model's config folder), nor when
    ``MAZDA_READONLY`` is set."""
    return not any(
        os.environ.get(name)
        for name in ("MAZDA_READONLY", "MAZDA_DB_PREFIX", "MAZDA_DB")
    )


def _span(path: Path) -> dict:
    """First and last day of a model's Mazda data and whether it has trip logs; empty when it has none (or is
    being written)."""
    if not path.exists():
        return {}
    try:
        con = duckdb.connect(str(path), read_only=True)
    except duckdb.Error:
        return {}
    try:
        span = one(
            con,
            "SELECT CAST(min(read_at) AS DATE) AS first_day, CAST(max(read_at) AS DATE) AS last_day "
            "FROM v_odometer_readings",
        )
        try:
            span["trip_logs"] = bool(
                con.execute("SELECT count(*) FROM obd_trips").fetchone()[0]
            )
        except duckdb.Error:  # a database made before M74 has no trip logs
            span["trip_logs"] = False
        try:
            span["diag_reports"] = bool(
                con.execute("SELECT count(*) FROM diag_reports").fetchone()[0]
            )
        except duckdb.Error:
            span["diag_reports"] = False
        return span
    except duckdb.Error:
        return {}
    finally:
        con.close()


@app.get("/api/models", response_model=list[m.ModelInfo])
def list_models():
    """The car models, in display order, with what data each has. Not tied to one model."""
    reg = registry()
    out = []
    for model in reg.models:
        path = db_path(model)
        out.append(
            m.ModelInfo(
                id=model.id,
                name=model.name,
                platform=model.platform,
                default=model is reg.default,
                hidden_pages=list(model.hidden_pages),
                body=m.ModelBody(**model.body.as_dict()) if model.body else None,
                layout=[m.ModelUnit(**u.as_dict()) for u in model.layout],
                mesh=mesh_of(model) is not None,
                data_source=model.data_source,
                has_data=path.exists(),
                **_span(path),
            )
        )
    return out


NO_MESH = "No 3D model for this car (see `make car-mesh`)"


def mesh_of(model: Model) -> Path | None:
    """The model's own 3D file, but never under ``MAZDA_DB`` (tests and the goldens answer another database:
    the owner's bought file must not end up in what they record)."""
    return None if os.environ.get("MAZDA_DB") else model.mesh_path


@app.get(
    "/api/car-mesh",
    response_class=Response,
    responses={
        200: {"content": {"model/gltf-binary": {}}},
        404: {"description": NO_MESH},
    },
)
def car_mesh(model: Model = Selected):
    """The owner's own 3D model of the car (M73): ``models3d/<id>/car.glb``, made by ``make car-mesh``. Never in
    the repository or the demo; 404 when the model has none."""
    path = mesh_of(model)
    if path is None:
        raise HTTPException(404, NO_MESH)
    return Response(
        path.read_bytes(),
        media_type="model/gltf-binary",
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/api/span", response_model=m.DataSpan)
def data_span(con: duckdb.DuckDBPyConnection = Con):
    """First and last day with any data, used to bound the date pickers."""
    span = one(
        con,
        "SELECT CAST(min(read_at) AS DATE) AS first_day, CAST(max(read_at) AS DATE) AS last_day "
        "FROM v_odometer_readings",
    )
    return m.DataSpan(**span)


def _fuel_and_cost(ov: m.Overview) -> dict:
    """The litres and the cost of the overview's period, as estimates: the distance (odometer) times the
    average consumption, and times the cost per 100 km (which needs a fuel price)."""
    out: dict = {}
    km, l100, cost100 = (
        ov.km_in_range,
        ov.l_per_100km_in_range,
        ov.cost_per_100km_in_range,
    )
    if l100 is not None:
        out["l_per_100km_30d"] = round(l100, 2)
        if km is not None:
            out["fuel_l_30d"] = round(km * l100 / 100, 1)
    if cost100 is not None and ov.currency:
        out["cost_per_100km_30d"] = round(cost100, 2)
        out["currency"] = ov.currency
        if km is not None:
            out["fuel_cost_30d"] = round(km * cost100 / 100, 2)
    return out


# The car's trip logs on its "All cars" card (M75); the phone's engine/garage.ts runs the same text.
GARAGE_TRIPS_SQL = """
SELECT count(*) AS trips, round(sum(s.km), 1) AS trips_km,
       CASE WHEN count(s.litres) = count(*) THEN round(sum(s.litres), 2) END AS trips_litres,
       strftime(max(t.started_local), '%Y-%m-%d %H:%M') AS last_trip_local, min(t.vin) AS vin
FROM v_obd_trip_summary s JOIN v_obd_trips t USING (trip_id)
"""


def _garage_trips(con: duckdb.DuckDBPyConnection) -> dict:
    row = one(con, GARAGE_TRIPS_SQL)
    return row if row.get("trips") else {}


@app.get("/api/garage", response_model=m.Garage)
def garage(con: duckdb.DuckDBPyConnection = Con):
    """One car's headline figures for the "All cars" page, built from the overview, the oil countdown and
    the car's own warnings. The distance is for the 30 days up to the newest day with data. The trip logs'
    figures (M75) come apart, and are the whole card of a car known only from its logs."""
    span = data_span(con)
    trips = _garage_trips(con)
    if span.last_day is None:
        return m.Garage(has_data=False, **trips)
    first = max(span.first_day, span.last_day - timedelta(days=29))
    ov = overview(DateRange(first, span.last_day), con)
    oil = maintenance_oil(con)
    flags = car_warnings(con)
    ahead = forecast(con)
    return m.Garage(
        has_data=True,
        vin=ov.vin,
        odometer_km=ov.odometer_km,
        odometer_at=ov.odometer_at,
        last_reading_at=ov.data_to,
        from_day=first,
        to_day=span.last_day,
        km_last_30_days=ov.km_in_range,
        **_fuel_and_cost(ov),
        fuel_level_pct=ov.status.fuel_level_pct,
        range_km=ov.status.range_km,
        oil_remaining_km=oil.remaining_km,
        oil_read_at=oil.read_at,
        oil_date_first=ahead.oil_date_first,
        oil_date_last=ahead.oil_date_last,
        alerts_new=ov.alerts_new,
        active_faults=ov.active_faults,
        car_warnings_on=[f.label for f in flags.flags if f.is_on],
        **{k: v for k, v in trips.items() if k != "vin"},
    )


@app.get("/api/overview", response_model=m.Overview)
def overview(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    odo_where, odo_params = rng.clause("read_at")
    odo = one(
        con,
        f"SELECT read_at, odometer_km FROM v_odometer_readings {odo_where} "
        "ORDER BY odometer_km DESC, read_at DESC LIMIT 1",
        odo_params,
    )
    span = one(
        con, "SELECT min(read_at) AS a, max(read_at) AS b FROM v_odometer_readings"
    )

    # Distance driven in the range: odometer at its end minus the last reading before its
    # start (or the first reading inside it when the range starts before any data).
    km = None
    if odo:
        base = (
            one(
                con,
                "SELECT max(odometer_km) AS v FROM v_odometer_readings WHERE read_at < ?",
                [rng.start_ts],
            ).get("v")
            if rng.start_ts
            else None
        )
        if base is None:
            base = one(
                con,
                f"SELECT min(odometer_km) AS v FROM v_odometer_readings {odo_where}",
                odo_params,
            )["v"]
        km = odo["odometer_km"] - base

    st_where, st_params = rng.clause("s.created_at", "AND")
    status = one(
        con,
        "SELECT s.created_at AS at, s.fuel_level_pct, s.range_km, s.tire_fl_kpa, s.tire_fr_kpa, "
        "s.tire_rl_kpa, s.tire_rr_kpa, t.measured_at AS tire_measured_at, "
        "t.age_minutes AS tire_age_minutes, t.stale AS tire_stale, s.engine_state "
        "FROM v_vehicle_status s LEFT JOIN v_tire_snapshots t ON t.created_at = s.created_at "
        f"WHERE s.fuel_level_pct IS NOT NULL {st_where} ORDER BY s.created_at DESC LIMIT 1",
        st_params,
    )
    diag = one(
        con,
        # the newest report that has one: an OBDLink report does not (M83)
        "SELECT lifetime_l_per_100km FROM v_diag_summary WHERE lifetime_l_per_100km IS NOT NULL "
        "ORDER BY taken_at DESC, report_id LIMIT 1",
    )
    seg_where, seg_params = rng.clause("end_at")
    economy = one(
        con,
        "SELECT 100 * sum(fuel_l) / nullif(sum(km), 0) AS v, "
        "100 * sum(fuel_l * per_l) / nullif(sum(km), 0) AS cost, "
        f"(SELECT value FROM ref_settings WHERE key = 'fuel_currency') AS currency "
        f"FROM v_trip_segments {PRICED} {seg_where}",
        seg_params,
    )
    w_where, w_params = rng.clause("triggered_at")
    warnings = one(
        con,
        "SELECT (SELECT count(*) FROM warning_events) AS total, "
        f"(SELECT count(*) FROM warning_events {w_where}) AS in_range",
        w_params,
    )
    ev_where, ev_params = rng.clause("event_at")
    faults_seen = one(
        con,
        "SELECT count(*) AS n FROM (SELECT DISTINCT ecu, dtc_code, failure_type "
        f"FROM v_dtc_events {ev_where})",
        ev_params,
    )["n"]
    active = one(
        con,
        "SELECT count(*) FILTER (WHERE active_in_latest_readout) AS n FROM v_dtc_frequency",
    )["n"]
    al_where, al_params = rng.clause("created_at", "AND")
    alarm = one(
        con,
        "SELECT created_at, burglar_status, alarm_reason FROM v_alarm_events "
        f"WHERE (burglar_status > 1 OR alarm_reason > 0) {al_where} ORDER BY created_at DESC LIMIT 1",
        al_params,
    )
    first_day = span["a"].date() if span.get("a") else None
    last_day = span["b"].date() if span.get("b") else None
    return m.Overview(
        vin=one(con, "SELECT vin FROM warning_events LIMIT 1").get("vin"),
        odometer_km=odo.get("odometer_km"),
        odometer_at=odo.get("read_at"),
        data_from=span.get("a"),
        data_to=span.get("b"),
        range_from=rng.start or first_day,
        range_to=rng.end or last_day,
        has_data_in_range=bool(odo),
        km_in_range=km,
        lifetime_l_per_100km=diag.get("lifetime_l_per_100km"),
        l_per_100km_in_range=economy["v"],
        cost_per_100km_in_range=economy["cost"],
        currency=economy["currency"] if economy["cost"] is not None else None,
        status=m.LatestStatus(**status),
        warnings_total=warnings["total"],
        warnings_in_range=warnings["in_range"],
        active_faults=active or 0,
        faults_seen=faults_seen,
        unmapped_codes=one(con, "SELECT count(*) AS n FROM v_unmapped_codes")["n"],
        alerts_new=(
            one(con, "SELECT count(*) AS n FROM alerts WHERE status = 'new'")["n"]
            if has_table(con, "alerts")
            else 0
        ),
        last_alarm=m.AlarmEvent(**alarm) if alarm else None,
    )


@app.get("/api/trends/monthly", response_model=list[m.MonthMetrics])
def trends_monthly(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """One row per calendar month in the period, for the month-by-month comparison page."""
    return monthly_metrics(con, rng)


@app.get("/api/odometer/daily", response_model=list[m.OdometerDay])
def odometer_daily(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    where, params = rng.clause("day")
    return rows(con, f"SELECT * FROM v_odometer_daily {where} ORDER BY day", params)


@app.get("/api/fuel/monthly", response_model=list[m.FuelMonth])
def fuel_monthly(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    # same aggregates as the v_fuel_monthly view, over the segments inside the range
    where, params = rng.clause("end_at")
    return rows(
        con,
        "SELECT strftime(date_trunc('month', end_at), '%Y-%m') AS month, count(*) AS segments, "
        "round(sum(km), 1) AS km, round(sum(fuel_l), 1) AS fuel_l, "
        "round(100 * sum(fuel_l) / nullif(sum(km), 0), 2) AS l_per_100km, "
        "round(sum(driving_seconds) / 3600.0, 1) AS driving_hours, "
        "round(sum(km) / nullif(sum(driving_seconds) / 3600.0, 0), 1) AS avg_speed_kmh "
        f"FROM v_trip_segments {where} GROUP BY 1 ORDER BY month",
        params,
    )


@app.get("/api/fuel/refuels", response_model=m.Refuels)
def fuel_refuels(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """Fill-ups in the period (M47): rises of the fuel level between two status snapshots, with the litres
    and an estimated cost when the tank size and a price are set, and what the owner noted paying."""
    return refuels(con, rng)


@app.post("/api/import", response_model=m.ImportSummary)
def import_export(
    name: str,
    body: bytes = Body(media_type="application/octet-stream"),
    model: Model = Selected,
):
    """Take Mazda's download (the zip, or one loose file) for this model: check it, store what is new in the
    model's data folder, load it as `make ingest` does and say what changed (M53). The Mac only; refused in the
    demo, with `MAZDA_READONLY`, for a file that is not an export or is about another car, and while another
    load runs."""
    if not writable():
        raise HTTPException(
            403, "This server is read-only (the demo, or MAZDA_READONLY is set)"
        )
    try:
        return import_upload(model, name, body)
    except ImportRefused as e:
        raise HTTPException(422, str(e)) from e
    except ImportBusy as e:
        raise HTTPException(503, str(e)) from e


@app.get("/api/imports", response_model=list[m.ImportSummary])
def imports(con: duckdb.DuckDBPyConnection = Con):
    """The loads made from the dashboard, newest first (M53). The Mac only: the table is not in a pack."""
    return past_imports(con)


@app.get("/api/service-log", response_model=m.ServiceLog)
def get_service_log(con: duckdb.DuckDBPyConnection = Con):
    """What the owner noted was done to the car (M50), newest first, and what the data hints at that the log
    does not have. A state, so it ignores the period."""
    return service_log(con)


@app.post("/api/service-log", response_model=m.ServiceAdded)
def add_to_service_log(
    entry: m.ServiceEntryIn,
    model: Model = Selected,
    con: duckdb.DuckDBPyConnection = RwCon,
):
    """Add one entry to the model's ``service_log.yaml`` and reload it. The file keeps everything it had; an
    entry it already has is not added twice. Refused in the demo and while ``make ingest`` holds the database."""
    if not writable():
        raise HTTPException(
            403, "This server is read-only (the demo, or MAZDA_READONLY is set)"
        )
    path = model.service_log_path
    try:
        added = add_service_entry(
            path, entry.date, entry.kind, entry.note, entry.odometer_km
        )
        entries = load_service_log(con, path)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    return m.ServiceAdded(added=added, entries=entries)


@app.get("/api/day", response_model=m.Day)
def one_day(date: dt.date | None = None, con: duckdb.DuckDBPyConnection = Con):
    """Everything the exports say about one day of the car's local calendar (M49), in time order."""
    return day(con, date)


@app.get("/api/obd/trips", response_model=m.ObdTrips)
def obd_trips_route(con: duckdb.DuckDBPyConnection = Con):
    """Every drive logged with an OBD adapter (M74), newest first, each with what its log recorded and the
    stretch of Mazda's data that encloses it. Not a period: a log is often newer than Mazda's latest export."""
    return obd_trips(con)


@app.get("/api/obd/trip", response_model=m.ObdTripDetail)
def obd_trip_route(trip_id: str, con: duckdb.DuckDBPyConnection = Con):
    """One logged drive (M74): its figures, the readings drawn as charts, time in each gear, every PID."""
    return obd_trip(con, trip_id)


NO_ROUTE = "No trip log file with positions for this drive in the car's data folder"
NO_MAP = "No offline map file: put a .pmtiles file in maps/ (see `make map-download`)"


@app.get("/api/obd/route", response_model=m.ObdRoute)
def obd_route(
    trip_id: str, model: Model = Selected, con: duckdb.DuckDBPyConnection = Con
):
    """The route of one logged drive for its map (M79), **on the Mac only**: the phone's GPS rows read from the
    drive's own ``.dlg`` (or the app's CSV log, M82) in the model's data folder now, never stored. The first and last ``route_privacy_m``
    metres are left out, and fixes less accurate than 50 m. 404 when the file is not there or has no position."""
    found = one(
        con, "SELECT source_file, vin FROM obd_trips WHERE trip_id = ?", [trip_id]
    )
    if not found:
        raise HTTPException(404, f"No trip {trip_id}")
    path = find_log(model.data_dir, trip_id, found["source_file"], found["vin"])
    fixes = read_fixes(path) if path else []
    if not fixes:
        raise HTTPException(404, NO_ROUTE)
    setting = one(con, "SELECT value FROM ref_settings WHERE key = 'route_privacy_m'")
    privacy = float(setting["value"]) if setting else 10.0
    kept, total = without_ends(fixes, privacy)
    return m.ObdRoute(
        trip_id=trip_id,
        privacy_m=privacy,
        route_m=round(total),
        max_accuracy_m=MAX_ACCURACY_M,
        points=[
            m.ObdRoutePoint(
                t_s=f.t_s,
                lat=round(f.lat, 6),
                lon=round(f.lon, 6),
                accuracy_m=None if f.accuracy_m is None else round(f.accuracy_m, 1),
            )
            for f in kept
        ],
    )


def map_file() -> Path | None:
    """The offline map (M79): the first ``.pmtiles`` in ``maps/`` of the repository, by name."""
    folder = registry().root / "maps"
    found = sorted(folder.glob("*.pmtiles")) if folder.is_dir() else []
    return found[0] if found else None


@app.get(
    "/api/map/tiles",
    response_class=FileResponse,
    responses={
        200: {"content": {"application/octet-stream": {}}},
        404: {"description": NO_MAP},
    },
)
def map_tiles():
    """The offline map file (PMTiles) the map of a drive is drawn on, read in parts with HTTP range requests.
    Not tied to a car model; on the Mac only."""
    path = map_file()
    if path is None:
        raise HTTPException(404, NO_MAP)
    return FileResponse(
        path,
        media_type="application/octet-stream",
        headers={"Cache-Control": "no-cache"},
    )


NO_FONT = "No label font for the map: run `make map-fonts`"
GLYPHS = re.compile(r"^\d{1,5}-\d{1,5}$")
FONT_NAME = re.compile(r"^[A-Za-z0-9 _-]{1,64}$")


@app.get(
    "/api/map/fonts/{fontstack}/{glyphs}.pbf",
    response_class=FileResponse,
    responses={
        200: {"content": {"application/x-protobuf": {}}},
        404: {"description": NO_FONT},
    },
)
def map_fonts(fontstack: str, glyphs: str):
    """The label fonts of a drive's map (M79): glyph files downloaded once by ``make map-fonts`` into
    ``maps/fonts/<font>/<range>.pbf``, so the map never asks a server for them. A stack of several fonts
    (comma-separated) answers with the first one there. Not tied to a car model; on the Mac only."""
    folder = registry().root / "maps" / "fonts"
    if not GLYPHS.match(glyphs):
        raise HTTPException(404, NO_FONT)
    for font in (f.strip() for f in fontstack.split(",")):
        if FONT_NAME.match(font):
            path = folder / font / f"{glyphs}.pbf"
            if path.is_file():
                return FileResponse(path, media_type="application/x-protobuf")
    raise HTTPException(404, NO_FONT)


@app.get("/api/trips/pattern", response_model=m.DrivingPattern)
def trips_pattern(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """How the car is driven in the period (M48): the stretches of driving between two status reports by
    length, with the consumption of each band, in total and by month."""
    return driving_pattern(con, rng)


@app.get("/api/trips/segments", response_model=list[m.TripSegment])
def trip_segments(
    limit: int = Query(500, ge=1, le=5000),
    rng: DateRange = Range,
    con: duckdb.DuckDBPyConnection = Con,
):
    where, params = rng.clause("end_at")
    return rows(
        con,
        f"SELECT * FROM v_trip_segments {where} ORDER BY end_at DESC, start_at DESC LIMIT ?",
        [*params, limit],
    )


@app.get("/api/status/timeline", response_model=list[m.StatusPoint])
def status_timeline(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    where, params = rng.clause("created_at")
    return rows(
        con,
        "SELECT created_at, odometer_km, fuel_level_pct, range_km, trip_km, engine_state, "
        "tire_fl_kpa, tire_fr_kpa, tire_rl_kpa, tire_rr_kpa "
        f"FROM v_vehicle_status {where} ORDER BY created_at",
        params,
    )


@app.get("/api/status/tires", response_model=list[m.TireReading])
def tire_readings(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """Tire pressures by the time the car MEASURED them (see v_tire_readings), oldest first."""
    where, params = rng.clause("reading_at")
    return rows(
        con,
        "SELECT reading_at, time_known, first_snapshot_at, last_snapshot_at, snapshots, age_minutes, "
        "last_age_minutes, stale, tire_fl_kpa, tire_fr_kpa, tire_rl_kpa, tire_rr_kpa "
        f"FROM v_tire_readings {where} ORDER BY reading_at, time_known",
        params,
    )


@app.get("/api/doors/timeline", response_model=list[m.DoorPoint])
def doors_timeline(
    limit: int = Query(200, ge=1, le=5000),
    rng: DateRange = Range,
    con: duckdb.DuckDBPyConnection = Con,
):
    where, params = rng.clause("created_at")
    return rows(
        con,
        f"SELECT * FROM v_door_status {where} ORDER BY created_at DESC LIMIT ?",
        [*params, limit],
    )


@app.get("/api/alarms", response_model=list[m.AlarmEvent])
def alarms(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    where, params = rng.clause("created_at")
    return rows(
        con, f"SELECT * FROM v_alarm_events {where} ORDER BY created_at DESC", params
    )


@app.get("/api/warnings/frequency", response_model=list[m.WarningFrequency])
def warning_frequency(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    # same aggregates as v_warning_frequency; the share is relative to the events in range
    where, params = rng.clause("triggered_at")
    return rows(
        con,
        "SELECT code, any_value(title) AS title, any_value(severity) AS severity, "
        "bool_or(known) AS known, count(*) AS events, "
        f"round(100.0 * count(*) / (SELECT count(*) FROM warning_events {where}), 1) AS pct_of_events, "
        "count(DISTINCT CAST(triggered_at AS DATE)) AS days_seen, "
        "min(triggered_at) AS first_seen, max(triggered_at) AS last_seen "
        f"FROM v_warnings {where} GROUP BY code ORDER BY events DESC, code",
        [*params, *params],
    )


@app.get("/api/forecast/month", response_model=m.MonthForecast)
def forecast_month(con: duckdb.DuckDBPyConnection = Con):
    """The next 30 days at this pace (M71): distance, fuel and estimated cost as a range, from the car's own last
    90 days. A state, counted from the newest day with data."""
    return month_forecast(con)


@app.get("/api/dtcs/frame-voltage", response_model=m.FrameVoltage)
def dtcs_frame_voltage(con: duckdb.DuckDBPyConnection = Con):
    """The supply voltage of the freeze frames over time, by engine state, with a temperature-adjusted trend
    when there are enough frames (M68). A state, from all the frames."""
    return frame_voltage(con)


@app.get("/api/dtcs/comeback", response_model=m.Comeback)
def dtcs_comeback(con: duckdb.DuckDBPyConnection = Con):
    """For every fault ever listed: its read-outs, when it stopped being listed and when it came back (M67),
    with a Kaplan–Meier estimate from three waits that ended. A state, from all the read-outs."""
    return fault_comeback(con)


@app.get("/api/trips/routines", response_model=m.Routines)
def trips_routines(con: duckdb.DuckDBPyConnection = Con):
    """The stretches grouped into the car's recurring kinds of stretch (M66), from all the data (a state)."""
    return driving_routines(con)


@app.get("/api/trends/change-points", response_model=m.ChangePoints)
def trends_change_points(con: duckdb.DuckDBPyConnection = Con):
    """Where the consumption stepped up or down (M65), from all the data (a state, not a period): the
    segments of constant level, each with its share of short stretches as context."""
    return change_points(con)


@app.get("/api/status/unusual", response_model=m.UnusualReports)
def status_unusual(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """The status and door reports of the period least like the car's other reports (M64), each with its
    reasons. Unlike the car's other reports, never a fault."""
    return unusual_reports(con, rng)


@app.get("/api/warnings/episodes", response_model=m.WarningEpisodes)
def warnings_episodes(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """The warnings as episodes and recurring patterns (M63): which codes usually turn up together. A hint
    for reading the warnings, never the meaning of a code."""
    return warning_episodes(con, rng)


@app.get("/api/warnings/daily", response_model=list[m.WarningDay])
def warning_daily(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    where, params = rng.clause("triggered_at", "AND")
    return rows(
        con,
        "SELECT CAST(triggered_at AS DATE) AS day, code, count(*) AS events FROM v_warnings "
        f"WHERE triggered_at IS NOT NULL {where} GROUP BY 1, 2 ORDER BY 1, 2",
        params,
    )


OCCUPANCY_COUNTS = """
    count(*) AS readings,
    count(*) FILTER (WHERE driver_belt = 1) AS belted_readings,
    count(*) FILTER (WHERE driver_belt = 1 AND passenger_belt = 1) AS passenger_readings,
    count(*) FILTER (WHERE driver_belt = 1 AND (rear_left_belt = 1 OR rear_right_belt = 1)) AS rear_readings,
    count(*) FILTER (WHERE driver_belt = 1 AND rear_left_belt = 1) AS rear_left_readings,
    count(*) FILTER (WHERE driver_belt = 1 AND rear_right_belt = 1) AS rear_right_readings,
    count(*) FILTER (WHERE driver_belt = 1 AND coalesce(passenger_belt, 0) = 0
                     AND coalesce(rear_left_belt, 0) = 0 AND coalesce(rear_right_belt, 0) = 0)
        AS driver_only_readings"""
# the seat sensors (M72) among the same readings, documented values only (v_seat_sensors); the seats in the
# order the panel draws them
SEAT_SENSORS = (
    "SELECT seat, count(*) FILTER (WHERE state <> 'unknown') AS readings, "
    "count(*) FILTER (WHERE label = 'Occupied') AS occupied_readings, "
    "arg_max(value, created_at) AS latest_value, arg_max(label, created_at) AS latest_label, "
    "arg_max(state, created_at) AS latest_state, max(created_at) AS latest_at "
    "FROM v_seat_sensors WHERE TRUE {where} GROUP BY seat "
    "ORDER BY CASE seat WHEN 'passenger' THEN 1 WHEN 'rear_left' THEN 2 WHEN 'rear_center' THEN 3 ELSE 4 END"
)


@app.get("/api/status/occupancy", response_model=m.Occupancy)
def occupancy(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """Who rides (M37): among the status snapshots with the driver's belt buckled (the car is being used),
    how many had the front passenger's or a rear belt buckled too; and, where the platform documents them
    (M72), what each seat's sensor read among the same snapshots."""
    where, params = rng.clause("created_at", "AND")
    base = f"FROM v_occupancy WHERE driver_belt IS NOT NULL {where}"
    total = one(con, f"SELECT {OCCUPANCY_COUNTS} {base}", params)
    months = rows(
        con,
        "SELECT strftime(date_trunc('month', created_at), '%Y-%m') AS month, "
        "count(*) FILTER (WHERE driver_belt = 1) AS belted_readings, "
        "count(*) FILTER (WHERE driver_belt = 1 AND passenger_belt = 1) AS passenger_readings, "
        "count(*) FILTER (WHERE driver_belt = 1 AND (rear_left_belt = 1 OR rear_right_belt = 1)) AS rear_readings "
        f"{base} GROUP BY 1 HAVING count(*) FILTER (WHERE driver_belt = 1) > 0 ORDER BY 1",
        params,
    )
    sensors = rows(con, SEAT_SENSORS.format(where=where), params)
    return m.Occupancy(
        available=total["readings"] > 0, months=months, sensors=sensors, **total
    )


@app.get("/api/signals/values", response_model=m.SignalValues)
def signal_values(con: duckdb.DuckDBPyConnection = Con):
    """What the values of some signals mean, as Mazda documents them for the model's platform (M72). Empty
    for a model whose platform has no documented values. A state, so it ignores the period."""
    cfg = one(
        con,
        "SELECT max(value) FILTER (WHERE key = 'platform') AS platform, "
        "max(value) FILTER (WHERE key = 'signal_values_source') AS source FROM ref_settings",
    )
    values = rows(
        con,
        "SELECT signal, value, label, state FROM ref_signal_values ORDER BY signal, value",
    )
    return m.SignalValues(platform=cfg["platform"], source=cfg["source"], values=values)


@app.get("/api/data/health", response_model=m.DataHealth)
def data_health_route(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """What each export covers, the silences between status reports and the signals the car flags as
    Invalid, in the period (M46). It describes the data, not the car."""
    return data_health(con, rng)


@app.get("/api/activity/pattern", response_model=m.ActivityPattern)
def activity_pattern(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """When the car is used, by hour of the day and by weekday, in the car's local time (M35).
    A moment is a warning or a drive seen by two close status snapshots (`v_activity_events`)."""
    where, params = rng.clause("at_utc")
    zone = one(
        con,
        "SELECT coalesce(max(value) FILTER (WHERE key = 'car_timezone'), 'UTC') AS zone FROM ref_settings",
    )["zone"]
    hours = rows(
        con,
        f"""WITH ev AS (SELECT * FROM v_activity_events {where})
            SELECT h.hr AS hour,
                   count(DISTINCT CAST(ev.local_at AS DATE)) AS active_days,
                   count(DISTINCT ev.code) AS warning_codes,
                   round(coalesce(sum(ev.km), 0), 1) AS km,
                   count(*) FILTER (WHERE ev.kind = 'drive') AS drives
            FROM range(24) h(hr) LEFT JOIN ev ON hour(ev.local_at) = h.hr
            WHERE (SELECT count(*) FROM ev) > 0
            GROUP BY h.hr ORDER BY h.hr""",
        params,
    )
    weekdays = rows(
        con,
        f"""WITH ev AS (SELECT * FROM v_activity_events {where}),
                 span AS (SELECT CAST(min(local_at) AS DATE) AS a, CAST(max(local_at) AS DATE) AS b FROM ev),
                 cal AS (SELECT isodow(g.d) - 1 AS wd, count(*) AS calendar_days
                         FROM span, generate_series(span.a, span.b, INTERVAL 1 DAY) g(d) GROUP BY 1),
                 day AS (SELECT CAST(local_at AS DATE) AS d, sum(km) AS km,
                                count(*) FILTER (WHERE kind = 'warning') AS warns
                         FROM ev GROUP BY 1)
            SELECT w.wd AS weekday, coalesce(max(cal.calendar_days), 0) AS calendar_days,
                   count(day.d) AS active_days,
                   count(*) FILTER (WHERE day.warns > 0) AS warning_days,
                   round(coalesce(sum(day.km), 0), 1) AS km
            FROM range(7) w(wd) LEFT JOIN cal ON cal.wd = w.wd
                 LEFT JOIN day ON isodow(day.d) - 1 = w.wd
            WHERE (SELECT count(*) FROM ev) > 0
            GROUP BY w.wd ORDER BY w.wd""",
        params,
    )
    return m.ActivityPattern(time_zone=zone, hours=hours, weekdays=weekdays)


@app.get("/api/warnings/events", response_model=m.WarningPage)
def warning_events(
    code: str | None = None,
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    rng: DateRange = Range,
    con: duckdb.DuckDBPyConnection = Con,
):
    conds, params = rng.conds("triggered_at")
    if code:
        conds.append("code = ?")
        params.append(code)
    where = "WHERE " + " AND ".join(conds) if conds else ""
    total = one(con, f"SELECT count(*) AS n FROM v_warnings {where}", params)["n"]
    items = rows(
        con,
        "SELECT transaction_id, triggered_at, odometer_km, code, title, severity, known "
        f"FROM v_warnings {where} ORDER BY triggered_at DESC NULLS LAST, code, transaction_id LIMIT ? OFFSET ?",
        [*params, limit, offset],
    )
    return m.WarningPage(total=total, items=items)


@app.get("/api/dtcs/frequency", response_model=list[m.DtcFrequency])
def dtc_frequency(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    """Per fault: read-outs and first/last seen *within the range*. Faults still active in the
    latest read-out are always listed (that is a state), with all-time dates if they were not
    reported inside the range."""
    where, params = rng.clause("event_at")
    return rows(
        con,
        f"""WITH everything AS (
                SELECT ecu, dtc_code, failure_type, any_value(ecu_title) AS ecu_title,
                       any_value(title) AS title, any_value(severity) AS severity,
                       min(event_at) AS first_seen, max(event_at) AS last_seen,
                       min(odometer_km) AS first_odometer_km, max(odometer_km) AS last_odometer_km,
                       bool_or(transaction_id = (SELECT transaction_id FROM v_dtc_headers
                                                 ORDER BY copied_at DESC LIMIT 1)) AS active
                FROM v_dtc_events GROUP BY ecu, dtc_code, failure_type),
            inside AS (
                SELECT ecu, dtc_code, failure_type, count(DISTINCT transaction_id) AS readouts,
                       min(event_at) AS first_seen, max(event_at) AS last_seen,
                       min(odometer_km) AS first_odometer_km, max(odometer_km) AS last_odometer_km
                FROM v_dtc_events {where} GROUP BY ecu, dtc_code, failure_type)
            SELECT e.ecu, e.ecu_title, e.dtc_code, e.failure_type, e.title, e.severity,
                   coalesce(i.readouts, 0) AS readouts,
                   coalesce(i.first_seen, e.first_seen) AS first_seen,
                   coalesce(i.last_seen, e.last_seen) AS last_seen,
                   coalesce(i.first_odometer_km, e.first_odometer_km) AS first_odometer_km,
                   coalesce(i.last_odometer_km, e.last_odometer_km) AS last_odometer_km,
                   e.active AS active_in_latest_readout
            FROM everything e LEFT JOIN inside i USING (ecu, dtc_code, failure_type)
            WHERE i.readouts > 0 OR e.active
            ORDER BY e.active DESC, last_seen DESC, e.ecu, e.dtc_code, e.failure_type""",
        params,
    )


@app.get("/api/dtcs/events", response_model=list[m.DtcEvent])
def dtc_events(
    ecu: str | None = None,
    dtc_code: str | None = None,
    limit: int = Query(500, ge=1, le=5000),
    rng: DateRange = Range,
    con: duckdb.DuckDBPyConnection = Con,
):
    conds, params = rng.conds("event_at")
    for col, val in (("ecu", ecu), ("dtc_code", dtc_code)):
        if val:
            conds.append(f"{col} = ?")
            params.append(val)
    where = "WHERE " + " AND ".join(conds) if conds else ""
    return rows(
        con,
        "SELECT transaction_id, event_at, odometer_km, ecu, dtc_code, failure_type, title, severity, "
        "failure_type_title, system, confirmed, pending, test_failed, warning_indicator "
        f"FROM v_dtc_events {where} ORDER BY event_at DESC, ecu, dtc_code, failure_type, transaction_id LIMIT ?",
        [*params, limit],
    )


@app.get("/api/dtcs/readouts", response_model=list[m.Readout])
def dtc_readouts(rng: DateRange = Range, con: duckdb.DuckDBPyConnection = Con):
    where, params = rng.clause("event_at")
    return rows(
        con,
        "SELECT transaction_id, event_at, odometer_km, faults, read_errors, ecus_reported "
        f"FROM v_dtc_readout_summary {where} ORDER BY event_at DESC, transaction_id",
        params,
    )


@app.get("/api/dtcs/snapshots", response_model=list[m.SnapshotSignal])
def dtc_snapshots(ecu: str, dtc_code: str, con: duckdb.DuckDBPyConnection = Con):
    return rows(
        con,
        "SELECT transaction_id, record_number, snapshot_at, odometer_km, signal, value, value_num "
        "FROM v_dtc_snapshot_signals WHERE ecu = ? AND dtc_code = ? "
        "ORDER BY snapshot_at DESC NULLS LAST, record_number, signal, transaction_id",
        [ecu, dtc_code],
    )


@app.get("/api/codes/unmapped", response_model=list[m.UnmappedCode])
def unmapped(con: duckdb.DuckDBPyConnection = Con):
    return rows(
        con, "SELECT * FROM v_unmapped_codes ORDER BY kind, occurrences DESC, code"
    )


ALERT_COLS = "alert_id, dedup_key, rule, severity, title, detail, link, occurred_at, created_at, status, acknowledged_at"


@app.get("/api/alerts", response_model=list[m.Alert])
def list_alerts(
    status: Literal["new", "acknowledged", "all"] = "new",
    con: duckdb.DuckDBPyConnection = Con,
):
    if not has_table(con, "alerts"):
        return []
    where, params = ("", []) if status == "all" else ("WHERE status = ?", [status])
    return rows(
        con,
        f"SELECT {ALERT_COLS} FROM alerts {where} "
        "ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, "
        "occurred_at DESC NULLS LAST, alert_id DESC",
        params,
    )


@app.post("/api/alerts/acknowledge-all", response_model=m.Acknowledged)
def acknowledge_all(con: duckdb.DuckDBPyConnection = RwCon):
    if not has_table(con, "alerts"):
        return m.Acknowledged(acknowledged=0)
    n = con.execute(
        "UPDATE alerts SET status = 'acknowledged', acknowledged_at = now()::TIMESTAMP "
        "WHERE status = 'new'"
    ).fetchone()[0]
    return m.Acknowledged(acknowledged=n)


@app.post("/api/alerts/{alert_id}/acknowledge", response_model=m.Alert)
def acknowledge(alert_id: int, con: duckdb.DuckDBPyConnection = RwCon):
    if has_table(con, "alerts"):
        con.execute(
            "UPDATE alerts SET status = 'acknowledged', acknowledged_at = now()::TIMESTAMP "
            "WHERE alert_id = ? AND status = 'new'",
            [alert_id],
        )
    found = (
        rows(con, f"SELECT {ALERT_COLS} FROM alerts WHERE alert_id = ?", [alert_id])
        if has_table(con, "alerts")
        else []
    )
    if not found:
        raise HTTPException(404, f"No alert with id {alert_id}")
    return found[0]


# ---------------------------------------------------------------- maintenance


@app.get("/api/forecast", response_model=m.Forecast)
def forecast(con: duckdb.DuckDBPyConnection = Con):
    """The oil change as two dates and the year's distance against a limit, from the recent pace (M52). A
    state counted from the newest day with data, so it ignores the period."""
    found = one(con, PACE_SQL)
    return m.Forecast(has_data=bool(found), **found)


@app.get("/api/status/tire-forecast", response_model=m.TireForecast)
def tire_forecast(con: duckdb.DuckDBPyConnection = Con):
    """Per wheel, whether it is losing pressure against the other three and when it reaches the limit of the
    low-pressure alert at that rate (M51). A state over the newest measurements, so it ignores the period."""
    limit = one(
        con,
        "SELECT coalesce(try_cast(max(value) FILTER (WHERE key = 'tire_limit_kpa') AS DOUBLE), 200) AS v "
        "FROM ref_settings",
    )["v"]
    return m.TireForecast(
        limit_kpa=limit,
        window_days=WINDOW_DAYS,
        min_measurements=MIN_READINGS,
        min_span_days=MIN_SPAN_DAYS,
        wheels=rows(con, FORECAST_SQL, [limit]),
    )


@app.get("/api/maintenance/oil", response_model=m.OilService)
def maintenance_oil(con: duckdb.DuckDBPyConnection = Con):
    """The car's own oil-change countdown. A state, so it ignores the period."""
    latest = one(
        con,
        "SELECT read_at, remaining_km, odometer_km, interval_started_at FROM v_oil_readings "
        "ORDER BY read_at DESC LIMIT 1",
    )
    steps = rows(
        con,
        "SELECT read_at, odometer_km, remaining_km, coalesce(remaining_km > previous_km, false) AS serviced "
        "FROM v_oil_readings WHERE previous_km IS DISTINCT FROM remaining_km ORDER BY read_at",
    )
    newest = one(con, "SELECT max(odometer_km) AS v FROM v_odometer_readings")["v"]
    at_reading = latest.get("odometer_km")
    return m.OilService(
        has_data=bool(latest),
        remaining_km=latest.get("remaining_km"),
        read_at=latest.get("read_at"),
        odometer_km=at_reading,
        km_since_reading=(
            round(max(0.0, newest - at_reading), 1)
            if newest is not None and at_reading is not None
            else None
        ),
        interval_started_at=latest.get("interval_started_at"),
        intervals=one(
            con, "SELECT count(DISTINCT interval_no) AS n FROM v_oil_readings"
        )["n"],
        steps=steps,
    )


@app.get("/api/status/car-warnings", response_model=m.CarWarnings)
def car_warnings(con: duckdb.DuckDBPyConnection = Con):
    """The car's own warning flags: latest state of each and every run in which one was on.
    A state, so it ignores the period."""
    flags = rows(
        con,
        """WITH latest AS (
               SELECT flag, label, sort_order, read_at, value, is_on,
                      row_number() OVER (PARTITION BY flag ORDER BY read_at DESC) AS rk
               FROM v_car_warning_readings),
           counts AS (SELECT flag, count(*) AS readings FROM v_car_warning_readings GROUP BY flag)
           SELECT l.flag, l.label, l.is_on, l.value, l.read_at AS last_read_at, c.readings,
                  (SELECT count(*) FROM v_car_warning_episodes e WHERE e.flag = l.flag) AS episodes,
                  (SELECT min(started_at) FROM v_car_warning_episodes e
                   WHERE e.flag = l.flag AND e.ongoing) AS since
           FROM latest l JOIN counts c USING (flag) WHERE l.rk = 1 ORDER BY l.sort_order""",
    )
    episodes = rows(
        con,
        "SELECT flag, label, started_at, last_on_at, readings, max_value, ongoing "
        "FROM v_car_warning_episodes ORDER BY started_at DESC, sort_order, flag",
    )
    return m.CarWarnings(
        has_data=bool(flags),
        all_clear=not any(f["is_on"] for f in flags),
        flags=flags,
        episodes=episodes,
    )


WARNING_FLAG_COLS = (
    "flag, area, bit, title, severity, notes, readings, readings_on, pct_on, first_on_at, last_on_at, "
    "on_now, max_value, first_on_report_day, episodes"
)


@app.get("/api/status/warning-flags", response_model=m.WarningFlags)
def warning_flags(con: duckdb.DuckDBPyConnection = Con):
    """The warning-lamp bit flags that ever change, with every run in which each was on. A state, so it
    ignores the period."""
    flags = rows(
        con,
        f"SELECT {WARNING_FLAG_COLS} FROM v_warning_flags "
        "ORDER BY CASE area WHEN 'powertrain' THEN 0 ELSE 1 END, bit, flag",
    )
    episodes = rows(
        con,
        "SELECT flag, started_at, last_on_at, readings, max_value, ongoing "
        "FROM v_warning_flag_episodes ORDER BY flag, started_at",
    )
    span = one(
        con, "SELECT min(read_at) AS a, max(read_at) AS b FROM v_warning_flag_readings"
    )
    return m.WarningFlags(
        has_data=bool(flags),
        first_read_at=span.get("a"),
        last_read_at=span.get("b"),
        flags=flags,
        episodes=episodes,
    )


# What co-occurs with a flag: for each warning code / fault, in how many readings with the flag on (and
# off) it appears within the window, ranked by how much more often it is there when the flag is on.
HINT_SQL = """WITH f AS (SELECT read_at, is_on FROM v_warning_flag_readings WHERE flag = ?),
    n AS (SELECT count(*) FILTER (WHERE is_on) AS on_n, count(*) FILTER (WHERE NOT is_on) AS off_n FROM f),
    near AS (
        SELECT DISTINCT f.read_at, f.is_on, {key_select}
        FROM f JOIN {source} s ON s.{time} BETWEEN f.read_at - to_microseconds({margin})
                                              AND f.read_at + to_microseconds({margin})),
    c AS (
        SELECT {key_cols}, count(*) FILTER (WHERE is_on) AS on_with, count(*) FILTER (WHERE NOT is_on) AS off_with
        FROM near GROUP BY {key_cols}),
    r AS (
        SELECT c.*, round(on_with * 1.0 / nullif(n.on_n, 0), 3) AS share_on,
               round(off_with * 1.0 / nullif(n.off_n, 0), 3) AS share_off
        FROM c CROSS JOIN n)
    SELECT * FROM r WHERE on_with > 0 AND coalesce(share_on, 0) - coalesce(share_off, 0) > 0
    ORDER BY coalesce(share_on, 0) - coalesce(share_off, 0) DESC, on_with DESC, {order} LIMIT 8"""


@app.get("/api/status/warning-flags/hints", response_model=m.WarningFlagHints)
def warning_flag_hints(
    flag: str,
    window_hours: float = Query(2, gt=0, le=48),
    con: duckdb.DuckDBPyConnection = Con,
):
    """Warning codes and faults that show up around the times a flag is on more than when it is off."""
    if not one(con, "SELECT flag FROM v_warning_flags WHERE flag = ?", [flag]):
        raise HTTPException(404, f"No warning flag {flag} that changes")
    margin = round(window_hours * 3_600_000_000)
    counts = one(
        con,
        "SELECT count(*) FILTER (WHERE is_on) AS on_n, count(*) FILTER (WHERE NOT is_on) AS off_n "
        "FROM v_warning_flag_readings WHERE flag = ?",
        [flag],
    )
    warnings = rows(
        con,
        HINT_SQL.format(
            source="v_warnings",
            time="triggered_at",
            margin=margin,
            key_select="s.code, s.title, s.severity, s.known",
            key_cols="code, title, severity, known",
            order="code",
        ),
        [flag],
    )
    faults = rows(
        con,
        HINT_SQL.format(
            source="v_dtc_events",
            time="event_at",
            margin=margin,
            key_select="s.ecu, s.dtc_code, s.failure_type, s.title, s.severity",
            key_cols="ecu, dtc_code, failure_type, title, severity",
            order="ecu, dtc_code",
        ),
        [flag],
    )
    return m.WarningFlagHints(
        flag=flag,
        window_hours=window_hours,
        on_readings=counts["on_n"],
        off_readings=counts["off_n"],
        warnings=warnings,
        faults=faults,
    )


# ------------------------------------------------------------ diagnostic tool


def _report_or_404(con: duckdb.DuckDBPyConnection, report_id: str) -> dict:
    info = one(
        con,
        "SELECT r.report_id, r.source_file, r.vin, r.taken_at, r.odometer_km, "
        "(SELECT count(*) FROM diag_values v WHERE v.report_id = r.report_id) AS values, "
        "(SELECT count(*) FROM diag_dtcs d WHERE d.report_id = r.report_id) AS dtcs, "
        "(SELECT count(*) FROM diag_obd_tests t WHERE t.report_id = r.report_id) AS obd_tests, r.obdlink "
        "FROM v_diag_reports r WHERE r.report_id = ?",
        [report_id],
    )
    if not info:
        raise HTTPException(404, f"No diagnostic report {report_id}")
    return info


@app.get("/api/diag/reports", response_model=list[m.DiagReportInfo])
def diag_reports(con: duckdb.DuckDBPyConnection = Con):
    return rows(
        con,
        "SELECT r.report_id, r.source_file, r.vin, r.taken_at, r.odometer_km, "
        "(SELECT count(*) FROM diag_values v WHERE v.report_id = r.report_id) AS values, "
        "(SELECT count(*) FROM diag_dtcs d WHERE d.report_id = r.report_id) AS dtcs, "
        "(SELECT count(*) FROM diag_obd_tests t WHERE t.report_id = r.report_id) AS obd_tests, r.obdlink "
        "FROM v_diag_reports r ORDER BY r.taken_at DESC, r.source_file, r.report_id",
    )


@app.get("/api/diag/history", response_model=list[m.DiagHistoryPoint])
def diag_history(con: duckdb.DuckDBPyConnection = Con):
    """Every diagnostic-tool report with its headline numbers, oldest first."""
    return rows(
        con,
        "SELECT r.report_id, r.source_file, r.taken_at, r.odometer_km, s.lifetime_km, "
        "s.lifetime_fuel_l, s.lifetime_l_per_100km, s.engine_hours, s.ignition_cycles, "
        "(SELECT count(*) FROM v_diag_obd o WHERE o.report_id = r.report_id) AS monitors_total, "
        "(SELECT count(*) FROM v_diag_obd o WHERE o.report_id = r.report_id AND o.in_range) "
        "AS monitors_passed, "
        "(SELECT count(*) FROM diag_dtcs d WHERE d.report_id = r.report_id) AS dtcs_listed, "
        "r.obdlink, s.mil_on, s.codes_cleared_km "
        "FROM v_diag_reports r LEFT JOIN v_diag_summary s USING (report_id) "
        "ORDER BY r.taken_at, r.source_file, r.report_id",
    )


@app.get("/api/diag/reports/{report_id}", response_model=m.DiagReport)
def diag_report(report_id: str, con: duckdb.DuckDBPyConnection = Con):
    info = _report_or_404(con, report_id)
    summary = one(
        con,
        "SELECT lifetime_km, lifetime_fuel_l, lifetime_l_per_100km, recent_km, recent_fuel_l, "
        "recent_l_per_100km, engine_hours, ignition_cycles, mil_on, confirmed_codes, codes_cleared_km, warmups, "
        "mil_km, module_voltage FROM v_diag_summary WHERE report_id = ?",
        [report_id],
    )
    sections: dict[tuple, list[dict]] = {}
    for r in rows(
        con,
        "SELECT ecu, section, seq, key, value, value_num, unit FROM diag_values "
        "WHERE report_id = ? AND section IS DISTINCT FROM 'AES ID and Status' ORDER BY rowid",
        [report_id],
    ):
        label = r["key"] if r["seq"] == 1 else f"{r['key']} #{r['seq']}"
        sections.setdefault((r["ecu"], r["section"] or "General"), []).append(
            {
                "key": label,
                "value": r["value"],
                "value_num": r["value_num"],
                "unit": r["unit"],
            }
        )
    groups: dict[tuple, list[dict]] = {}
    for r in rows(
        con,
        "SELECT d.list_name, d.ecu, d.dtc_code, d.failure_type, d.status_byte, c.title "
        "FROM diag_dtcs d LEFT JOIN ref_dtc_codes c ON c.dtc_code = d.dtc_code "
        "WHERE d.report_id = ? ORDER BY d.rowid",
        [report_id],
    ):
        groups.setdefault((r["list_name"], r["ecu"]), []).append(
            {k: r[k] for k in ("dtc_code", "failure_type", "status_byte", "title")}
        )
    return m.DiagReport(
        info=info,
        summary=m.DiagSummary(**summary),
        sections=[
            m.DiagSection(ecu=ecu, name=name, items=items)
            for (ecu, name), items in sections.items()
        ],
        dtc_lists=[
            m.DiagDtcGroup(list_name=lst, ecu=ecu, dtcs=dtcs)
            for (lst, ecu), dtcs in groups.items()
        ],
        obd_tests=rows(
            con,
            "SELECT ecu, obdmid, test, min_value, max_value, value, unit, in_range, position "
            "FROM v_diag_obd WHERE report_id = ? ORDER BY ecu, obdmid, test, value, min_value, max_value, unit",
            [report_id],
        ),
        aes=rows(
            con,
            "SELECT aes_id, state FROM v_diag_aes WHERE report_id = ? ORDER BY seq",
            [report_id],
        ),
    )


@app.get("/api/diag/reports/{report_id}/frames", response_model=list[m.DiagFrame])
def diag_report_frames(report_id: str, con: duckdb.DuckDBPyConnection = Con):
    _report_or_404(con, report_id)
    frames: dict[tuple, dict] = {}
    for r in rows(
        con,
        "SELECT ecu, dtc_code, failure_type, status_byte, record_number, signal, value, value_num, unit "
        "FROM diag_snapshots WHERE report_id = ? ORDER BY rowid",
        [report_id],
    ):
        key = (r["ecu"], r["dtc_code"], r["failure_type"], r["record_number"])
        frame = frames.setdefault(
            key,
            {
                "ecu": r["ecu"],
                "dtc_code": r["dtc_code"],
                "failure_type": r["failure_type"],
                "status_byte": r["status_byte"],
                "record_number": r["record_number"],
                "signals": [],
            },
        )
        frame["signals"].append(
            {
                "key": r["signal"],
                "value": r["value"],
                "value_num": r["value_num"],
                "unit": r["unit"],
            }
        )
    return list(frames.values())


@app.get("/api/diag/compare", response_model=list[m.DiagDelta])
def diag_compare(a: str, b: str, con: duckdb.DuckDBPyConnection = Con):
    """Numeric values present in both reports, with the change from ``a`` to ``b``."""
    _report_or_404(con, a)
    _report_or_404(con, b)
    return rows(
        con,
        "SELECT x.ecu, x.section, CASE WHEN x.seq = 1 THEN x.key ELSE x.key || ' #' || x.seq END AS key, "
        "coalesce(y.unit, x.unit) AS unit, x.value_num AS a, y.value_num AS b, "
        "y.value_num - x.value_num AS delta "
        "FROM diag_values x JOIN diag_values y ON x.ecu IS NOT DISTINCT FROM y.ecu "
        "AND x.section IS NOT DISTINCT FROM y.section AND x.key = y.key AND x.seq = y.seq "
        "WHERE x.report_id = ? AND y.report_id = ? "
        "AND x.value_num IS NOT NULL AND y.value_num IS NOT NULL ORDER BY x.rowid",
        [a, b],
    )


# --------------------------------------------------------------- freeze frames


# What the fault summary compares across freeze frames: (signal in the car's data, label, unit).
FRAME_SUMMARY_SIGNALS = [
    ("Main_ECU_Voltage_Supply", "Battery voltage (main ECU supply)", "V"),
    ("ECU_Power_Voltage", "ECU power voltage", "V"),
    ("SOC_StateOfCharge", "Battery charge", "%"),
    ("Engine_Coolant_Temperature", "Coolant temperature", "°C"),
    ("Vehicle_Speed", "Vehicle speed", "km/h"),
]
# the baseline needs this many frames of other faults before a position is claimed
FRAME_BASELINE_MIN = 10


@app.get("/api/dtcs/frame-summary", response_model=m.FaultFrameSummary)
def frame_summary(ecu: str, dtc_code: str, con: duckdb.DuckDBPyConnection = Con):
    """How the values in one fault's freeze frames compare with the frames of all other faults.
    A hint ("tends to appear when ..."), never a cause. A state endpoint: it ignores the period."""
    names = [s[0] for s in FRAME_SUMMARY_SIGNALS]
    marks = ", ".join("?" for _ in names)
    counts = one(
        con,
        "SELECT count(*) FILTER (WHERE ecu = ? AND dtc_code = ?) AS frames, "
        "count(*) FILTER (WHERE NOT (ecu = ? AND dtc_code = ?)) AS baseline_frames "
        "FROM (SELECT DISTINCT ecu, dtc_code, record_number, snapshot_at FROM v_frame_signals)",
        [ecu, dtc_code, ecu, dtc_code],
    )
    stats = rows(
        con,
        f"""SELECT signal,
                   count(*) FILTER (WHERE mine) AS frames,
                   round(min(value_num) FILTER (WHERE mine), 2) AS min,
                   round(median(value_num) FILTER (WHERE mine), 2) AS median,
                   round(max(value_num) FILTER (WHERE mine), 2) AS max,
                   count(*) FILTER (WHERE NOT mine) AS baseline_frames,
                   round(min(value_num) FILTER (WHERE NOT mine), 2) AS baseline_min,
                   round(median(value_num) FILTER (WHERE NOT mine), 2) AS baseline_median,
                   round(max(value_num) FILTER (WHERE NOT mine), 2) AS baseline_max,
                   round(quantile_cont(value_num, 0.1) FILTER (WHERE NOT mine), 2) AS baseline_p10,
                   round(quantile_cont(value_num, 0.9) FILTER (WHERE NOT mine), 2) AS baseline_p90,
                   CASE WHEN count(*) FILTER (WHERE NOT mine) >= {FRAME_BASELINE_MIN}
                             AND quantile_cont(value_num, 0.1) FILTER (WHERE NOT mine)
                                 < quantile_cont(value_num, 0.9) FILTER (WHERE NOT mine)
                        THEN CASE
                            WHEN median(value_num) FILTER (WHERE mine)
                                 <= quantile_cont(value_num, 0.1) FILTER (WHERE NOT mine) THEN 'low'
                            WHEN median(value_num) FILTER (WHERE mine)
                                 >= quantile_cont(value_num, 0.9) FILTER (WHERE NOT mine) THEN 'high'
                        END
                   END AS position
            FROM (SELECT signal, value_num, (ecu = ? AND dtc_code = ?) AS mine
                  FROM (SELECT DISTINCT ecu, dtc_code, record_number, snapshot_at, signal, value_num
                        FROM v_frame_signals)
                  WHERE value_num IS NOT NULL AND signal IN ({marks}))
            GROUP BY signal HAVING count(*) FILTER (WHERE mine) > 0""",
        [ecu, dtc_code, *names],
    )
    by_signal = {r["signal"]: r for r in stats}
    signals = [
        m.FrameSignalSummary(**by_signal[name], label=label, unit=unit)
        for name, label, unit in FRAME_SUMMARY_SIGNALS
        if name in by_signal
    ]
    return m.FaultFrameSummary(
        ecu=ecu,
        dtc_code=dtc_code,
        frames=counts["frames"],
        baseline_frames=counts["baseline_frames"],
        signals=signals,
    )


@app.get("/api/dtcs/frames", response_model=list[m.FreezeFrame])
def freeze_frames(ecu: str, dtc_code: str, con: duckdb.DuckDBPyConnection = Con):
    """Distinct freeze frames of a DTC, newest first, each with its signals."""
    frames = rows(
        con,
        "SELECT ecu, dtc_code, record_number, snapshot_at, first_reported_at, last_reported_at, "
        "times_reported, odometer_km FROM v_freeze_frames WHERE ecu = ? AND dtc_code = ? "
        "ORDER BY snapshot_at DESC NULLS LAST, record_number",
        [ecu, dtc_code],
    )
    signals: dict[tuple, dict[str, dict]] = {}
    for r in rows(
        con,
        "SELECT record_number, snapshot_at, signal, value, value_num FROM v_dtc_snapshot_signals "
        "WHERE ecu = ? AND dtc_code = ? ORDER BY signal, transaction_id",
        [ecu, dtc_code],
    ):
        # the same frame repeats across read-outs with identical values; keep one copy
        signals.setdefault((r["record_number"], r["snapshot_at"]), {}).setdefault(
            r["signal"],
            {"signal": r["signal"], "value": r["value"], "value_num": r["value_num"]},
        )
    return [
        m.FreezeFrame(
            frame_id=f"{f['record_number']}@{f['snapshot_at']:%Y%m%dT%H%M%S}"
            if f["snapshot_at"]
            else f"{f['record_number']}@unknown",
            record_number=f["record_number"],
            snapshot_at=f["snapshot_at"],
            first_reported_at=f["first_reported_at"],
            last_reported_at=f["last_reported_at"],
            times_reported=f["times_reported"],
            odometer_km=f["odometer_km"],
            signals=list(
                signals.get((f["record_number"], f["snapshot_at"]), {}).values()
            ),
        )
        for f in frames
    ]


@app.get("/api/dtcs/context", response_model=m.FaultContext)
def fault_context(
    transaction_id: str,
    window_hours: float = Query(2, gt=0, le=48),
    con: duckdb.DuckDBPyConnection = Con,
):
    """What else was going on around a fault read-out: nearby warnings, the other faults in
    the same read-out and the closest vehicle-status snapshot."""
    head = one(
        con,
        "SELECT coalesce(triggered_at, copied_at) AS event_at, odometer_km FROM v_dtc_headers "
        "WHERE transaction_id = ?",
        [transaction_id],
    )
    if not head:
        raise HTTPException(404, f"No read-out {transaction_id}")
    at = head["event_at"].replace(tzinfo=None)
    margin = timedelta(hours=window_hours)
    warnings = rows(
        con,
        "SELECT triggered_at, code, title, severity FROM v_warnings "
        "WHERE triggered_at BETWEEN ? AND ? ORDER BY triggered_at, code",
        [at - margin, at + margin],
    )
    others = rows(
        con,
        "SELECT ecu, dtc_code, failure_type, title FROM v_dtc_events WHERE transaction_id = ? "
        "ORDER BY ecu, dtc_code, failure_type",
        [transaction_id],
    )
    status = one(
        con,
        "SELECT created_at, odometer_km, fuel_level_pct, range_km, trip_km, engine_state, tire_fl_kpa, "
        "tire_fr_kpa, tire_rl_kpa, tire_rr_kpa, "
        "abs(date_diff('second', created_at, ?)) / 60.0 AS offset_minutes FROM v_vehicle_status "
        "WHERE abs(date_diff('second', created_at, ?)) <= 3 * 3600 "
        "ORDER BY abs(date_diff('second', created_at, ?)), created_at LIMIT 1",
        [at, at, at],
    )
    offset = status.pop("offset_minutes", None)
    return m.FaultContext(
        event_at=head["event_at"],
        odometer_km=head["odometer_km"],
        window_hours=window_hours,
        warnings=warnings,
        other_faults=others,
        status=m.StatusPoint(**status) if status else None,
        status_offset_minutes=offset,
    )
