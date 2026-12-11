"""Trip logs of an OBD adapter (PLAN.md M74): the ``.dlg`` files the OBDLink app exports, one per drive.

A ``.dlg`` is a SQLite database: ``PidMetadataEntry`` (one row per signal: kind, id, name, unit),
``PidDataEntry`` (one row per reading: kind, id, pass over the signals = ``Frame``, ``Time``, ``Value``),
``StringEntry`` (``Vin``) and ``EventEntry`` (logging started = 0, stopped = 1). ``Time`` is .NET ticks (100 ns
since the year 1) of the phone's wall clock, so the car's LOCAL time; the views turn it into UTC with
``car_timezone``. The file is opened read-only and never written.

What is kept: the car's own standard PIDs (kind 1, named ``01.<pid>`` such as ``01.0C`` for engine speed or
``01.6D.2`` for a part of PID 6D) and the adapter's voltage (kind 2, ``adapter_voltage``). Of the app's own
estimates (kinds 3, 11, 13) only the final trip figures are kept on the trip, to compare. **Never loaded: the
phone's GPS (kind 10) and accelerometer (kind 12).** Bit masks saying which PIDs a car supports are not stored
at all; every other reading is kept, a constant one too (a figure such as the litres needs each reading's time)."""

import csv
import hashlib
import math
import sqlite3
import tempfile
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

import duckdb

TICKS_PER_SECOND = 10_000_000
EPOCH_TICKS = 621_355_968_000_000_000  # .NET ticks of 1970-01-01 00:00
CAR_PID = 1  # standard OBD-II Mode 01 PIDs read from the car
ADAPTER = 2  # the adapter's own voltage
APP_TRIP = 13  # the app's running trip figures
NOT_LOADED = (10, 12)  # the phone's GPS and accelerometer: never read into the database
# the app's trip figures kept on the trip (their last value), by the app's English name
APP_FIGURES = {
    "Trip Distance": "app_km",
    "Trip Fuel": "app_fuel_l",
    "Seconds Idling": "app_idle_s",
}
# PIDs that only describe the car's OBD support, not the car
NOT_SIGNALS = ("OxygenSensorsPresent", "OBDStandard", "FuelType")


class DlgError(ValueError):
    """The file is not a trip log this dashboard can read."""


@dataclass
class DlgTrip:
    trip_id: str
    vin: str | None
    source_file: str
    started_local: datetime
    ended_local: datetime
    app_km: float | None = None
    app_fuel_l: float | None = None
    app_idle_s: float | None = None
    signals: dict[str, tuple[str, str | None]] = field(
        default_factory=dict
    )  # signal -> (name, unit)
    readings: list[tuple[str, int, float, float]] = field(
        default_factory=list
    )  # (signal, frame, seconds from the start, value)
    rows_read: int = 0


def _local(ticks: int) -> datetime:
    """Whole seconds: nothing on the pages needs less, and both apps then print the times alike."""
    return datetime(1970, 1, 1) + timedelta(
        seconds=(ticks - EPOCH_TICKS) // TICKS_PER_SECOND
    )


def trip_key(vin: str | None, start_ticks: int) -> str:
    """One drive: the car and the moment logging started. The same drive exported twice has the same key."""
    return hashlib.sha256(f"{vin or ''}:{start_ticks}".encode()).hexdigest()[:16]


def signal_name(kind: int, uid: str) -> str | None:
    if kind == CAR_PID:
        return f"01.{uid.strip().upper()}"
    if kind == ADAPTER:
        return "adapter_voltage"
    return None


def _open(path: Path) -> sqlite3.Connection:
    con = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    try:
        con.execute("SELECT 1 FROM PidDataEntry LIMIT 1")
        con.execute("SELECT 1 FROM PidMetadataEntry LIMIT 1")
    except sqlite3.DatabaseError as e:
        con.close()
        raise DlgError(f"{path.name} is not an OBDLink trip log") from e
    return con


def dlg_vin(path: Path) -> str | None:
    """The VIN a trip log says it is about (None when it has none)."""
    con = _open(path)
    try:
        return _vin(con)
    finally:
        con.close()


def _vin(con: sqlite3.Connection) -> str | None:
    try:
        found = con.execute(
            "SELECT Value FROM StringEntry WHERE Key = 'Vin' AND Value <> '' LIMIT 1"
        ).fetchone()
    except sqlite3.DatabaseError:
        return None
    return found[0].strip() if found else None


def read_dlg(path: Path) -> DlgTrip:
    con = _open(path)
    try:
        vin = _vin(con)
        span = con.execute("SELECT min(Time), max(Time) FROM PidDataEntry").fetchone()
        try:
            events = dict(
                con.execute(
                    "SELECT EventType, CASE WHEN EventType = 0 THEN min(Time) ELSE max(Time) END "
                    "FROM EventEntry GROUP BY EventType"
                ).fetchall()
            )
        except sqlite3.DatabaseError:
            events = {}
        start = events.get(0, span[0])
        end = events.get(1, span[1])
        if start is None or end is None:
            raise DlgError(f"{path.name} holds no readings")
        meta = {
            (kind, uid): (name, unit)
            for kind, uid, name, unit in con.execute(
                "SELECT PidType, UniqueId, PidName, MetricUnitName FROM PidMetadataEntry"
            )
        }
        trip = DlgTrip(
            trip_id=trip_key(vin, start),
            vin=vin,
            source_file=path.name,
            started_local=_local(start),
            ended_local=_local(max(end, start)),
        )
        trip.rows_read = con.execute("SELECT count(*) FROM PidDataEntry").fetchone()[0]
        kinds = ", ".join(str(k) for k in NOT_LOADED)
        series: dict[str, list[tuple[int, float, float]]] = {}
        for kind, uid, frame, ticks, value in con.execute(
            "SELECT PidType, UniqueId, Frame, Time, Value FROM PidDataEntry "
            f"WHERE PidType NOT IN ({kinds}) ORDER BY Time, PidType, UniqueId"
        ):
            if value is None or not math.isfinite(value):
                continue
            name, unit = meta.get((kind, uid), (None, None))
            if kind == APP_TRIP:
                if name in APP_FIGURES:
                    setattr(trip, APP_FIGURES[name], round(value, 4))
                continue
            signal = signal_name(kind, uid)
            if signal is None or (
                name and (name.endswith("Supported") or name in NOT_SIGNALS)
            ):
                continue
            trip.signals.setdefault(signal, (name or signal, unit or None))
            series.setdefault(signal, []).append(
                (frame or 0, round((ticks - start) / TICKS_PER_SECOND, 3), value)
            )
        for signal in sorted(series):
            trip.readings += [(signal, f, t, v) for f, t, v in series[signal]]
        return trip
    finally:
        con.close()


def load_obd(con: duckdb.DuckDBPyConnection, path: Path) -> tuple[int, int]:
    """Load one trip log; a drive already loaded (same car, same start) is skipped. Returns (read, new).
    The same drive loaded earlier from the app's CSV log (M82, starting within a minute) is replaced: the .dlg wins."""
    trip = read_dlg(path)
    if con.execute(
        "SELECT 1 FROM obd_trips WHERE trip_id = ?", [trip.trip_id]
    ).fetchone():
        return trip.rows_read, 0
    for (old,) in con.execute(
        "SELECT trip_id FROM obd_trips WHERE lower(source_file) LIKE '%.csv' "
        "AND abs(epoch(started_local) - epoch(CAST(? AS TIMESTAMP))) <= 60",
        [trip.started_local],
    ).fetchall():
        con.execute("DELETE FROM obd_readings WHERE trip_id = ?", [old])
        con.execute("DELETE FROM obd_trips WHERE trip_id = ?", [old])
    insert_trip(con, trip)
    return trip.rows_read, len(trip.readings)


def insert_trip(con: duckdb.DuckDBPyConnection, trip: DlgTrip) -> None:
    """Write one drive into obd_trips, obd_pids (PIDs not seen before) and obd_readings."""
    con.execute(
        "INSERT INTO obd_trips VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            trip.trip_id,
            trip.vin,
            trip.source_file,
            trip.started_local,
            trip.ended_local,
            trip.app_km,
            trip.app_fuel_l,
            trip.app_idle_s,
            len(trip.signals),
        ],
    )
    for signal, (name, unit) in sorted(trip.signals.items()):
        if not con.execute("SELECT 1 FROM obd_pids WHERE pid = ?", [signal]).fetchone():
            con.execute("INSERT INTO obd_pids VALUES (?, ?, ?)", [signal, name, unit])
    with tempfile.TemporaryDirectory() as tmp:
        csv_path = Path(tmp) / "readings.csv"
        with csv_path.open("w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["pid", "frame", "t_s", "value"])
            w.writerows(trip.readings)
        con.execute(
            "INSERT INTO obd_readings SELECT ?, pid, frame, t_s, value FROM read_csv(?, header = true, "
            "columns = {'pid': 'VARCHAR', 'frame': 'INTEGER', 't_s': 'DOUBLE', 'value': 'DOUBLE'})",
            [trip.trip_id, str(csv_path)],
        )
