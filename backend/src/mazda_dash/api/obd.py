"""Trip logs of an OBD adapter (PLAN.md M74): the drives, and one drive's readings for the charts.

Both are states, not period endpoints: ``GET /api/obd/trips`` lists every logged drive, because a log is often
newer than Mazda's latest export and the periods are counted from that export (``/api/span``), so a period would
hide it; ``GET /api/obd/trip?trip_id=`` is one drive. Both read ``v_obd_trip_summary`` and
``v_obd_trip_stretch``; Mazda's figures for the enclosing stretch are its own estimate and are never added to
the log's. The same SQL runs in the phone app (``mobile/src/engine/obd.ts``): keep the two identical."""

import duckdb
from fastapi import HTTPException

from . import models as m
from .dates import DateRange
from .db import rows

# the PIDs drawn as charts, in this order (a log without one simply has no chart for it)
CHART_PIDS = ("01.0D", "01.0C", "01.05", "01.5E", "01.42", "adapter_voltage", "01.5B")

TRIP = (
    "SELECT s.*, strftime(t.started_local, '%Y-%m-%d %H:%M') AS local, "
    "strftime(t.ended_local, '%Y-%m-%d %H:%M') AS local_until, "
    "x.stretch_start, x.stretch_end, x.stretch_km, x.stretch_l_per_100km, x.stretch_fuel_l, x.stretch_trips "
    "FROM v_obd_trip_summary s JOIN v_obd_trips t ON t.trip_id = s.trip_id "
    "LEFT JOIN v_obd_trip_stretch x ON x.trip_id = s.trip_id "
)


def obd_trips(con: duckdb.DuckDBPyConnection) -> m.ObdTrips:
    return m.ObdTrips(trips=rows(con, TRIP + "ORDER BY s.start_utc DESC, s.trip_id"))


def obd_trip(con: duckdb.DuckDBPyConnection, trip_id: str) -> m.ObdTripDetail:
    found = rows(con, TRIP + "WHERE s.trip_id = ?", [trip_id])
    if not found:
        raise HTTPException(404, f"No trip {trip_id}")
    marks = ", ".join("?" for _ in CHART_PIDS)
    points = rows(
        con,
        "SELECT r.pid, p.name, p.unit, r.t_s, r.value FROM obd_readings r "
        "LEFT JOIN obd_pids p ON p.pid = r.pid "
        f"WHERE r.trip_id = ? AND r.pid IN ({marks}) ORDER BY r.pid, r.t_s, r.frame",
        [trip_id, *CHART_PIDS],
    )
    series: dict[str, dict] = {}
    for p in points:
        entry = series.setdefault(
            p["pid"],
            {"pid": p["pid"], "name": p["name"], "unit": p["unit"], "points": []},
        )
        entry["points"].append({"t_s": p["t_s"], "value": p["value"]})
    gears = rows(
        con,
        "SELECT CAST(gear AS INTEGER) AS gear, round(sum(dt)) AS seconds FROM v_obd_frames "
        "WHERE trip_id = ? AND speed_kmh > 0 AND gear > 0 AND dt IS NOT NULL "
        "GROUP BY 1 ORDER BY 1",
        [trip_id],
    )
    pids = rows(
        con,
        "SELECT r.pid, any_value(p.name) AS name, any_value(p.unit) AS unit, count(*) AS readings, "
        "round(min(r.value), 3) AS min, round(median(r.value), 3) AS median, round(max(r.value), 3) AS max "
        "FROM obd_readings r LEFT JOIN obd_pids p ON p.pid = r.pid WHERE r.trip_id = ? "
        "GROUP BY r.pid ORDER BY r.pid",
        [trip_id],
    )
    return m.ObdTripDetail(
        trip=found[0],
        series=[series[pid] for pid in CHART_PIDS if pid in series],
        gears=gears,
        pids=pids,
    )


def obd_pids(con: duckdb.DuckDBPyConnection, rng: DateRange) -> list[dict]:
    """The PIDs the period's trip logs carry (Data health)."""
    where, params = rng.clause("t.start_utc", "AND")
    return rows(
        con,
        "SELECT r.pid, any_value(p.name) AS name, any_value(p.unit) AS unit, "
        "count(DISTINCT r.trip_id) AS trips, count(*) AS readings "
        "FROM obd_readings r JOIN v_obd_trips t ON t.trip_id = r.trip_id "
        f"LEFT JOIN obd_pids p ON p.pid = r.pid WHERE true {where} GROUP BY r.pid ORDER BY r.pid",
        params,
    )
