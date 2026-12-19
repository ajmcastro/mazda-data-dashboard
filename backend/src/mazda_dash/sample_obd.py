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
# a car that sends no fuel rate (M76): the mass air flow and the commanded equivalence ratio instead of 5E
AIR = [
    (1, "10", "MassAirFlowRate", "g/s"),
    (1, "44", "CommandEquivalenceRatio", ""),
]
# g/s of air per l/h of petrol at 14.7:1 and 745 g/l (the view's inverse)
AIR_PER_FUEL = 14.7 * 745 / 3600
TRIP_LOG_FRAME_S = 30  # M80: a pass every 30 s in the logs of a car fed by its trip logs (a summer of drives)
TRIP_LOG_PIDS = {
    "0D",
    "0C",
    "04",
    "10",
    "44",
    "05",
    "0F",
    "2F",
    "31",
    "30",
    "21",
    "42",
    "03",
    "3C",
    "trD1",
    "trF1",
    "trI1",
}
# M78: what every sample car also sends (the pedal, the intake air, the outside pressure, since codes were cleared),
# and what its kind of engine adds: a petrol engine (fuel system status, short-term trim, timing, catalyst,
# manifold pressure), a mild hybrid (torque values, the battery's current), a diesel (the particulate filter,
# EGR, boost). Values from the drive and the clock only.
MORE = [
    (1, "49", "AcceleratorPedalPositionD", "%"),
    (1, "0F", "IntakeAirTemperature", "°C"),
    (1, "33", "BarometricPressure", "kPa"),
    (1, "31", "DistanceSinceCodesCleared", "km"),
    (1, "30", "NumWarmUpsSinceCodesCleared", ""),
]
PETROL = [
    (1, "03", "FuelSystem1Status", ""),
    (1, "06", "ShortTermFuelTrimBank1", "%"),
    (1, "0E", "TimingAdvance", "deg"),
    (1, "3C", "CatalystTemperatureBank1Sensor1", "°C"),
    (1, "0B", "IntakeManifoldPressure", "kPa"),
]
MILD = [
    (1, "62", "ActualEnginePercentTorque", "%"),
    (1, "8E", "EngineFrictionPercentTorque", "%"),
    (1, "63", "EngineReferenceTorque", "N•m"),
    (1, "9A.4", "HybridEVBatterySystemCurrent", "A"),
]
DIESEL = [
    (1, "8B.6", "NormalizedTriggerForDPFRegen", "%"),
    (1, "8B.2", "DPFRegenStatus", ""),
    (1, "7A.1", "DieselParticulateFilterBank1DeltaPressure", "kPa"),
    (1, "87.1", "IntakeManifoldAbsolutePressureA", "kPa"),
    (1, "69.1", "CommandedEGRADutyCyclePosition", "%"),
    (1, "69.2", "ActualEGRADutyCyclePosition", "%"),
    # M84: what the owner's CX-60 logs since 14 Dec 2026
    (1, "70.1", "CommandedBoostPressureA", "kPa"),
    (1, "83.1", "NOxSensorConcentrationBank1Sensor1", "ppm"),
    (1, "83.2", "NOxSensorConcentrationBank1Sensor2", "ppm"),
    (1, "5C", "EngineOilTemperature", "°C"),
    (1, "46", "AmbientAirTemp", "°C"),
    (1, "77.1", "ChargeAirCoolerTemperatureBank1Sensor1", "°C"),
    (1, "78.1", "ExhaustGasTemperatureBank1Sensor1", "°C"),
    (1, "78.2", "ExhaustGasTemperatureBank1Sensor2", "°C"),
    (1, "78.3", "ExhaustGasTemperatureBank1Sensor3", "°C"),
    (1, "78.4", "ExhaustGasTemperatureBank1Sensor4", "°C"),
]
# km/h per 1000 rpm of each gear of a manual gearbox, by the speed it is used up to (M78, the MX-5 sample)
MANUAL = ((15, 7.5), (30, 12.4), (45, 18.5), (65, 24.0), (85, 30.0), (999, 38.0))
ENGINES = {
    "petrol": PETROL,
    "petrol-hybrid": PETROL + MILD,
    "diesel-hybrid": DIESEL + MILD,
}
HYBRID = [(1, "5B", "HybridBatteryRemaining", "%")]


@dataclass(frozen=True)
class Drive:
    start: datetime  # UTC
    end: datetime
    km: float
    l100: float
    odo_before: float
    # M80: the fuel level (%) before and after the drive, for a car fed by its trip logs (the MX-5 sample)
    fuel_before: float = 0.0
    fuel_after: float = 0.0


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


def _nox(t: float, ready: int, level: float) -> float:
    """A NOx sensor: 0 until it is ready, then one spike at the top of its scale, then its reading (M84)."""
    return (
        0.0 if t < ready else (1650.0 if t < ready + FRAME_S else float(round(level)))
    )


def _warming(t: float, cold: float, warm: float, delay: float, pace: float) -> float:
    """A temperature that starts to rise after ``delay`` seconds and closes in on ``warm``."""
    return round(cold + (warm - cold) * (1 - math.exp(-max(0.0, t - delay) / pace)), 1)


def drive_rows(
    d: Drive,
    zone: str,
    gear: bool,
    hybrid: bool,
    fuel_rate: bool = True,
    engine: str | None = None,
    trip_log: tuple[float, int] | None = None,
) -> dict[str, list[tuple]]:
    """Every row of one drive's file, table by table. ``trip_log`` (M80, a car fed by its trip logs) is the
    distance-since-codes-cleared counter at the drive's start and the warm-ups so far: the log then has a pass
    every 30 s (a summer of drives stays small), the fuel level at every pass and the counters, and no odometer
    PID (as the owner's MX-5)."""
    step = TRIP_LOG_FRAME_S if trip_log else FRAME_S
    duration = int((d.end - d.start).total_seconds())
    duration -= duration % step
    moving = max(duration - 90, step)
    peak = d.km / (moving / 3600) / SHAPE_MEAN
    start = _ticks(d.start, zone)
    common = COMMON if fuel_rate else [p for p in COMMON if p[1] != "5E"] + AIR
    pids = common + (GEAR if gear else []) + (HYBRID if hybrid else [])
    if engine:
        pids = pids + MORE + ENGINES[engine]
    if trip_log:  # the odometer PID out, the check-engine light's distance in (01.31 and 01.30 are in MORE)
        pids = [p for p in pids if p[1] != "A6"] + [
            (1, "21", "DistanceTraveledWithMILOn", "km")
        ]
        # a summer of drives in git: only the values the figures of a car fed by its trip logs use (M80)
        pids = [p for p in pids if p[1] in TRIP_LOG_PIDS]
    ref_torque = 509.0 if engine == "diesel-hybrid" else 300.0
    cold = (
        12 + d.start.hour % 6 * 3
    )  # a cooler start early in the day; from the clock only
    data: list[tuple] = []
    km = litres = idle = 0.0
    previous = 0.0
    for frame in range(duration // step + 1):
        t = frame * step
        v = _speed(t, duration, peak)
        km += (previous + v) / 2 * step / 3600 if frame else 0.0
        previous = v
        off = t > duration - 30  # the engine stopped by stop-start before the log ends
        rpm = 0.0 if off else (780.0 if v == 0 else round(1100 + v * 18, 0))
        if engine == "petrol" and not gear and v > 0 and not off:
            # a manual gearbox that does not report its gear (the MX-5): the engine speed follows a gear's ratio
            ratio = next(r for top, r in MANUAL if v < top)
            rpm = float(round(v * 1000 / ratio))
        rate = 0.0 if off else (0.6 if v == 0 else round(d.l100 * v / 100, 3))
        litres += rate * step / 3600 if frame else 0.0
        idle += step if (v == 0 and not off and frame) else 0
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
        if not fuel_rate:
            del values["5E"]
            values |= {"10": round(rate * AIR_PER_FUEL, 3), "44": 1.0}
        if engine:
            ahead = _speed(t + step, duration, peak)
            load = 0.0 if off else round(18 + v / 3, 1)
            slowing, speeding = 0 < ahead < v or (v > 0 and ahead == 0), ahead > v
            values |= {
                "49": 15.3
                if off or slowing
                else round(16 + v / 4 + (12 if speeding else 0), 1),
                "0F": float(min(cold + 12, cold + t // 120)),
                "33": 102.0,
                "31": float(1500 + int(d.odo_before)),
                "30": 50.0,
            }
            if engine.startswith("petrol"):
                values |= {
                    "03": 4.0 if slowing else 2.0,
                    "06": round(3 * math.sin(t / 37), 1),
                    "0E": round(10 + v / 5, 1),
                    "3C": float(min(640, 20 + t * 2)),
                    "0B": round(30 + load * 0.7, 1),
                }
            if engine.endswith("hybrid"):
                values |= {
                    "62": round(min(80, load * 0.9), 1),
                    "8E": 10.0,
                    "63": ref_torque,
                    "9A.4": 40.0 if slowing else (-60.0 if speeding else 0.0),
                }
            if engine == "diesel-hybrid":
                egr = 0.0 if off else (30.0 if v < 60 else 10.0)
                values |= {
                    "8B.6": round(60 + int(d.odo_before) % 30 + t / 3600, 2),
                    "8B.2": 0.0,
                    "7A.1": round(0.5 + v / 20, 2),
                    "87.1": round(100 + load * 1.2, 1),
                    "69.1": egr,
                    "69.2": max(0.0, egr - 2),
                    "70.1": round(102 + load * 1.2 + (5 if speeding else 0), 1),
                    "83.1": _nox(t, 240, 0 if off else 30 + v / 3),
                    "83.2": _nox(t, 320, 0 if off else 12 + v / 10),
                }
                if frame % SLOW == 0:
                    values |= {
                        "5C": float(round(_warming(t, cold, 92, 60, 600))),
                        "46": float(cold + t // 600),
                        "77.1": float(round(_warming(t, cold, cold + 32, 60, 300))),
                        "78.1": _warming(t, cold, 330, 60, 150),
                        "78.2": _warming(t, cold, 300, 120, 200),
                        "78.3": _warming(t, cold, 292, 200, 240),
                        "78.4": _warming(t, cold, 280, 320, 280),
                    }
        if gear:
            values["A4.1"] = 0.0 if v == 0 else float(min(6, 1 + int(v // 22)))
        if hybrid:
            values["5B"] = round(50 + 4 * math.sin(t / 300), 1)
        if frame % (1 if trip_log else SLOW) == 0:
            values |= {
                "05": float(min(91, cold + t * 4 // 60)),
                "A6": round(d.odo_before + km, 1),
                "42": round(14.1 - 0.1 * (frame // SLOW % 3), 2),
                "2F": 62.0,
            }
        if trip_log:
            counter, warmups = trip_log
            share = km / d.km if d.km else 0.0
            values.pop("A6", None)  # the MX-5 answers no odometer PID
            values |= {
                "2F": round(
                    d.fuel_before - (d.fuel_before - d.fuel_after) * min(1.0, share), 1
                ),
                "31": float(
                    int(counter + min(km, d.km))
                ),  # never past the next drive's start
                "30": float(warmups),
                "21": 0.0,
            }
        kinds = {uid: kind for kind, uid, _, _ in pids}
        if trip_log:
            values = {k: v for k, v in values.items() if k in kinds}
        for i, (uid, value) in enumerate(sorted(values.items())):
            data.append((kinds[uid], uid, frame + 1, stamp + i * 50_000, value))
    end = start + duration * 10_000_000
    data += [
        (13, "trD1", duration // step + 1, end, round(km, 4)),
        (13, "trF1", duration // step + 1, end, round(litres, 4)),
        (13, "trI1", duration // step + 1, end, float(idle)),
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
        con.execute(
            "PRAGMA page_size = 1024"
        )  # small pages: a short drive's file stays small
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
    out: Path,
    drives: list[Drive],
    vin: str,
    zone: str,
    gear: bool,
    hybrid: bool,
    fuel_rate: bool = True,
    engine: str | None = None,
    counters: list[tuple[float, int]] | None = None,
) -> list[Path]:
    """The chosen drives as trip logs in ``out``; a log no drive needs any more is removed."""
    folder = out
    paths = []
    for i, d in enumerate(drives):
        path = folder / file_name(d, zone)
        trip_log = counters[i] if counters else None
        write_dlg(
            path,
            _with_vin(
                drive_rows(d, zone, gear, hybrid, fuel_rate, engine, trip_log), vin
            ),
        )
        paths.append(path)
    if folder.is_dir():
        for stale in folder.glob("*.dlg"):
            if stale not in paths:
                stale.unlink()
    return paths


def pick_drives(simulated: list[Drive]) -> list[Drive]:
    """The last two short drives (under 30 km) of the simulation."""
    return [d for d in simulated if d.km < 30][-2:]
