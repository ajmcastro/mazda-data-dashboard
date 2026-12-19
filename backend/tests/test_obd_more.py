"""More from the trip logs (PLAN.md M78): speed bands, fuel cut, the engine map, the pedal, power, the hybrid
battery's current, the particulate filter, boost, gears estimated from speed and engine speed, and series or
figures left out when a PID never changes. Each from a log made here with known values."""

import math
from datetime import datetime
from pathlib import Path

import duckdb
import pytest
from fastapi.testclient import TestClient

from mazda_dash.api.app import app
from mazda_dash.ingest import ingest
from mazda_dash.ingest.obd_loader import EPOCH_TICKS
from mazda_dash.sample_obd import write_dlg

REPO = Path(__file__).parents[2]
CONFIG = REPO / "config" / "models" / "cx5" / "codes"
VIN = "TESTVIN0000000001"
START = datetime(2026, 12, 8, 8, 0)
NAMES = {
    "0D": "VehicleSpeed",
    "0C": "EngineRPM",
    "04": "EngineLoad",
    "5E": "FuelRate",
    "49": "AcceleratorPedalPositionD",
    "62": "ActualEnginePercentTorque",
    "8E": "EngineFrictionPercentTorque",
    "63": "EngineReferenceTorque",
    "9A.4": "HybridEVBatterySystemCurrent",
    "8B.6": "NormalizedTriggerForDPFRegen",
    "8B.2": "DPFRegenStatus",
    "87.1": "IntakeManifoldAbsolutePressureA",
    "33": "BarometricPressure",
    "A4.1": "TransmissionActualGearStatus",
    "10": "MassAirFlowRate",
    "03": "FuelSystem1Status",
    "adV1": "AdapterVoltage",
    "70.1": "CommandedBoostPressureA",
    "83.1": "NOxSensorConcentrationBank1Sensor1",
    "83.2": "NOxSensorConcentrationBank1Sensor2",
    "5C": "EngineOilTemperature",
}


def make_log(path: Path, frames: list[dict[str, float]]) -> Path:
    """A log with one pass every 4 s; each pass reads the PIDs its dict holds (``adV1`` = the adapter's voltage)."""
    d = START - datetime(1970, 1, 1)
    t0 = EPOCH_TICKS + (d.days * 86400 + d.seconds) * 10_000_000
    data = []
    for i, values in enumerate(frames):
        for j, (uid, value) in enumerate(sorted(values.items())):
            kind = 2 if uid == "adV1" else 1
            data.append((kind, uid, i + 1, t0 + i * 40_000_000 + j * 50_000, value))
    end = t0 + len(frames) * 40_000_000
    uids = sorted({u for f in frames for u in f})
    write_dlg(
        path,
        {
            "IntEntry": [(1, "Version", 2)],
            "StringEntry": [(1, "Vin", VIN)],
            "EventEntry": [(1, 0, t0), (2, 1, end)],
            "PidDataEntry": data,
            "PidMetadataEntry": [
                (i + 1, 2 if u == "adV1" else 1, u, NAMES[u], "", 0, "")
                for i, u in enumerate(uids)
            ],
        },
    )
    return path


def load(tmp_path: Path, frames: list[dict[str, float]]) -> Path:
    data = tmp_path / "data"
    make_log(data / "a.dlg", frames)
    (tmp_path / "settings.yaml").write_text("car_timezone: Europe/Lisbon\n")
    db = tmp_path / "t.duckdb"
    ingest(data, db, CONFIG, tmp_path / "settings.yaml")
    return db


def one(db: Path, sql: str):
    con = duckdb.connect(str(db), read_only=True)
    try:
        cur = con.execute(sql)
        cols = [c[0] for c in cur.description]
        return [dict(zip(cols, r)) for r in cur.fetchall()]
    finally:
        con.close()


def drive(n: int, speed, **extra) -> list[dict[str, float]]:
    """``n`` passes with the speed (a number or a function of the pass) and engine speed 1500 when moving."""
    out = []
    for i in range(n):
        v = speed(i) if callable(speed) else speed
        f = {"0D": float(v), "0C": 1500.0 if v > 0 else 800.0}
        for k, val in extra.items():
            f[k.replace("_", ".")] = float(val(i) if callable(val) else val)
        out.append(f)
    return out


def test_speed_bands_time_distance_and_litres(tmp_path):
    # 10 passes standing, 20 at 45 km/h, 10 at 100 km/h; 3.6 l/h throughout (1 ml per second)
    frames = drive(10, 0, x5E=3.6) + drive(20, 45, x5E=3.6) + drive(10, 100, x5E=3.6)
    frames = [{("5E" if k == "x5E" else k): v for k, v in f.items()} for f in frames]
    db = load(tmp_path, frames)
    bands = {b["band"]: b for b in one(db, "SELECT * FROM v_obd_speed_bands")}
    assert sorted(bands) == [0, 2, 4]
    assert bands[0]["seconds"] == 40 and bands[0]["km"] == 0
    assert bands[2]["seconds"] == 80 and bands[2]["km"] == pytest.approx(1.0)
    assert bands[4]["seconds"] == 36  # the last pass has no next one: no duration
    assert bands[2]["litres"] == pytest.approx(0.08)
    more = one(db, "SELECT * FROM v_obd_trip_more")[0]
    assert more["litres_standing"] == pytest.approx(0.04) and more["litres_moving"] > 0


def test_fuel_cut_while_slowing_down(tmp_path):
    # 60 km/h falling by 4 each pass; the fuel rate is 0 on the first 5 slowing passes, then 1 l/h
    speed = lambda i: max(0, 60 - 4 * i)
    frames = [
        {"0D": float(speed(i)), "0C": 1500.0, "5E": 0.0 if i < 5 else 1.0}
        for i in range(16)
    ]
    db = load(tmp_path, frames)
    more = one(db, "SELECT slowing_s, fuel_cut_s FROM v_obd_trip_more")[0]
    assert more == {
        "slowing_s": 60.0,
        "fuel_cut_s": 20.0,
    }  # 15 slowing passes of 4 s, 5 of them without fuel


def test_fuel_cut_for_a_petrol_car_without_a_fuel_rate_reads_the_fuel_system_status(
    tmp_path,
):
    speed = lambda i: max(0, 40 - 4 * i)
    frames = [
        {"0D": float(speed(i)), "0C": 1500.0, "10": 5.0, "03": 4.0 if i < 3 else 2.0}
        for i in range(11)
    ]
    db = load(tmp_path, frames)
    assert one(db, "SELECT slowing_s, fuel_cut_s FROM v_obd_trip_more")[0] == {
        "slowing_s": 40.0,
        "fuel_cut_s": 12.0,
    }
    # without a fuel rate or a fuel system status nothing can be said
    other = tmp_path / "other"
    other.mkdir()
    db2 = load(other, drive(11, speed))
    assert one(db2, "SELECT fuel_cut_s FROM v_obd_trip_more")[0]["fuel_cut_s"] is None


def test_engine_map_pedal_power_and_hybrid_current(tmp_path):
    # 25 passes at 2000 rpm, load 45 %, pedal 22 %, torque 50 % less 10 % friction of 300 N·m; current +36 A
    frames = [
        {
            "0D": 50.0,
            "0C": 2000.0,
            "04": 45.0,
            "49": 22.0,
            "62": 50.0,
            "8E": 10.0,
            "63": 300.0,
            "9A.4": 36.0 if i < 13 else -18.0,
        }
        for i in range(26)
    ]
    db = load(tmp_path, frames)
    assert one(db, "SELECT rpm_from, load_from, seconds FROM v_obd_engine_map") == [
        {"rpm_from": 2000, "load_from": 40, "seconds": 100.0}
    ]
    assert one(db, "SELECT pedal_from, seconds FROM v_obd_pedal") == [
        {"pedal_from": 20, "seconds": 100.0}
    ]
    more = one(db, "SELECT * FROM v_obd_trip_more")[0]
    assert more["power_max_kw"] == pytest.approx(
        0.4 * 300 * 2000 * 2 * math.pi / 60 / 1000, abs=0.05
    )
    assert more["ah_positive"] == pytest.approx(
        36 * 52 / 3600, abs=0.01
    )  # 13 passes of 4 s
    assert more["ah_negative"] == pytest.approx(
        18 * 48 / 3600, abs=0.01
    )  # 12 with a duration


def test_particulate_filter_and_boost(tmp_path):
    frames = drive(
        20,
        lambda i: 30 + i,
        **{
            "8B_6": lambda i: 91 + i / 10,
            "8B_2": 0,
            "87_1": lambda i: 100 + 5 * i,
            "33": 101,
        },
    )
    db = load(tmp_path, frames)
    more = one(db, "SELECT * FROM v_obd_trip_more")[0]
    assert (more["dpf_start"], more["dpf_end"], more["dpf_regen"]) == (
        91.0,
        92.9,
        False,
    )
    assert more["boost_max_kpa"] == pytest.approx(94.0)


def test_no_boost_for_an_engine_that_only_draws_a_vacuum(tmp_path):
    frames = drive(20, 40, **{"87_1": lambda i: 40 + i, "33": 101})
    db = load(tmp_path, frames)
    assert (
        one(db, "SELECT boost_max_kpa FROM v_obd_trip_more")[0]["boost_max_kpa"] is None
    )


def plateaus(ratios: list[float], passes: int = 30) -> list[dict[str, float]]:
    """Steady driving in each gear: a speed held for ``passes`` passes at that ratio (km/h per 1000 rpm)."""
    frames = []
    for r in ratios:
        v = r * 2.0  # 2000 rpm
        frames += [{"0D": round(v, 1), "0C": 2000.0} for _ in range(passes)]
    return frames


def test_gears_estimated_from_speed_and_engine_speed(tmp_path):
    db = load(tmp_path, plateaus([7.5, 12.4, 18.5, 24.0, 30.0]))
    groups = one(
        db,
        "SELECT k, kmh_per_1000rpm, seconds, clear FROM v_obd_gear_estimate ORDER BY k",
    )
    assert [g["k"] for g in groups] == [1, 2, 3, 4, 5]
    for g, r in zip(groups, [7.5, 12.4, 18.5, 24.0, 30.0], strict=True):
        assert g["kmh_per_1000rpm"] == pytest.approx(r, rel=0.03)
        assert g["clear"]


def test_no_estimate_for_a_car_that_reports_its_gear(tmp_path):
    frames = [{**f, "A4.1": 3.0} for f in plateaus([12.4, 24.0])]
    db = load(tmp_path, frames)
    assert one(db, "SELECT count(*) AS n FROM v_obd_gear_estimate")[0]["n"] == 0


def test_a_constant_pid_is_neither_charted_nor_a_figure(tmp_path, monkeypatch):
    # the adapter's voltage is one fixed value: no start voltage and no chart; the speed moves: charted
    frames = [{**f, "adV1": 12.0} for f in drive(20, lambda i: 10 + i)]
    db = load(tmp_path, frames)
    assert (
        one(db, "SELECT start_voltage_min FROM v_obd_trip_summary")[0][
            "start_voltage_min"
        ]
        is None
    )
    monkeypatch.setenv("MAZDA_DB", str(db))
    client = TestClient(app)
    trip = client.get("/api/obd/trips").json()["trips"][0]
    d = client.get("/api/obd/trip", params={"trip_id": trip["trip_id"]}).json()
    assert [s["pid"] for s in d["series"]] == [
        "01.0D"
    ]  # the engine speed holds 1500 too
    assert set(d) >= {"more", "bands", "engine_map", "pedal", "gear_estimate"}


def series_of(tmp_path, monkeypatch, frames) -> dict[str, list[float]]:
    monkeypatch.setenv("MAZDA_DB", str(load(tmp_path, frames)))
    client = TestClient(app)
    trip = client.get("/api/obd/trips").json()["trips"][0]
    d = client.get("/api/obd/trip", params={"trip_id": trip["trip_id"]}).json()
    return {s["pid"]: [p["value"] for p in s["points"]] for s in d["series"]}


def test_a_nox_sensor_starts_where_it_is_ready(tmp_path, monkeypatch):
    """M84: the zeros before a sensor is ready and its first value (a spike) are left out; a later zero (no fuel
    going in) and a later peak stay. A sensor ready when the log starts loses nothing."""
    first = [0, 0, 0, 1650, 124, 60, 0, 944, 135, 40]
    second = [21, 0, 22, 25, 20, 18, 0, 57, 30, 12]
    frames = [
        {**f, "83.1": float(first[i]), "83.2": float(second[i])}
        for i, f in enumerate(drive(10, lambda i: 10 + i))
    ]
    got = series_of(tmp_path, monkeypatch, frames)
    assert got["01.83.1"] == [124, 60, 0, 944, 135, 40]
    assert got["01.83.2"] == second


def test_a_nox_sensor_that_never_gets_ready_has_no_chart(tmp_path, monkeypatch):
    frames = [{**f, "83.1": 0.0} for f in drive(10, lambda i: 10 + i)]
    assert "01.83.1" not in series_of(tmp_path, monkeypatch, frames)


def test_the_boost_asked_for_is_above_the_outside_pressure(tmp_path, monkeypatch):
    frames = [
        {
            **f,
            "33": 100.0,
            "70.1": 110.0 + 10 * i,
            "87.1": 105.0 + 10 * i,
            "5C": 20.0 + i,
        }
        for i, f in enumerate(drive(5, lambda i: 10 + i))
    ]
    got = series_of(tmp_path, monkeypatch, frames)
    assert got["boost_asked_kpa"] == [10, 20, 30, 40, 50]
    assert got["boost_kpa"] == [5, 15, 25, 35, 45]
    assert got["01.5C"] == [20, 21, 22, 23, 24]


def test_the_diesel_sample_has_every_line_of_the_shared_charts(tmp_path, monkeypatch):
    """The demo, and so the phone's contract, covers M84: each new series moves in the CX-60's sample drives."""
    root = REPO / "sample_data" / "cx60"
    db = tmp_path / "cx60.duckdb"
    codes = REPO / "config" / "models" / "cx60" / "codes"
    ingest(root, db, codes, root / "settings.yaml")
    monkeypatch.setenv("MAZDA_DB", str(db))
    client = TestClient(app)
    for trip in client.get("/api/obd/trips").json()["trips"]:
        d = client.get("/api/obd/trip", params={"trip_id": trip["trip_id"]}).json()
        got = {s["pid"]: [p["value"] for p in s["points"]] for s in d["series"]}
        assert set(got) >= {
            "01.05", "01.5C", "boost_asked_kpa", "boost_kpa", "01.46", "01.0F", "01.77.1",
            "01.78.1", "01.78.2", "01.78.3", "01.78.4", "01.83.1", "01.83.2", "01.69.1", "01.69.2",
        }  # fmt: skip
        assert max(got["01.83.1"]) < 1650 and got["01.83.1"][0] > 0
