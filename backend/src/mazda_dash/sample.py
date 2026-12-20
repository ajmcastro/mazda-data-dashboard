"""Generate a synthetic dataset in the same format as the Mazda exports.

Nothing here comes from a real car: the VIN, warning codes, trips and readings are invented
(deterministically, from a seed) so the app can be tried, tested and demonstrated publicly.
The data is shaped to exercise every page and alert rule: a recurring fault, a new fault, a
failed read, a warning spike, a new warning code, a slow tire leak, a burglar-alarm event, a
trip counter that resets, and refuelling.

Each car model has a profile (platform code in the file names, VIN, period, time zone, codes, faults,
diagnostic visits, which signals exist), so the demo can show several models side by side. The CX-5 profile
is the original sample data, byte for byte; the CX-60 profile is another car on purpose.

Usage: python -m mazda_dash.sample <out_dir> [--model cx60] [--seed N]   (writes <out_dir>/<model>/)
"""

import argparse
import csv
import random
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from .sample_obd import Drive, pick_drives, write_trips
from .sample_report import write_reports

TIRE_CLOCK_SIGNALS = (
    "tprsdispyear",
    "tprsdispmonth",
    "tprsdispdate",
    "tprsdisphour",
    "tprsdispminute",
)


@dataclass(frozen=True)
class Profile:
    """Everything that makes one synthetic model different from another."""

    id: str
    platform: str  # in the file names (the real exports carry e.g. 24pf)
    vin: str
    start: datetime
    end: datetime
    ecus: tuple[str, ...]
    warning_codes: tuple[
        tuple[str, float], ...
    ]  # invented codes, with how often they appear
    spike_codes: tuple[str, str]
    new_code: str  # a warning code that only appears in the last drives
    spike_day: date
    heavy_day: date  # one heavy stretch (high consumption)
    alarms: tuple[tuple[datetime, int, int], ...]  # time, burglar status, reason
    recurring_fault: tuple[str, str]  # (ecu, dtc): listed in most read-outs
    transient_fault: tuple[str, str]  # appears, then clears
    new_fault: tuple[
        str, str
    ]  # new in the latest read-out and in the last diagnostic report
    visits: tuple[
        tuple[datetime, dict], ...
    ]  # the diagnostic reports: when, what they show
    timezone: str = "Europe/Lisbon"  # the car's local time (config/models/<id>/settings.yaml says the same)
    start_odo: float = 120.0
    tank_l: float = 56.0
    base_l100: float = 6.8
    leak_wheel: int = 2  # which tire loses pressure: FL, FR, RL, RR
    mileage_limit_km: int = 0  # a yearly distance limit in the demo settings (0: none)
    diag_offset_hours: int = 0  # the diagnostic tool's clock
    oil: bool = True  # does the car send the oil-change countdown?
    belts: bool = False  # does the car send the seatbelt signals (who rides)?
    # does the car send the seat sensors (occupant classification, M72)? From the odometer: no random numbers
    seat_sensors: bool = False
    # the platform whose documented signal values the demo applies (M72): written into the sample's settings,
    # for a model whose config/models/<id>/model.yaml names none (so the real model is not given one)
    signal_platform: str | None = None
    # from this day on every drive uses this many l/100 km more (the change point of M65; no random number)
    l100_step: tuple[date, float] | None = None
    # a fault that comes and goes (M67): listed only in these read-outs, without freeze frames (no random number)
    flapping_fault: tuple[str, str] | None = None
    flapping_readouts: tuple[int, ...] = ()
    # the freeze frames are taken with the engine running and their supply voltage falls this many volts every 30
    # days (M68); applied after the random draws, so the rest of the sample does not change
    frame_voltage_decline: float | None = None
    # (wheel, kPa): that wheel reads this much lower when the car measured it before noon, local time (M69); no
    # random number
    morning_dip: tuple[int, float] | None = None
    # one noted payment in three is dated a day after its fill-up (a receipt noted the next day, M70)
    late_receipt: bool = False
    extra_signals: tuple[
        str, ...
    ] = ()  # signals this model has that the dashboard does not read
    fuel_currency: str = "EUR"
    # fuel price per litre from a date on (the generator writes them into settings.yaml for the demo)
    fuel_prices: tuple[tuple[date, float], ...] = ()
    # trip logs of an OBD adapter (M74): which PIDs the car sends. From the drives already simulated (the last
    # two short ones, inside the data's span): no random numbers
    obd_gear: bool = True
    obd_hybrid: bool = True
    # M76: a car that sends no fuel rate (the MX-5): its trip logs carry the mass air flow and the commanded
    # equivalence ratio instead (no random numbers)
    obd_fuel_rate: bool = True
    # M80: a car fed by its trip logs (data_source: trip_logs, the MX-5): its sample is a trip log of EVERY drive
    # and no Mazda export at all, with an odometer reading in its settings
    trip_log_car: bool = False
    # M78: the kind of engine the trip logs describe (petrol, petrol-hybrid, diesel-hybrid): which further PIDs
    # they carry; no random numbers
    obd_engine: str = "petrol-hybrid"
    # M76: a two-door car (the MX-5): its door reports carry no rear door
    rear_doors: bool = True
    # M85: commands sent from the MyMazda app (registered at, type, status, result code), without event times as in
    # the one real export seen; a model without any has no file
    remote_commands: tuple[tuple[datetime, str, str, str], ...] = ()
    seed: int = 7


# Three downloads, each with its own diagnostic report. The counters grow, one fault appears only at the last visit, and the
# monitor results drift a little (but stay inside their limits).
DIAG_VISITS = (
    (
        datetime(2026, 4, 15, 10, 0),
        {"faults": False, "mv": 301.2, "g": 2.15, "lpk": 7.05},
    ),
    (
        datetime(2026, 5, 20, 10, 0),
        {"faults": False, "mv": 302.8, "g": 2.31, "lpk": 6.92},
    ),
    (
        datetime(2026, 6, 30, 10, 0),
        {"faults": True, "mv": 304.5, "g": 2.45, "lpk": 6.8},
    ),
)

CX5 = Profile(
    id="cx5",
    platform="sample",
    vin="SAMPLEVIN00000001",
    start=datetime(2026, 3, 1),
    end=datetime(2026, 6, 30),
    mileage_limit_km=15000,
    remote_commands=(
        (datetime(2026, 6, 20, 8, 12, 5), "Doors", "ResponseSuccess", "0001"),
        (datetime(2026, 6, 20, 8, 12, 40), "HeadLights", "ResponseTimeout", "0101"),
        (datetime(2026, 6, 27, 18, 30, 11), "Doors", "ResponseSuccess", "0002"),
    ),
    ecus=("BCM", "ECM", "ADU", "DCM", "IC", "EPS", "DSC", "CGW"),
    # Invented codes: the ids only mimic the format of the real ones.
    warning_codes=(
        ("$201", 0.95),
        ("$2B7", 0.30),
        ("$1C4", 0.10),
        ("$3A0", 0.05),
        ("$0F2", 0.015),
    ),
    spike_codes=("$1C4", "$201"),
    new_code="$4E9",
    spike_day=datetime(2026, 6, 12).date(),
    heavy_day=datetime(2026, 6, 6).date(),
    alarms=(
        (datetime(2026, 4, 9, 8, 40), 1, 0),
        (datetime(2026, 6, 22, 21, 14), 5, 5),
        (datetime(2026, 6, 22, 21, 14, 12), 1, 0),
    ),
    recurring_fault=("BCM", "U0198:00"),
    transient_fault=("DCM", "U3000:00"),
    new_fault=("ADU", "C1B22:87"),
    visits=DIAG_VISITS,
    fuel_prices=(
        (date(2026, 3, 1), 1.72),
        (date(2026, 5, 15), 1.81),
    ),  # a price change inside the data
)

# Another car on purpose: other platform code, VIN, period, time zone (and diagnostic tool clock), consumption,
# tank, leaking tire, codes and faults; two diagnostic reports; no oil-change countdown; two signals the
# CX-5 lacks. It lets the demo, the tests and `make compat` show what differing models look like.
CX60 = Profile(
    id="cx60",
    platform="sample60",
    vin="SAMPLEVIN00000002",
    start=datetime(2026, 4, 10),
    end=datetime(2026, 7, 31),
    ecus=("BCM", "ECM", "ADU", "DCM", "IC", "EPS", "DSC", "TCM"),
    warning_codes=(
        ("$301", 0.90),
        ("$3B2", 0.35),
        ("$2D1", 0.12),
        ("$1A7", 0.06),
        ("$0C9", 0.02),
    ),
    spike_codes=("$2D1", "$301"),
    new_code="$5F3",
    spike_day=datetime(2026, 7, 14).date(),
    heavy_day=datetime(2026, 7, 4).date(),
    alarms=(
        (datetime(2026, 5, 18, 9, 10), 1, 0),
        (datetime(2026, 7, 19, 2, 31), 5, 5),
        (datetime(2026, 7, 19, 2, 31, 12), 1, 0),
    ),
    recurring_fault=("BCM", "B1A04:00"),
    transient_fault=("TCM", "U1100:00"),
    new_fault=("DSC", "C1A50:87"),
    visits=(
        (
            datetime(2026, 6, 1, 10, 0),
            {"faults": False, "mv": 300.9, "g": 2.20, "lpk": 7.90},
        ),
        (
            datetime(2026, 7, 31, 10, 0),
            {"faults": True, "mv": 303.1, "g": 2.38, "lpk": 7.75},
        ),
    ),
    timezone="Europe/Berlin",
    start_odo=45.0,
    tank_l=58.0,
    base_l100=7.9,
    leak_wheel=0,
    diag_offset_hours=2,
    oil=False,
    l100_step=(date(2026, 6, 10), 0.9),
    flapping_fault=("EPS", "C1452:11"),
    flapping_readouts=(1, 2, 4, 9, 13),
    frame_voltage_decline=0.15,
    morning_dip=(1, 10.0),
    late_receipt=True,
    belts=True,
    seat_sensors=True,
    signal_platform="24PF",
    extra_signals=("sample60_drivemode", "sample60_cabintemp"),
    fuel_prices=(
        (date(2026, 4, 10), 1.79),
    ),  # one price, written in the single-price form
    obd_gear=False,  # this synthetic car's logs carry other PIDs: no gear, no hybrid battery
    obd_hybrid=False,
    obd_engine="diesel-hybrid",  # a diesel mild hybrid, as the owner's CX-60
    seed=11,
)
# A third car (M76): a two-seat roadster driven over a summer. Two doors (no rear door in its door reports), a
# smaller tank and a lighter consumption, one diagnostic visit, no oil countdown and no seatbelt signals, and trip
# logs without a fuel rate (as the owner's real MX-5 sends: the litres come from the air flow).
MX5 = Profile(
    id="mx5",
    platform="samplemx",
    vin="SAMPLEVIN00000003",
    start=datetime(2026, 5, 1),
    end=datetime(2026, 9, 30),
    ecus=("BCM", "PCM", "ADU", "DCM", "IC", "EPS", "DSC", "SRS"),
    warning_codes=(
        ("$1D3", 0.92),
        ("$2A6", 0.28),
        ("$3C1", 0.09),
        ("$0B4", 0.04),
        ("$4F2", 0.012),
    ),
    spike_codes=("$3C1", "$1D3"),
    new_code="$6A1",
    spike_day=datetime(2026, 9, 12).date(),
    heavy_day=datetime(2026, 8, 15).date(),
    alarms=(
        (datetime(2026, 6, 7, 23, 5), 1, 0),
        (datetime(2026, 8, 30, 3, 12), 5, 5),
        (datetime(2026, 8, 30, 3, 12, 12), 1, 0),
    ),
    recurring_fault=("BCM", "B1D20:00"),
    transient_fault=("DCM", "U3003:16"),
    new_fault=("DSC", "C0051:54"),
    visits=(
        (
            datetime(2026, 9, 30, 10, 0),
            {"faults": True, "mv": 299.4, "g": 1.95, "lpk": 6.40},
        ),
    ),
    timezone="Europe/Lisbon",
    start_odo=30.0,
    tank_l=45.0,
    base_l100=6.3,
    leak_wheel=3,
    oil=False,
    fuel_prices=(
        (date(2026, 5, 1), 1.84),
        (date(2026, 8, 1), 1.79),
    ),
    obd_gear=False,  # the real MX-5's logs carry no gear, no mild-hybrid battery and no fuel rate
    obd_hybrid=False,
    obd_fuel_rate=False,
    obd_engine="petrol",
    trip_log_car=True,
    rear_doors=False,
    seed=13,
)
PROFILES = {p.id: p for p in (CX5, CX60, MX5)}
# the sample cars fed by Mazda's exports (M80: the MX-5 sample is fed by its trip logs only)
MAZDA_PROFILES = {k: p for k, p in PROFILES.items() if not p.trip_log_car}
VIN = CX5.vin  # the CX-5 sample's VIN (tests)
SAFE_VINS = tuple(p.vin for p in PROFILES.values())


def _z(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def _n(t: datetime) -> str:
    return t.strftime("%Y-%m-%d %H:%M:%S")


def _write(path: Path, header: list[str], rows: list[list]) -> None:
    with path.open("w", newline="") as f:
        # LF, not csv's default CRLF: git stores these files with LF, so CRLF made them look changed
        # on machines that do not convert line endings (CI)
        w = csv.writer(f, quoting=csv.QUOTE_ALL, lineterminator="\n")
        w.writerow(header)
        w.writerows(rows)


class Car:
    """Simulated state that the exports are derived from."""

    def __init__(self, rng: random.Random, p: Profile):
        self.rng = rng
        self.p = p
        self.odo = p.start_odo
        self.fuel_pct = 85.0
        self.trip_km = self.trip_fuel = self.trip_s = 0.0
        self.tires = [240.0, 240.0, 240.0, 240.0]  # FL, FR, RL, RR
        self.tire_warning = [False] * 4  # the car's own warning flag per wheel
        self.tire_measured = p.start - timedelta(
            hours=1
        )  # when the car last measured the tires (UTC)
        self.refuels: list[
            tuple[datetime, float]
        ] = []  # (time, litres) of every fill-up
        self.events: list[
            tuple[datetime, float]
        ] = []  # (time, odometer) of every drive end
        self.drives: list[Drive] = []  # every drive, for the trip logs (M74)

    def drive(self, start: datetime, km: float, l100: float) -> datetime:
        seconds = km / self.rng.uniform(38, 68) * 3600
        end = start + timedelta(seconds=seconds)
        fuel = km * l100 / 100
        after = self.fuel_pct - fuel / self.p.tank_l * 100
        clamp = lambda pct: round(min(100.0, max(0.0, pct)), 1)  # the gauge reads 0-100
        self.drives.append(
            Drive(start, end, km, l100, self.odo, clamp(self.fuel_pct), clamp(after))
        )
        self.odo += km
        self.trip_km += km
        self.trip_fuel += fuel
        self.trip_s += seconds
        self.fuel_pct -= fuel / self.p.tank_l * 100
        self.events.append((end, self.odo))
        # the car measured the tires 2-41 minutes before the drive ended (from the clock: no random numbers)
        self.tire_measured = end - timedelta(minutes=2 + end.minute * 3 % 40)
        return end

    def reset_trip(self) -> None:
        self.trip_km = self.trip_fuel = self.trip_s = 0.0

    def row(self, t: datetime) -> dict[str, float | int]:
        # same order as before the flags existed, so the random stream (and the rest of the data) is unchanged
        tires = [self.tire(i, t) for i in range(4)]
        l100 = self.trip_fuel / self.trip_km * 100 if self.trip_km > 0 else 102.2
        return {
            "ododispvalue": round(self.odo, 1),
            "drv1avlfuele": round(100 / l100, 3) if self.trip_km > 0 else 0.0,
            "drv1avlfuelg": round(l100, 1),
            "drv1drvtm": int(self.trip_s),
            "drv1distnc": round(self.trip_km, 3),
            "enginestate": 10 if self.trip_km > 0 else 3,
            "fuelsegementdactl": round(self.fuel_pct, 1),
            "smaphremdrvdistnum": int(self.fuel_pct / 100 * self.p.tank_l / 6.9 * 100),
            "fltprsdispkp": tires[0],
            "frtprsdispkp": tires[1],
            "rltprsdispkp": tires[2],
            "rrtprsdispkp": tires[3],
            **(self.oil(t) if self.p.oil else {}),
            **(self.seatbelts() if self.p.belts else {}),
            **(self.seat_sensors(t) if self.p.seat_sensors else {}),
            **self.car_warnings(tires),
            **self.tire_clock(t),
            **self.lamp_flags(t),
            **self.extras(),
        }

    def seatbelts(self) -> dict[str, int]:
        """Who rides, from the odometer only (no random numbers): the driver's belt is on while a trip is
        running, a passenger on a quarter of the trips, and on every other of those a rear seat too."""
        driving = self.trip_km > 0
        passenger = driving and int(self.odo) % 4 == 0
        rear = passenger and int(self.odo) % 8 == 0
        return {
            "firstrowbuckledriver": int(driving),
            "firstrowbucklepsngr": int(passenger),
            "rear_left_seatbelt_used": int(rear),
            "rear_right_seatbelt_used": int(rear and int(self.odo) % 16 == 0),
        }

    def seat_sensors(self, t: datetime) -> dict[str, int]:
        """The seat sensors (1 empty, 2 occupied, 3 malfunction), from the odometer and the clock only: a seat
        with a buckled belt is occupied, the passenger's seat also holds a bag on one trip in five (occupied
        without a belt: a sensor reads a weight), and the rear centre sensor reports a malfunction in the last
        two days, so the demo shows one marked for attention."""
        belts = self.seatbelts()
        bag = self.trip_km > 0 and int(self.odo) % 5 == 0
        return {
            "ocsstatus": 2 if belts["firstrowbucklepsngr"] or bag else 1,
            "rlocsstatdactl": 2 if belts["rear_left_seatbelt_used"] else 1,
            "rcocsstatdactl": 3 if t >= self.p.end - timedelta(days=2) else 1,
            "rrocsstatdactl": 2 if belts["rear_right_seatbelt_used"] else 1,
        }

    def extras(self) -> dict[str, float]:
        """Signals only this model has (from the odometer: no random numbers, so nothing else shifts)."""
        return {
            s: round((self.odo * (k + 3)) % 97 / 10, 1)
            for k, s in enumerate(self.p.extra_signals)
        }

    def lamp_flags(self, t: datetime) -> dict[str, int]:
        """A few of the car's 128 warning-lamp bit flags (plain columns, no validity flag, as in the real
        export): two that never change, one that is on in the mornings, two that come on only on the days
        diagnostic reports were taken, and one that appears for the first time in the last days. Derived
        from the clock only (no random numbers)."""
        report_day = t.date() in {when.date() for when, _ in self.p.visits}
        return {
            "vdt_2_warningpt_1_0": 0,  # constant: never listed by the dashboard
            "vdt_7_warningbody_1_1": 0,
            "vdt_7_warningbody_1_30": int(t.hour < 12),
            "vdt_2_warningpt_1_23": int(report_day),
            "vdt_2_warningpt_2_46": int(report_day and t.hour < 12),
            "vdt_7_warningbody_2_44": int(t >= self.p.end - timedelta(days=2)),
        }

    def tire_clock(self, t: datetime) -> dict[str, int | None]:
        """When the tires were last measured, as the car sends it: five numbers in LOCAL time. Snapshots
        taken a long time after the last drive show an old measurement (stale). Now and then the car
        sends no time (Invalid), chosen from the clock like the oil dropouts."""
        if int((t - datetime(1970, 1, 1)).total_seconds()) % 53 == 35:
            return dict.fromkeys(TIRE_CLOCK_SIGNALS)
        local = self.tire_measured.replace(tzinfo=UTC).astimezone(
            ZoneInfo(self.p.timezone)
        )
        return dict(
            zip(
                TIRE_CLOCK_SIGNALS,
                (local.year, local.month, local.day, local.hour, local.minute),
            )
        )

    def car_warnings(self, tires: list[int]) -> dict[str, int]:
        """The car's own warning flags: all clear except the rear left tire, which the car flags once
        the slow leak has taken it below 210 kPa. Like a real warning it stays on until the pressure
        is back above 225 kPa (no flicker around the limit). No random numbers are used."""
        for i, kpa in enumerate(tires):
            if kpa < 210:
                self.tire_warning[i] = True
            elif kpa >= 225:
                self.tire_warning[i] = False
        return {
            "fltyrepresswarn": int(self.tire_warning[0]),
            "frtyrepresswarn": int(self.tire_warning[1]),
            "rltyrepresswarn": int(self.tire_warning[2]),
            "rrtyrepresswarn": int(self.tire_warning[3]),
            "tpmsstatus": 0,
            "tpmssystemflt": 0,
            "oillevelwarning": 0,
            "seatbeltwrndrq": 0,
        }

    def oil(self, t: datetime) -> dict[str, float | int | None]:
        """The car's oil countdown: 5,000 km after the last service (at 0 km), shown in 1,000 km steps.
        Like the real car it sometimes sends 65535 (unknown) or an Invalid reading; chosen from the
        clock, not the random generator, so the rest of the sample data stays as it was."""
        left = max(0, 5000 - int(self.odo // 1000) * 1000)
        second = int(
            (t - datetime(1970, 1, 1)).total_seconds()
        )  # t is naive UTC: not timestamp(), which uses the machine's time zone
        if second % 29 == 0:
            return {"remoildistk": 65535, "remoildistm": 65535}
        if second % 41 == 1:
            return {
                "remoildistk": None,
                "remoildistm": None,
            }  # written as an Invalid reading
        return {"remoildistk": left, "remoildistm": round(left * 0.621371 / 100) * 100}

    def tire(self, i: int, t: datetime) -> int:
        value = self.tires[i] + self.rng.choice([-5, 0, 0, 5])
        if i == self.p.leak_wheel:  # slow leak over the last three weeks
            days_left = (self.p.end - t).days
            if days_left < 21:
                value -= (21 - days_left) * 2.4
        if self.p.morning_dip and i == self.p.morning_dip[0]:
            measured = self.tire_measured.replace(tzinfo=UTC).astimezone(
                ZoneInfo(self.p.timezone)
            )
            if measured.hour < 12:
                value -= self.p.morning_dip[1]
        return int(round(value / 5) * 5)


def build_drives(rng: random.Random, p: Profile) -> tuple[Car, list[dict]]:
    car = Car(rng, p)
    rows: list[dict] = []
    day = p.start
    while day <= p.end:
        weekend = day.weekday() >= 5
        plans = []
        if not weekend and rng.random() < 0.9:
            plans += [(7.5, rng.uniform(10, 24)), (17.5, rng.uniform(10, 24))]
        if weekend and rng.random() < 0.7:
            plans.append((10.5, rng.uniform(25, 150)))
        if day.date() == p.heavy_day:
            plans.append((14.0, 60.0))  # one heavy stretch (high consumption)
        for hour, km in plans:
            start = day + timedelta(hours=hour + rng.uniform(-0.4, 0.4))
            if car.trip_km > rng.uniform(380, 650):
                car.reset_trip()
                rows.append({"at": start - timedelta(minutes=2), **car.row(start)})
            l100 = rng.gauss(p.base_l100, 0.5) + (7.5 if km == 60.0 else 0)
            if km < 15:
                l100 += 0.8  # short city trips use more
            if p.l100_step and day.date() >= p.l100_step[0]:
                l100 += p.l100_step[1]
            end = car.drive(start, km, max(5.2, l100))
            if car.fuel_pct < 14:
                before = car.fuel_pct
                car.fuel_pct = rng.uniform(88, 100)
                # noted for the demo's fuel log (no extra random number: the committed exports stay the same)
                car.refuels.append((end, (car.fuel_pct - before) / 100 * p.tank_l))
            rows.append({"at": end + timedelta(seconds=10), **car.row(end)})
        day += timedelta(days=1)
    return car, rows


def plain_signals(signals: list[str]) -> list[str]:
    """Signals the real export writes as a plain column (no `_value` / `_validstatus` pair)."""
    return [s for s in signals if s.startswith("vdt_") or s.endswith("_seatbelt_used")]


def write_status(out: Path, rows: list[dict], p: Profile) -> None:
    signals = [k for k in rows[0] if k != "at"]
    header = [
        "vin",
        "fileid_datetime",
        "requesttype",
        "isinservicemode",
        "datacreationtime",
    ]
    paired = [s for s in signals if s not in plain_signals(signals)]
    plain = plain_signals(signals)
    for s in paired:
        header += [f"{s}_value", f"{s}_validstatus"]
    header += (
        plain  # plain columns without a validity flag (the warning-lamp bit flags)
    )
    header += [
        "latitude",
        "longitude",
    ]  # real exports can carry a position; always empty here
    body = []
    for r in rows:
        line = [
            p.vin,
            _n(r["at"] - timedelta(seconds=11)),
            "RemoteConfirm",
            "false",
            _z(r["at"]),
        ]
        for s in paired:
            line += [r[s], "Valid" if r[s] is not None else "Invalid"]
        line += [r[s] for s in plain]
        body.append(line + ["", ""])
    _write(out / f"all-rts-{p.platform}_rts-{p.platform}.csv", header, body)


def write_doors(out: Path, rng: random.Random, rows: list[dict], p: Profile) -> None:
    signals = [
        "drstatdrv",
        "drstatpsngr",
        "drstatrr",
        "drstatrl",
        "locklinkswdrv",
        "locklinkswpsngr",
        "hazardsw",
        "lghtswstate",
    ]
    if not p.rear_doors:  # a two-door car sends no rear door (M76)
        signals = [s for s in signals if s not in ("drstatrr", "drstatrl")]
    header = ["vin", "fileid_datetime", "requesttype", "datacreationtime"]
    for s in signals:
        header += [f"{s}_value", f"{s}_validstatus"]
    header += [
        "dropnwrn_value",
        "dropnwrn_validstatus",
    ]  # the car's door-open warning flag
    body = []
    for r in rows[::2]:
        line = [p.vin, _n(r["at"]), "ForgetInform", _z(r["at"] + timedelta(seconds=12))]
        for s in signals:
            value = {
                "locklinkswdrv": rng.choice([0, 2, 2]),
                "lghtswstate": rng.choice([0, 3]),
            }.get(s, 0)
            line += [
                value,
                "Invalid" if rng.random() < 0.03 and s == "drstatdrv" else "Valid",
            ]
        body.append(
            line + [0, "Valid"]
        )  # door-open warning: all clear (no random numbers used)
    _write(out / f"all-vis-{p.platform}_vis-{p.platform}.csv", header, body)


def write_alarms(out: Path, p: Profile) -> None:
    header = [
        "vin",
        "fileid_datetime",
        "datacreationtime",
        "burglarstatus_value",
        "burglarstatus_validstatus",
        "balarmreasondactl_value",
        "balarmreasondactl_validstatus",
    ]
    body = [
        [p.vin, _n(t), _z(t + timedelta(minutes=5)), s, "Valid", r, "Valid"]
        for t, s, r in p.alarms
    ]
    _write(out / f"all-alt-{p.platform}_alt-{p.platform}.csv", header, body)


def write_remote(out: Path, p: Profile) -> None:
    header = [
        "vin",
        "fileid_datetime",
        "requesttype",
        "requeststatus",
        "resultcode",
        "isinservicemode",
        "centertimestamp",
        "requestreceptiontime",
        "operationendtime",
        "datacreationtime",
    ]
    body = [
        [p.vin, _n(t), kind, status, code, "", "", "", "", ""]
        for t, kind, status, code in p.remote_commands
    ]
    if body:
        _write(out / f"all-rcr-{p.platform}_rcr-{p.platform}.csv", header, body)


def _tx(rng: random.Random) -> str:
    return str(uuid.UUID(int=rng.getrandbits(128), version=4))


def write_warnings(out: Path, rng: random.Random, car: Car, p: Profile) -> None:
    header = [
        "X_TRANSACTION_ID",
        "VIN",
        "COPIED_DT_TM",
        "WARNING_TRIGGER_OCCURRENCE_TM",
        "HOURS",
        "MINUTES",
        "ODO_INFORMATION_KM",
        "WARNING_LIST",
    ]
    body = []

    def event(t: datetime, odo: float, codes: list[str]) -> None:
        body.append(
            [
                _tx(rng),
                p.vin,
                _n(t + timedelta(minutes=rng.randint(20, 90))),
                _z(t),
                1,
                0,
                int(odo),
                ",".join(codes),
            ]
        )

    for end, odo in car.events:
        for _ in range(rng.randint(2, 7)):
            t = end - timedelta(minutes=rng.uniform(0, 25))
            codes = [c for c, prob in p.warning_codes if rng.random() < prob]
            if codes:
                event(t, odo, codes)
    spike_odo = next(o for t, o in car.events if t.date() >= p.spike_day)
    for i in range(48):
        event(
            datetime.combine(p.spike_day, datetime.min.time())
            + timedelta(hours=9, minutes=i * 4),
            spike_odo,
            list(p.spike_codes),
        )
    for end, odo in car.events[-3:]:
        event(end - timedelta(minutes=3), odo, [p.new_code])
    body.sort(key=lambda r: r[3])
    _write(out / f"all-war-{p.platform}_war-{p.platform}.csv", header, body)


SNAPSHOT_SIGNALS = [
    "Global_Real_Time",
    "IG_OnTimer",
    "Time_Since_Engine_Start",
    "Vehicle_Odometer_Information",
    "Main_ECU_Voltage_Supply",
    "ECU_Power_Voltage",
    "SOC_StateOfCharge",
    "Ambient_Air_Temperature",
    "Engine_Coolant_Temperature",
    "Vehicle_Speed",
    "Engine_RPM",
    "Shift_Position",
    "Relative_Accelerator_Pedal_Position",
]
SSR_META = [
    "X_TRANSACTION_ID",
    "VIN",
    "COPIED_DT_TM",
    "DIAGNOSTICS_ACQUISITION_TM",
    "WARNING_TRIGGER_OCCURRENCE_TM",
    "HOURS",
    "MINUTES",
    "ODO_INFORMATION_KM",
    "ECU_NAME_MKT",
    "STATUS_CODE",
    "DISPLAY_DTC",
    "DISPLAY_STATUS",
    "DTC_STATUS_FLAG",
    "DTC_SNAPSHOT_RECORD_NUMBER",
    "Time_UTC_Information_Year",
    "Time_UTC_Information_Month",
    "Time_UTC_Information_Date",
    "Time_UTC_Information_Hour",
    "Time_UTC_Information_Minute",
    "Time_UTC_Information_Second",
]


def fault_schedule(n_readouts: int, p: Profile) -> dict[int, list[tuple[str, str]]]:
    """Which (ecu, DTC) is listed in which read-out."""
    plan: dict[int, list[tuple[str, str]]] = {i: [] for i in range(n_readouts)}
    for i in range(2, n_readouts):
        plan[i].append(
            p.recurring_fault
        )  # recurring, still active in the latest read-out
    for i in range(3, 6):
        plan[i].append(p.transient_fault)  # appears, then clears
    plan[n_readouts - 1].append(p.new_fault)  # brand new in the latest read-out
    if p.flapping_fault:
        for i in p.flapping_readouts:
            if i < n_readouts:
                plan[i].append(p.flapping_fault)  # comes and goes
    return plan


def write_dtcs(out: Path, rng: random.Random, car: Car, p: Profile) -> None:
    readouts = [
        p.start + timedelta(days=7 * i + 4, hours=10)
        for i in range((p.end - p.start).days // 7)
    ]
    plan = fault_schedule(len(readouts), p)
    head, detail, ssr = [], [], []
    for i, when in enumerate(readouts):
        tx = _tx(rng)
        odo = next((o for t, o in car.events if t >= when), car.odo)
        trigger = when - timedelta(minutes=rng.randint(30, 200))
        head.append([tx, p.vin, _n(when), "", _z(trigger), 1, 0, int(odo)])
        for ecu in p.ecus:
            dtc = next((d for e, d in plan[i] if e == ecu), "")
            if ecu == "ECM" and i in (3, 9):
                detail.append(
                    [tx, p.vin, _n(when), 4, ecu, "19 02 8F", "", 4]
                )  # a failed read
            elif dtc:
                detail.append(
                    [
                        tx,
                        p.vin,
                        _n(when),
                        1,
                        ecu,
                        dtc,
                        "28" if ecu == "ADU" else "08",
                        3,
                    ]
                )
            else:
                detail.append([tx, p.vin, _n(when), 1, ecu, "", "", 0])
        for ecu, dtc in plan[i]:
            if (ecu, dtc) == p.flapping_fault:
                continue  # no freeze frame: they would draw random numbers and change the rest of the sample
            for rec in ("01", "02") if (ecu, dtc) == p.recurring_fault else ("01",):
                snap = trigger - timedelta(
                    days=rng.randint(0, 3), minutes=rng.randint(0, 600)
                )
                values = {s: round(rng.uniform(0, 100), 2) for s in SNAPSHOT_SIGNALS}
                values.update(
                    Main_ECU_Voltage_Supply=round(rng.uniform(12.2, 14.2), 1),
                    ECU_Power_Voltage=round(rng.uniform(12.0, 13.8), 1),
                    Ambient_Air_Temperature=rng.randint(8, 28),
                    Engine_Coolant_Temperature=rng.randint(20, 92),
                    Vehicle_Speed=rng.choice([0, 0, 35, 62]),
                    Engine_RPM=rng.choice([0, 780, 1900]),
                    Shift_Position=rng.randint(0, 4),
                    SOC_StateOfCharge=rng.randint(40, 90),
                )
                if p.frame_voltage_decline is not None:
                    months = (snap - p.start).total_seconds() / 86400 / 30
                    values["Engine_RPM"] = values["Engine_RPM"] or 780
                    values["Time_Since_Engine_Start"] = round(
                        values["Time_Since_Engine_Start"] * 20, 2
                    )
                    values["Main_ECU_Voltage_Supply"] = round(
                        13.4
                        + (values["Main_ECU_Voltage_Supply"] - 12.2) / 2
                        - p.frame_voltage_decline * months,
                        2,
                    )
                ssr.append(
                    [
                        _tx(rng),
                        p.vin,
                        _n(when),
                        "",
                        _z(trigger),
                        1,
                        0,
                        int(odo),
                        ecu,
                        1,
                        dtc,
                        "28" if ecu == "ADU" else "08",
                        3,
                        rec,
                        snap.year,
                        snap.month,
                        snap.day,
                        snap.hour,
                        snap.minute,
                        snap.second,
                        *values.values(),
                    ]
                )
    _write(
        out / f"all-dtc-h-{p.platform}_dtc-h-{p.platform}.csv",
        [
            "X_TRANSACTION_ID",
            "VIN",
            "COPIED_DT_TM",
            "DIAGNOSTICS_ACQUISITION_TM",
            "WARNING_TRIGGER_OCCURRENCE_TM",
            "HOURS",
            "MINUTES",
            "ODO_INFORMATION_KM",
        ],
        head,
    )
    _write(
        out / f"all-dtc-d-{p.platform}_dtc-d-{p.platform}.csv",
        [
            "X_TRANSACTION_ID",
            "VIN",
            "COPIED_DT_TM",
            "STATUS_CODE",
            "ECU_NAME_MKT",
            "DISPLAY_DTC",
            "DISPLAY_STATUS",
            "DTC_STATUS_FLAG",
        ],
        detail,
    )
    _write(
        out / f"all-dtc-ssr-{p.platform}_dtc-ssr-{p.platform}.csv",
        SSR_META + SNAPSHOT_SIGNALS,
        ssr,
    )


def diag_text(
    when: datetime,
    odo: float,
    faults: bool,
    mv: float,
    g: float,
    lpk: float,
    p: Profile = CX5,
) -> str:
    km = odo - p.start_odo
    ecu, code = p.new_fault
    shown = when + timedelta(
        hours=p.diag_offset_hours
    )  # the tool writes its own local time
    fuel = km * lpk / 100
    ignitions = 40 + int(km / 24)
    dtcs = f"ModuleName:{ecu}\n{code}-28\n" if faults else f"ModuleName:{ecu}\n"
    rob = "ModuleName:DCM\nXB2A92:00-28\n" if faults else "ModuleName:DCM\n"
    snapshot = (
        f"""SnapshotData
ModuleName:{ecu}
DTC:{code}-28
RecordNumber:01
APP:12.5 %
ODOMETER:{odo - 3:.1f} km
VSS:48 km/h
VPWR:13.1 V
AMB_TEMP:21 ℃
ECT:88 ℃
ENG_RPM:1900 RPM
POWER_MODE:ON
SHIFT_POS:Drive
"""
        if faults
        else ""
    )
    return f"""Collect Diagnostic Information

Date:{shown:%Y/%m/%d}
Time:{shown:%H:%M:%S}
TimeZone:UTC+{p.diag_offset_hours:02d}00


ODO:{int(odo)}km

Mode 9
ModuleName:ECM
VIN   {p.vin}
CALID   SAMPLECALID000000
CVN   0000000000000000000000000000000000000000
IPT
   (OBDCOND) = 120
   (IGNCNTR) = {ignitions}
   (CATCOMP1) = 150
ECUNAME   ECM-EngineControl
TG/EFN
VOD - Engine Run/Idle Time
   (IGNCNTR_R) = 40
   (IGNCNTR_L) = {ignitions}
   (ERT_R) = 52000 s
   (ERT_L) = {int(km / 55 * 3600 * 1.2)} s
VOD - Distance/Fuel Used
   (DT_R) = 780.0 km
   (DT_L) = {km:.1f} km
   (FC_R) = 53.04 l
   (FC_L) = {fuel:.2f} l
AAF #1 OCC Vehicle Data
   (AAF1_TIME1_R) = 4294967295 s
   (AAF1_TIME1_L) = 120 s
AES ID and Status
   (AESIDx) = 1814
   (AESIDx_Activity_State) = Not Active
   (AESIDx) = 181A
   (AESIDx_Activity_State) = Not Active
Mode 9 Workaround



dtcs
{dtcs}
Rob_dtcs
{rob}
{snapshot}Mode 6
ModuleName:ECM
OBDMID: 1, Test: 80, Min: 0.000, Max: 1.000, Value: 0.000
OBDMID: 2, Test: 3, Min: 300.000 mV, Max: 310.000 mV, Value: {mv:.3f} mV
OBDMID: 21, Test: 82, Min: 0.89 g, Max: 655.35 g, Value: {g:.2f} g
OBDMID: 42, Test: 80, Min: 5 Ohm, Max: 450 Ohm, Value: 100 Ohm
"""


def write_diag(out: Path, car: Car, p: Profile) -> None:
    for when, extra in p.visits:
        # odometer when the report was made: after the last drive that ended before it
        odo = next((o for t, o in reversed(car.events) if t <= when), p.start_odo)
        name = f"all-{p.platform}-diag-tool_{p.platform}-diag-tool_1_{when:%Y%m%d_%H%M%S}.txt"
        (out / name).write_text(diag_text(when, odo, **extra, p=p))


def settings_text(p: Profile) -> str:
    """The demo car's settings file, kept next to its exports: the demo must not depend on (or change) the
    settings in config/models/<id>/, which belong to the real car."""
    lines = [
        f"# Settings of the synthetic {p.id} car (the demo ingests the sample data with this file).",
        f"car_timezone: {p.timezone}",
        "tire_stale_hours: 6",
        f"fuel_currency: {p.fuel_currency}",
        f"tank_litres: {p.tank_l:g}",
    ]
    if p.trip_log_car:  # M80: the odometer as read before the first drive, which the trip logs carry forward
        start = p.start.replace(tzinfo=UTC).astimezone(ZoneInfo(p.timezone))
        lines.append(f'odometer: {{km: {p.start_odo:g}, at: "{start:%Y-%m-%d %H:%M}"}}')
    if p.signal_platform:  # the documented signal values (M72), for the demo only
        lines.append(f"platform: {p.signal_platform}")
    if p.mileage_limit_km:  # a year that starts with the data, so the demo shows a projection against a limit
        lines.append(
            f"mileage: {{limit_km_per_year: {p.mileage_limit_km}, start_date: {p.start.date().isoformat()}}}"
        )
    if len(p.fuel_prices) == 1:
        lines.append(f"fuel_price_per_l: {p.fuel_prices[0][1]}")
    else:
        lines.append("fuel_prices:")
        lines += [
            f"  - {{from: {day.isoformat()}, per_l: {price}}}"
            for day, price in p.fuel_prices
        ]
    return "\n".join(lines) + "\n"


def fuel_log_text(p: Profile, refuels: list[tuple[datetime, float]]) -> str:
    """The demo car's fuel log (what its owner "paid"): a payment for two fill-ups out of three, each a little
    above the estimate (a receipt is never exactly litres x the average price), and one payment on a day with
    no fill-up in the data, which the dashboard must report as unmatched."""
    zone = ZoneInfo(p.timezone)
    lines = [
        f"# What the synthetic {p.id} car's owner paid for fuel (the demo's fuel log, see settings.yaml).",
    ]
    for i, (at, litres) in enumerate(refuels):
        if i % 3 == 2:
            continue  # a fill-up the owner did not note: it stays an estimate
        day = at.replace(tzinfo=UTC).astimezone(zone).date()
        price = (
            [per_l for start, per_l in p.fuel_prices if start <= day]
            or [p.fuel_prices[0][1]]
        )[-1]
        noted = day + timedelta(days=1) if p.late_receipt and i % 3 == 1 else day
        lines.append(
            f"- {{date: {noted.isoformat()}, paid: {litres * price * 1.02:.2f}, litres: {litres:.1f}}}"
        )
    lines.append(
        f"- {{date: {(p.start + timedelta(days=1)).date().isoformat()}, paid: 20.00}}"
    )
    return "\n".join(lines) + "\n"


def service_log_text(p: Profile) -> str:
    """The demo car's service log: two entries its owner "typed", at fixed days after the data starts. The
    diagnostic visits and the oil countdown are left for the dashboard to suggest."""
    first, second = (
        (p.start + timedelta(days=12)).date(),
        (p.start + timedelta(days=40)).date(),
    )
    return (
        f"# What was done to the synthetic {p.id} car (the demo's service log).\n"
        f'- {{date: {first.isoformat()}, kind: tires, note: "Pressures checked and set at the tire shop"}}\n'
        f'- {{date: {second.isoformat()}, kind: software, note: "Infotainment update at the dealer"}}\n'
    )


def generate(out: Path, seed: int | None = None, profile: Profile = CX5) -> None:
    out.mkdir(parents=True, exist_ok=True)
    (out / "settings.yaml").write_text(settings_text(profile))
    rng = random.Random(profile.seed if seed is None else seed)
    car, status = build_drives(rng, profile)
    (out / "fuel_log.yaml").write_text(fuel_log_text(profile, car.refuels))
    (out / "service_log.yaml").write_text(service_log_text(profile))
    if profile.trip_log_car:
        # M80: no Mazda export (a file of an earlier sample is removed), and a trip log of every drive: the
        # distance-since-codes-cleared counter starts at 1,200 km and each drive is a warm-up
        for stale in [*out.glob("*.csv"), *out.glob("*.txt")]:
            stale.unlink()
        counters = [
            (1200 + d.odo_before - profile.start_odo, 40 + i)
            for i, d in enumerate(car.drives)
        ]
        write_trips(
            out,
            car.drives,
            profile.vin,
            profile.timezone,
            profile.obd_gear,
            profile.obd_hybrid,
            profile.obd_fuel_rate,
            profile.obd_engine,
            counters=counters,
        )
        # M81: the OBDLink app's diagnostic reports around a few of those drives
        write_reports(out, car.drives, counters, profile.vin, profile.timezone)
        return
    write_status(out, status, profile)
    write_doors(out, rng, status, profile)
    write_alarms(out, profile)
    write_remote(out, profile)
    write_warnings(out, rng, car, profile)
    write_dtcs(out, rng, car, profile)
    write_diag(out, car, profile)
    write_trips(
        out,
        pick_drives(car.drives),
        profile.vin,
        profile.timezone,
        profile.obd_gear,
        profile.obd_hybrid,
        profile.obd_fuel_rate,
        profile.obd_engine,
    )


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "out", type=Path, help="parent folder: each model goes in <out>/<model>/"
    )
    ap.add_argument(
        "--model", choices=list(PROFILES), help="only this model (default: all)"
    )
    ap.add_argument("--seed", type=int, help="replaces the model's own seed")
    args = ap.parse_args()
    for profile in [PROFILES[args.model]] if args.model else PROFILES.values():
        generate(args.out / profile.id, args.seed, profile)
        print(f"sample data for {profile.id} written to {args.out / profile.id}")


if __name__ == "__main__":
    main()
