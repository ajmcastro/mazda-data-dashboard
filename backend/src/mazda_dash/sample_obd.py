"""Synthetic trip logs of an OBD adapter (PLAN.md M74) for the sample cars: ``.dlg`` files in the OBDLink
app's format (a SQLite database), made from drives the sample generator already simulated.

Every value comes from the drive and the clock: **no random numbers**, so the rest of the sample data does
not change. **No GPS or accelerometer row is ever written** (``make audit`` fails on a position in
``sample_data/``). The times are the car's local time, as the phone writes them.

SQLite's file bytes depend on the SQLite version, so a file is rewritten only when its CONTENT differs: the
same generator run on another machine leaves the committed files alone (``make sample-data`` in CI)."""

import math
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

EPOCH_TICKS = 621_355_968_000_000_000  # .NET ticks of 1970-01-01 00:00
FRAME_S = 4  # one pass over the PIDs every 4 s, as the real adapter with ~90 PIDs
SLOW = (
    10  # the slow PIDs (coolant, odometer, module voltage, fuel level) every 10th pass
)

SCHEMA = (
    'CREATE TABLE "IntEntry" ("Id" integer primary key autoincrement not null, "Key" varchar, "Value" integer)',
    'CREATE TABLE "StringEntry" ("Id" integer primary key autoincrement not null, "Key" varchar, "Value" varchar)',
    'CREATE TABLE "EventEntry" ("Id" integer primary key autoincrement not null, "EventType" integer, "Time" bigint)',
    'CREATE TABLE "PidDataEntry" ("PidType" integer, "UniqueId" varchar, "Frame" integer, "Time" bigint, "Value" float)',
    (
        'CREATE TABLE "PidMetadataEntry" ("Id" integer primary key autoincrement not null, "PidType" integer, '
        '"UniqueId" varchar, "PidName" varchar, "PidDescription" varchar, "UnitCategory" integer, "MetricUnitName" varchar)'
    ),
)

# (kind, id, name, unit): the PIDs every sample car sends, as the app names them
COMMON = [
    (1, "0D", "VehicleSpeed", "km/h"),
    (1, "0C", "EngineRPM", "RPM"),
    (1, "04", "EngineLoad", "%"),
    (1, "5E", "FuelRate", "l/hr"),
    (1, "07", "LongTermFuelTrimBank1", "%"),
    (1, "05", "EngineCoolantTemp", "°C"),
    (1, "A6", "VehicleOdometerReading", "km"),
    (1, "42", "ControlModuleVoltage", "V"),
    (1, "2F", "FuelLevelInput", "%"),
    (1, "65", "AuxiliaryInputsOutputsSupported", ""),  # a bit mask: never loaded
    (2, "adV1", "AdapterVoltage", "V"),
    (13, "trD1", "Trip Distance", "km"),
    (13, "trF1", "Trip Fuel", "l"),
    (13, "trI1", "Seconds Idling", "sec"),
]
GEAR = [(1, "A4.1", "TransmissionActualGearStatus", "")]
HYBRID = [(1, "5B", "HybridBatteryRemaining", "%")]


@dataclass(frozen=True)
class Drive:
    start: datetime  # UTC
    end: datetime
    km: float
    l100: float
    odo_before: float


def _ticks(t: datetime, zone: str) -> int:
    """.NET ticks of the car's local wall clock at UTC time ``t`` (whole seconds, never the machine's zone)."""
    local = t.replace(tzinfo=UTC).astimezone(ZoneInfo(zone)).replace(tzinfo=None)
    d = local - datetime(1970, 1, 1)
    return EPOCH_TICKS + (d.days * 86400 + d.seconds) * 10_000_000


# the waves of driving: up to a cruising speed, held, back down to a stop; their mean is SHAPE_MEAN of the peak
SHAPE_MEAN = 0.682


def _speed(t: float, duration: float, peak: float) -> float:
    """A minute standing at the start, half a minute at the end, waves of driving in between."""
    if t < 60 or t > duration - 30:
        return 0.0
    return round(peak * min(1.0, 1 - math.cos(2 * math.pi * (t - 60) / 240)), 1)


def drive_rows(d: Drive, zone: str, gear: bool, hybrid: bool) -> dict[str, list[tuple]]:
    """Every row of one drive's file, table by table."""
    duration = int((d.end - d.start).total_seconds())
    duration -= duration % FRAME_S
    moving = max(duration - 90, FRAME_S)
    peak = d.km / (moving / 3600) / SHAPE_MEAN
    start = _ticks(d.start, zone)
    pids = COMMON + (GEAR if gear else []) + (HYBRID if hybrid else [])
    cold = (
        12 + d.start.hour % 6 * 3
    )  # a cooler start early in the day; from the clock only
    data: list[tuple] = []
    km = litres = idle = 0.0
    previous = 0.0
    for frame in range(duration // FRAME_S + 1):
        t = frame * FRAME_S
        v = _speed(t, duration, peak)
        km += (previous + v) / 2 * FRAME_S / 3600 if frame else 0.0
        previous = v
        off = t > duration - 30  # the engine stopped by stop-start before the log ends
        rpm = 0.0 if off else (780.0 if v == 0 else round(1100 + v * 18, 0))
        rate = 0.0 if off else (0.6 if v == 0 else round(d.l100 * v / 100, 3))
        litres += rate * FRAME_S / 3600 if frame else 0.0
        idle += FRAME_S if (v == 0 and not off and frame) else 0
        stamp = start + t * 10_000_000
        values = {
            "0D": v,
            "0C": rpm,
            "04": 0.0 if off else round(18 + v / 3, 1),
            "5E": rate,
            "07": 3.9,  # the long-term fuel trim keeps its value: stored as one reading
            "65": 16.0,
            "adV1": 12.4 if frame == 0 else (10.6 if frame == 1 else 14.1),
        }
        if gear:
            values["A4.1"] = 0.0 if v == 0 else float(min(6, 1 + int(v // 22)))
        if hybrid:
            values["5B"] = round(50 + 4 * math.sin(t / 300), 1)
        if frame % SLOW == 0:
            values |= {
                "05": float(min(91, cold + t * 4 // 60)),
                "A6": round(d.odo_before + km, 1),
                "42": round(14.1 - 0.1 * (frame // SLOW % 3), 2),
                "2F": 62.0,
            }
        kinds = {uid: kind for kind, uid, _, _ in pids}
        for i, (uid, value) in enumerate(sorted(values.items())):
            data.append((kinds[uid], uid, frame + 1, stamp + i * 50_000, value))
    end = start + duration * 10_000_000
    data += [
        (13, "trD1", duration // FRAME_S + 1, end, round(km, 4)),
        (13, "trF1", duration // FRAME_S + 1, end, round(litres, 4)),
        (13, "trI1", duration // FRAME_S + 1, end, float(idle)),
    ]
    return {
        "IntEntry": [(1, "Version", 2), (2, "OBD2Protocol", 7)],
        "StringEntry": [(1, "Vin", None), (2, "FingerprintLegacy", None)],
        "EventEntry": [(1, 0, start), (2, 1, end)],
        "PidDataEntry": data,
        "PidMetadataEntry": [
            (i + 1, kind, uid, name, name, 0, unit)
            for i, (kind, uid, name, unit) in enumerate(pids)
        ],
    }


def _with_vin(tables: dict[str, list[tuple]], vin: str) -> dict[str, list[tuple]]:
    return tables | {"StringEntry": [(1, "Vin", vin), (2, "FingerprintLegacy", vin)]}


def read_rows(path: Path) -> dict[str, list[tuple]]:
    con = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    try:
        return {
            table: [
                tuple(r) for r in con.execute(f'SELECT * FROM "{table}" ORDER BY rowid')
            ]
            for table in (
                "IntEntry",
                "StringEntry",
                "EventEntry",
                "PidDataEntry",
                "PidMetadataEntry",
            )
        }
    finally:
        con.close()


def contents(path: Path) -> bytes | dict[str, list[tuple]]:
    """What a sample file holds, to compare two runs: the bytes, or for a trip log its rows (SQLite's bytes
    depend on the SQLite version, the rows do not)."""
    return read_rows(path) if path.suffix == ".dlg" else path.read_bytes()


def write_dlg(path: Path, tables: dict[str, list[tuple]]) -> bool:
    """Write the file unless it already holds exactly these rows. Returns whether it was written."""
    if path.exists():
        try:
            if read_rows(path) == tables:
                return False
        except sqlite3.DatabaseError:
            pass
        path.unlink()
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path)
    try:
        for ddl in SCHEMA:
            con.execute(ddl)
        for table, rows in tables.items():
            if rows:
                marks = ", ".join("?" * len(rows[0]))
                con.executemany(f'INSERT INTO "{table}" VALUES ({marks})', rows)
        con.commit()
        con.execute("VACUUM")
    finally:
        con.close()
    return True


def file_name(d: Drive, zone: str) -> str:
    local = d.start.replace(tzinfo=UTC).astimezone(ZoneInfo(zone))
    return local.strftime("%Y-%m-%d %H%M%S") + ".dlg"


def write_trips(
    out: Path, drives: list[Drive], vin: str, zone: str, gear: bool, hybrid: bool
) -> list[Path]:
    """The chosen drives as trip logs in ``out``; a log no drive needs any more is removed."""
    folder = out
    paths = []
    for d in drives:
        path = folder / file_name(d, zone)
        write_dlg(path, _with_vin(drive_rows(d, zone, gear, hybrid), vin))
        paths.append(path)
    if folder.is_dir():
        for stale in folder.glob("*.dlg"):
            if stale not in paths:
                stale.unlink()
    return paths


def pick_drives(simulated: list[Drive]) -> list[Drive]:
    """The last two short drives (under 30 km) of the simulation."""
    return [d for d in simulated if d.km < 30][-2:]
