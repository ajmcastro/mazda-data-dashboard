"""A car fed by its trip logs (PLAN.md M80): the shared views take two status reports per logged drive, an odometer
anchored by the owner's reading and carried by PID 01.31 across a counter reset, fill-ups from the fuel level read
standing, the distance no log saw, and the two alert rules; a car without the switch is left as it was."""

from datetime import datetime
from pathlib import Path

import duckdb
import pytest

from mazda_dash.alerts import evaluate
from mazda_dash.ingest import ingest
from mazda_dash.ingest.obd_loader import EPOCH_TICKS
from mazda_dash.sample_obd import write_dlg

VIN = "TESTVIN0000000001"
NAMES = {
    "0D": "VehicleSpeed",
    "0C": "EngineRPM",
    "5E": "FuelRate",
    "2F": "FuelLevelInput",
    "31": "DistanceSinceCodesCleared",
    "21": "DistanceTraveledWithMILOn",
}


def drive(
    path: Path,
    start: datetime,
    counter: tuple[float, float],
    level: tuple[float, float],
    mil: float = 0,
):
    """A drive of 40 passes 4 s apart: 2 standing, 36 at 36 km/h, 2 standing; the fuel level read standing before
    and after (and a wrong reading while moving, which must not count), 01.31 from counter[0] to counter[1]."""
    d = start - datetime(1970, 1, 1)
    t0 = EPOCH_TICKS + (d.days * 86400 + d.seconds) * 10_000_000
    data = []
    for i in range(40):
        moving = 2 <= i < 38
        v = 36.0 if moving else 0.0
        t = t0 + i * 40_000_000
        values = {
            "0D": v,
            "0C": 1500.0 if moving else 800.0,
            "5E": 3.6 if moving else 0.6,
            "21": mil,
        }
        values["31"] = counter[0] + (counter[1] - counter[0]) * i / 39
        values["2F"] = level[0] if i < 2 else (level[1] if i >= 38 else 10.0)
        for j, (uid, value) in enumerate(sorted(values.items())):
            data.append((1, uid, i + 1, t + j * 50_000, value))
    end = t0 + 40 * 40_000_000
    write_dlg(
        path,
        {
            "IntEntry": [(1, "Version", 2)],
            "StringEntry": [(1, "Vin", VIN)],
            "EventEntry": [(1, 0, t0), (2, 1, end)],
            "PidDataEntry": data,
            "PidMetadataEntry": [
                (i + 1, 1, u, NAMES[u], "", 0, "") for i, u in enumerate(sorted(NAMES))
            ],
        },
    )


def build(
    tmp_path: Path,
    switch: bool = True,
    anchor: str = 'odometer: {km: 48314, at: "2026-12-01 11:13"}\n',
) -> Path:
    config = tmp_path / "config" / "models" / "mx5"
    (config / "codes").mkdir(parents=True)
    (config / "model.yaml").write_text(
        "id: mx5\nname: Mazda MX-5\n" + ("data_source: trip_logs\n" if switch else "")
    )
    (config / "settings.yaml").write_text(
        "car_timezone: Europe/Lisbon\ntank_litres: 45\n" + anchor
    )
    data = tmp_path / "data"
    # three drives: 1,000 -> 1,001.6 km on the counter; 5 km driven unlogged; a reset (codes cleared) before the third
    drive(data / "a.dlg", datetime(2026, 12, 8, 8, 0), (1000, 1001.6), (40, 37), mil=0)
    drive(
        data / "b.dlg", datetime(2026, 12, 9, 8, 0), (1006.6, 1008.2), (80, 77), mil=2
    )
    drive(data / "c.dlg", datetime(2026, 12, 10, 8, 0), (0, 1.6), (77, 74), mil=0)
    db = tmp_path / "t.duckdb"
    ingest(data, db, config / "codes", config / "settings.yaml")
    return db


def q(db: Path, sql: str):
    con = duckdb.connect(str(db), read_only=True)
    try:
        return con.execute(sql).fetchall()
    finally:
        con.close()


def test_two_status_reports_per_drive_with_an_anchored_odometer(tmp_path):
    db = build(tmp_path)
    rows = q(
        db,
        "SELECT odometer_km, fuel_level_pct, round(trip_km, 2) FROM v_vehicle_status ORDER BY created_at",
    )
    assert len(rows) == 6
    odo = [r[0] for r in rows]
    # the reading, the first drive's 1.6 km, the 5 km no log saw, the second drive, nothing across the reset, the third
    assert odo == pytest.approx(
        [48314, 48315.6, 48320.6, 48322.2, 48322.2, 48323.8], abs=0.05
    )
    # the level read standing, never the reading while moving
    assert [r[1] for r in rows] == [40, 37, 80, 77, 77, 74]
    assert q(db, "SELECT count(*) FROM v_trip_segments") == [
        (3,)
    ]  # one stretch per drive, none between
    assert q(db, "SELECT max(odometer_km) FROM v_odometer_readings") == [(48323.8,)]


def test_a_fill_up_between_two_drives_and_the_distance_no_log_saw(tmp_path):
    db = build(tmp_path)
    fills = q(db, "SELECT level_before, level_after, litres FROM v_refuels")
    assert fills == [(37.0, 80.0, pytest.approx(43 * 45 / 100, abs=0.1))]
    gaps = q(db, "SELECT unlogged_km FROM v_obd_gaps ORDER BY start_utc")
    assert gaps == [
        (None,),
        (pytest.approx(5.0),),
        (None,),
    ]  # none before the first, none across the reset


def test_the_check_engine_light_and_the_cleared_codes_raise_alerts(tmp_path):
    db = build(tmp_path)
    evaluate(db, tmp_path / "config" / "models" / "mx5" / "alerts.yaml")
    rules = sorted(
        r[0]
        for r in q(
            db,
            "SELECT rule FROM alerts WHERE rule IN ('check_engine_distance', 'codes_cleared')",
        )
    )
    assert rules == ["check_engine_distance", "codes_cleared"]


def test_without_the_switch_the_logs_never_feed_the_shared_views(tmp_path):
    db = build(tmp_path, switch=False)
    assert q(db, "SELECT count(*) FROM v_vehicle_status") == [(0,)]
    assert q(db, "SELECT count(*) FROM v_trip_segments") == [(0,)]
    assert q(db, "SELECT count(*) FROM v_obd_trips") == [
        (3,)
    ]  # still on the Trips page


def test_without_an_odometer_reading_there_is_no_odometer(tmp_path):
    db = build(tmp_path, anchor="")
    assert q(db, "SELECT count(*) FROM v_odometer_readings") == [(0,)]
    assert q(db, "SELECT count(*) FROM v_trip_segments") == [
        (3,)
    ]  # distances and fuel still come


def test_the_odometer_setting_is_checked(tmp_path):
    with pytest.raises(ValueError, match="odometer"):
        build(tmp_path, anchor="odometer: 48314\n")
