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

# the series drawn as charts, in this order (M78: grouped on the page): PIDs as read, and four worked out in
# v_obd_frame_values (fuel_lh only for a drive without a fuel rate). A log without one, or whose values never change
# during the drive (a fixed adapter voltage), simply has no chart for it.
CHART_PIDS = (
    "01.0D", "01.0C", "01.49",
    "01.05", "01.5C", "01.04", "power_kw", "boost_asked_kpa", "boost_kpa", "01.46", "01.0F", "01.77.1", "01.0E",
    "01.5E", "fuel_lh", "01.06", "01.07",
    "01.5B", "01.9A.4", "01.42", "adapter_voltage",
    "01.3C", "01.78.1", "01.78.2", "01.78.3", "01.78.4", "01.83.1", "01.83.2",
    "01.8B.6", "01.7A.1", "01.69.1", "01.69.2",
)  # fmt: skip

# the PIDs read as they are (the worked-out series come from v_obd_frame_values)
DERIVED = ("power_kw", "boost_asked_kpa", "boost_kpa", "fuel_lh")
READ_PIDS = ", ".join(f"'{p}'" for p in CHART_PIDS if p not in DERIVED)

# every point of one drive's charts, the trip id bound five times; the phone's engine/obd.ts builds the same text.
# A NOx sensor reads 0 until it is ready and its first value after that is a spike (the top of its scale on some
# drives): those zeros and that one value are left out (M84); a later zero or peak stays.
SERIES_SQL = f"""
WITH raw AS (
    SELECT r.pid, r.t_s, r.frame, r.value FROM obd_readings r WHERE r.trip_id = ? AND r.pid IN ({READ_PIDS})
    UNION ALL
    SELECT 'power_kw', t_s, frame, round(power_kw, 2) FROM v_obd_frame_values WHERE trip_id = ? AND power_kw IS NOT NULL
    UNION ALL
    SELECT 'boost_kpa', t_s, frame, round(boost_kpa, 1) FROM v_obd_frame_values WHERE trip_id = ? AND boost_kpa IS NOT NULL
    UNION ALL
    SELECT 'boost_asked_kpa', t_s, frame, round(boost_asked_kpa, 1) FROM v_obd_frame_values
    WHERE trip_id = ? AND boost_asked_kpa IS NOT NULL
    UNION ALL
    SELECT 'fuel_lh', t_s, frame, round(fuel_lh, 3) FROM v_obd_frame_values
    WHERE trip_id = ? AND fuel_lh IS NOT NULL AND NOT has_rate
), pts AS (
    SELECT pid, t_s, frame, value FROM (
        SELECT *, min(t_s) FILTER (WHERE value > 0) OVER (PARTITION BY pid) AS woke,
               min(t_s) OVER (PARTITION BY pid) AS began FROM raw)
    WHERE pid NOT IN ('01.83.1', '01.83.2') OR t_s > woke OR woke = began
), moving AS (
    SELECT pid FROM pts GROUP BY pid HAVING min(value) < max(value) AND (pid NOT IN ('boost_kpa', 'boost_asked_kpa') OR max(value) > 5)
)
SELECT pts.pid, p.name, p.unit, pts.t_s, pts.value FROM pts LEFT JOIN obd_pids p ON p.pid = pts.pid
WHERE pts.pid IN (SELECT pid FROM moving) ORDER BY pts.pid, pts.t_s, pts.frame
"""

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
    points = rows(con, SERIES_SQL, [trip_id] * 5)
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
    one = "WHERE trip_id = ? "
    return m.ObdTripDetail(
        trip=found[0],
        series=[series[pid] for pid in CHART_PIDS if pid in series],
        gears=gears,
        pids=pids,
        more=rows(
            con, "SELECT * EXCLUDE (trip_id) FROM v_obd_trip_more " + one, [trip_id]
        )[0],
        bands=rows(
            con,
            "SELECT band, seconds, km, litres, has_fuel FROM v_obd_speed_bands "
            + one
            + "ORDER BY band",
            [trip_id],
        ),
        engine_map=rows(
            con,
            "SELECT rpm_from, load_from, seconds FROM v_obd_engine_map "
            + one
            + "ORDER BY rpm_from, load_from",
            [trip_id],
        ),
        pedal=rows(
            con,
            "SELECT pedal_from, seconds FROM v_obd_pedal "
            + one
            + "ORDER BY pedal_from",
            [trip_id],
        ),
        gear_estimate=rows(
            con,
            "SELECT k, kmh_per_1000rpm, seconds, clear FROM v_obd_gear_estimate "
            + one
            + "ORDER BY k",
            [trip_id],
        ),
    )


def obd_unlogged(con: duckdb.DuckDBPyConnection, rng: DateRange) -> float | None:
    """M80: the km driven between the period's logged drives that no log saw (Data health); None without PID 01.31."""
    where, params = rng.clause("start_utc", "AND")
    found = con.execute(
        f"SELECT round(sum(unlogged_km), 1) FROM v_obd_gaps WHERE true {where}", params
    ).fetchone()
    return found[0] if found else None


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
