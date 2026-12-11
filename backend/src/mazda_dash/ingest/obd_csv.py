"""A trip log in the OBDLink app's CSV format (``CSVLog_<yyyymmdd>_<hhmmss>.csv``, M82).

The app writes one when its ``.dlg`` export fails. First line ``# StartTime = 12/11/2026 06:54:50.7413 AM`` (the
month first, unlike its diagnostic reports: the date in the file name settles the order), then a header and one row
per pass, ``Time (sec)`` from the start. It is loaded into the same tables as a ``.dlg`` (``obd_trips``,
``obd_readings``, ``obd_pids``), so every trip-log page and view treats it alike.

Things to know (seen on the owner's MX-5, 11 Dec 2026):
- the CSV lists **every PID the app knows, with 0 for those the car does not answer**, so a column is kept only when
  its PID is one this car has carried in a ``.dlg`` or answered in a diagnostic report (``obd_pids`` and the reports'
  Mode 01 keys, both loaded earlier in the same ingest);
- the columns are named by the app's description and unit (``Engine RPM (RPM)``), matched to PID ids by
  ``DESCRIPTIONS`` (the descriptions the ``.dlg`` files give each PID);
- there is no VIN: the drive is the model's car (the VIN already in its database);
- **the last columns are the phone's GPS (and the app's own estimates): the GPS is never read** (``NEVER_READ``);
  the drive map reads it from the file when asked, as for a ``.dlg`` (``route.py``, M79);
- a drive also exported as ``.dlg`` (starting within a minute) is kept once: the ``.dlg`` wins.
"""

import csv
import math
import re
from datetime import datetime, timedelta
from pathlib import Path

import duckdb

from .obd_loader import (
    EPOCH_TICKS,
    TICKS_PER_SECOND,
    DlgError,
    DlgTrip,
    insert_trip,
    trip_key,
)
from .obdlink_report import ReportError, name_date, phone_datetime

CSV_NAME = re.compile(r"^csvlog_.*\.csv$", re.IGNORECASE)
START_RE = re.compile(r"StartTime\s*=\s*(.+)$")
SAME_DRIVE_S = 60
# The phone's position and motion: never read into the database (M74, M79).
NEVER_READ = (
    "Latitude",
    "Longitude",
    "Altitude",
    "Bearing",
    "GPS Speed",
    "Horz Accuracy",
    "Vert Accuracy",
    "Accel",
)
# The app's own trip figures kept on the trip, as for a .dlg (their last value)
APP_FIGURES = {
    "Trip Distance": "app_km",
    "Trip Fuel": "app_fuel_l",
    "Seconds Idling": "app_idle_s",
}
# The description each PID has in the OBDLink app (its .dlg files' PidDescription), so the CSV's columns can be
# named as the .dlg's are. Collected from the owner's logs of the three cars.
DESCRIPTIONS = {
    "Fuel system 1 status": "01.03",
    "Fuel system 2 status": "01.03.1",
    "Calculated load value": "01.04",
    "Engine coolant temperature": "01.05",
    "Short term fuel % trim - Bank 1": "01.06",
    "Long term fuel % trim - Bank 1": "01.07",
    "Fuel rail pressure (gauge)": "01.0A",
    "Intake manifold absolute pressure": "01.0B",
    "Engine RPM": "01.0C",
    "Vehicle speed": "01.0D",
    "Ignition timing advance for #1 cylinder": "01.0E",
    "Intake air temperature": "01.0F",
    "Mass air flow rate": "01.10",
    "Absolute throttle position": "01.11",
    "O2 voltage (Bank 1, Sensor 1)": "01.14",
    "Short term fuel trim (Bank 1, Sensor 1)": "01.14.1",
    "O2 voltage (Bank 1, Sensor 2)": "01.15",
    "Short term fuel trim (Bank 1, Sensor 2)": "01.15.1",
    "Time since engine start": "01.1F",
    "Distance traveled while MIL is activated": "01.21",
    "Fuel rail pressure": "01.23",
    "Commanded EGR": "01.2C",
    "EGR error": "01.2D",
    "Commanded evaporative purge": "01.2E",
    "Fuel level input": "01.2F",
    "Number of warm-ups since DTCs cleared": "01.30",
    "Distance traveled since DTCs cleared": "01.31",
    "Barometric pressure": "01.33",
    "O2 sensor lambda wide range (current probe)  (Bank 1, Sensor 1)": "01.34",
    "O2 sensor current wide range (Bank 1, Sensor 1)": "01.34.1",
    "Catalyst temperature (Bank 1 Sensor 1)": "01.3C",
    "Control module voltage": "01.42",
    "Absolute load value": "01.43",
    "Fuel/Air commanded equivalence ratio": "01.44",
    "Relative throttle position": "01.45",
    "Absolute throttle position B": "01.47",
    "Accelerator pedal position D": "01.49",
    "Accelerator pedal position E": "01.4A",
    "Commanded throttle actuator control": "01.4C",
    "Short term secondary oxygen sensor trim bank 1": "01.55",
    "Long term secondary oxygen sensor trim bank 1": "01.56",
    "Fuel rail pressure (absolute)": "01.59",
    "Hybrid battery pack remaining charge": "01.5B",
    "Engine fuel rate": "01.5E",
    "Actual engine - percent torque": "01.62",
    "Engine reference torque": "01.63",
    "Glow Plug Lamp Output Status": "01.65.4",
    "Recommended transmission gear for current vehicle conditions": "01.65.5",
    "Mass air flow sensor A": "01.66.1",
    "Engine coolant temperature 1": "01.67.1",
    "Engine coolant temperature 2": "01.67.2",
    "Intake air temperature bank 1, sensor 1": "01.68.1",
    "Intake air temperature bank 1, sensor 2": "01.68.2",
    "Intake air temperature bank 1, sensor 3": "01.68.3",
    "Commanded EGR A duty cycle/position": "01.69.1",
    "Actual EGR A duty cycle/position": "01.69.2",
    "EGR A error": "01.69.3",
    "Commanded EGR B duty cycle/position": "01.69.4",
    "Actual EGR B duty cycle/position": "01.69.5",
    "EGR B error": "01.69.6",
    "Commanded throttle actuator A control": "01.6C.1",
    "Relative throttle A position": "01.6C.2",
    "Commanded fuel rail pressure A": "01.6D.1",
    "Fuel rail pressure A": "01.6D.2",
    "Fuel rail temperature A": "01.6D.3",
    "DPF bank 1 delta pressure": "01.7A.1",
    "Intake manifold absolute pressure A": "01.87.1",
    "Diesel aftertreatment status": "01.8B.1",
    "DPF regen status": "01.8B.2",
    "DPF regen type": "01.8B.3",
    "Normalized trigger for DPF regen": "01.8B.6",
    "Average time between DPF regens": "01.8B.7",
    "Engine friction - percent torque": "01.8E",
    "Hybrid/EV Charging State": "01.9A.1",
    "Enhanced Hybrid/EV Charging State": "01.9A.2",
    "Hybrid/EV Battery System Voltage": "01.9A.3",
    "Hybrid/EV Battery System Current": "01.9A.4",
    "Engine Fuel Rate": "01.9D",
    "Vehicle Fuel Rate": "01.9D.1",
    "Engine Exhaust Flow Rate": "01.9E",
    "Transmission Actual Gear Status": "01.A4.1",
    "Transmission Actual Gear Ratio": "01.A4.2",
    "Vehicle Odometer Reading": "01.A6",
    "Fuel Pressure A": "01.C5.1",
    "Adapter voltage": "adapter_voltage",
}
# Mode 01 entries that describe the car's OBD support: skipped as the .dlg loader skips them (NOT_SIGNALS)
SUPPORT_ONLY = {"01.13", "01.1C", "01.51"}


def is_csv_log(name: str) -> bool:
    return bool(CSV_NAME.match(name))


def _norm(text: str) -> str:
    """Letters and digits only, case kept ("Engine fuel rate" 01.5E and "Engine Fuel Rate" 01.9D differ only by case)."""
    return re.sub(r"[^A-Za-z0-9#%/]", "", text)


_BY_NAME = {_norm(d): pid for d, pid in DESCRIPTIONS.items()}
_UNIT = re.compile(r"^(.*?)\s*\(([^()]*)\)\s*$")


def column_pid(column: str) -> tuple[str | None, str | None]:
    """(PID id, unit) of a CSV column, or (None, None) when it is not a reading of the car or adapter."""
    col = column.strip()
    if any(col.startswith(word) for word in NEVER_READ):
        return None, None
    pid = _BY_NAME.get(_norm(col))
    if pid:
        return pid, None
    m = _UNIT.match(col)
    if m and (pid := _BY_NAME.get(_norm(m[1]))):
        return pid, m[2] or None
    return None, None


def _app_figure(column: str) -> str | None:
    m = _UNIT.match(column.strip())
    name = m[1] if m else column.strip()
    return APP_FIGURES.get(name)


def _ticks(local: datetime) -> int:
    delta = local - datetime(1970, 1, 1)
    return EPOCH_TICKS + (delta // timedelta(microseconds=1)) * 10


def _supported(con: duckdb.DuckDBPyConnection) -> set[str]:
    """The PIDs this car is known to answer: carried by its .dlg logs, or listed in its diagnostic reports (a
    report names a PID by its number and description: ``01.68 Intake air temperature bank 1, sensor 2``)."""
    known = {r[0] for r in con.execute("SELECT pid FROM obd_pids").fetchall()}
    for (key,) in con.execute(
        "SELECT DISTINCT key FROM diag_values WHERE section = 'Mode 01'"
    ).fetchall():
        base, _, desc = key.partition(" ")
        known.add(_BY_NAME.get(_norm(desc)) or base)
    return known


def _car_vin(con: duckdb.DuckDBPyConnection) -> str | None:
    found = con.execute(
        "SELECT vin FROM (SELECT vin FROM obd_trips UNION ALL SELECT vin FROM diag_reports) "
        "WHERE vin IS NOT NULL AND vin <> '' GROUP BY vin ORDER BY count(*) DESC, vin LIMIT 1"
    ).fetchone()
    return found[0] if found else None


def csv_start(path: Path, first_line: str | None = None) -> tuple[datetime, int]:
    """When logging started: the local time in whole seconds (as a .dlg's ``started_local``) and in .NET ticks with
    its fraction (for the trip id, as the loader takes it)."""
    if first_line is None:
        with path.open(encoding="utf-8-sig", newline="") as f:
            first_line = f.readline()
    m = START_RE.search(first_line)
    if not m:
        raise DlgError(
            f"{path.name} is not an OBDLink CSV trip log (no StartTime line)"
        )
    try:
        start = phone_datetime(m[1], name_date(path.name), month_first=True)
    except ReportError as e:
        raise DlgError(f"{path.name}: {e}") from e
    frac = re.search(r":\d{2}(\.\d+)", m[1])
    return start, _ticks(start) + (
        round(float(frac[1]) * TICKS_PER_SECOND) if frac else 0
    )


def csv_trip_id(path: Path, vin: str | None) -> str | None:
    """The trip id the loader gives this log (the car's VIN, which the CSV lacks, comes from the database)."""
    try:
        return trip_key(vin, csv_start(path)[1])
    except (DlgError, OSError, UnicodeDecodeError):
        return None


def read_csv_log(path: Path, supported: set[str], vin: str | None) -> DlgTrip:
    with path.open(encoding="utf-8-sig", newline="") as f:
        start, start_ticks = csv_start(path, f.readline())
        rows = csv.reader(f)
        header = [h.strip() for h in next(rows, [])]
        if not header or header[0] != "Time (sec)":
            raise DlgError(
                f"{path.name} is not an OBDLink CSV trip log (no Time column)"
            )
        cols: list[tuple[int, str, str | None, str]] = []
        figures: dict[int, str] = {}
        for i, name in enumerate(header[1:], start=1):
            pid, unit = column_pid(name)
            if pid and pid not in SUPPORT_ONLY and pid in supported:
                cols.append((i, pid, unit, name))
            elif (fig := _app_figure(name)) is not None:
                figures[i] = fig
        trip = DlgTrip(
            trip_id=trip_key(vin, start_ticks),
            vin=vin,
            source_file=path.name,
            started_local=start,
            ended_local=start,
        )
        series: dict[str, list[tuple[int, float, float]]] = {}
        last_t = 0.0
        for frame, row in enumerate(rows):
            if not row or not row[0].strip():
                continue
            try:
                t = float(row[0])
            except ValueError:
                continue
            trip.rows_read += 1
            last_t = max(last_t, t)
            for i, pid, unit, name in cols:
                if i >= len(row):
                    continue
                try:
                    v = float(row[i])
                except ValueError:
                    continue
                if not math.isfinite(v):
                    continue
                trip.signals.setdefault(pid, (name, unit))
                series.setdefault(pid, []).append((frame, round(t, 3), v))
            for i, attr in figures.items():
                if i < len(row):
                    try:
                        setattr(trip, attr, round(float(row[i]), 4))
                    except ValueError:
                        pass
        trip.ended_local = start + timedelta(seconds=int(last_t))
        for pid in sorted(series):
            trip.readings += [(pid, fr, t, v) for fr, t, v in series[pid]]
        return trip


def load_obd_csv(con: duckdb.DuckDBPyConnection, path: Path) -> tuple[int, int]:
    """Load one CSV trip log; a drive already loaded (from a .dlg or this file) is skipped. Returns (read, new)."""
    trip = read_csv_log(path, _supported(con), _car_vin(con))
    if con.execute(
        "SELECT 1 FROM obd_trips WHERE trip_id = ? OR abs(epoch(started_local) - epoch(CAST(? AS TIMESTAMP))) <= ?",
        [trip.trip_id, trip.started_local, SAME_DRIVE_S],
    ).fetchone():
        return trip.rows_read, 0
    insert_trip(con, trip)
    return trip.rows_read, len(trip.readings)
