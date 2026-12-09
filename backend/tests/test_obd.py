"""Trip logs of an OBD adapter (PLAN.md M74): loading the OBDLink app's .dlg files, the trip figures, the
match to Mazda's stretches, the routes, the import, the pack and the audit."""

import shutil
import sqlite3
import zipfile
from datetime import datetime, timedelta
from pathlib import Path

import duckdb
import pytest
from fastapi.testclient import TestClient

from mazda_dash.api.app import app
from mazda_dash.audit import audit, collect_tokens
from mazda_dash.importer import ImportRefused, import_upload, kind_of
from mazda_dash.ingest import distinct_vins, find_files, ingest
from mazda_dash.ingest.obd_loader import EPOCH_TICKS, read_dlg
from mazda_dash.ingest.schema import init_schema
from mazda_dash.model import build_model
from mazda_dash.models import load_registry
from mazda_dash.pack import build_pack
from mazda_dash.sample import CX5, generate
from mazda_dash.sample_obd import write_dlg

REPO = Path(__file__).parents[2]
CONFIG = REPO / "config" / "models" / "cx5" / "codes"
VIN = "TESTVIN0000000001"
OTHER_VIN = "TESTVIN0000000002"


def ticks(local: datetime) -> int:
    d = local - datetime(1970, 1, 1)
    return EPOCH_TICKS + (d.days * 86400 + d.seconds) * 10_000_000


def make_dlg(
    path: Path,
    start: datetime,
    seconds: int = 1000,
    vin: str = VIN,
    fuel_rate: float = 3.6,
    coolant: tuple[float, float] = (60.0, 85.0),
    odometer: tuple[float, float] | None = (1000.0, 1010.0),
) -> Path:
    """A small trip log: every 4 s the speed, engine speed, fuel rate and a constant fuel trim; every 40 s the
    coolant and the odometer; and, to be left out, GPS, the accelerometer and a "supported" bit mask."""
    t0 = ticks(start)
    meta = [
        (1, 1, "0D", "VehicleSpeed", "", 0, "km/h"),
        (2, 1, "0C", "EngineRPM", "", 0, "RPM"),
        (3, 1, "5E", "FuelRate", "", 0, "l/hr"),
        (4, 1, "07", "LongTermFuelTrimBank1", "", 0, "%"),
        (5, 1, "05", "EngineCoolantTemp", "", 0, "°C"),
        (6, 1, "A6", "VehicleOdometerReading", "", 0, "km"),
        (7, 1, "65", "AuxiliaryInputsOutputsSupported", "", 0, ""),
        (8, 2, "ad1", "AdapterVoltage", "", 0, "V"),
        (9, 10, "lat1", "Latitude", "", 0, "deg"),
        (10, 12, "ax1", "AccelerationX", "", 0, "m/s²"),
        (11, 13, "td1", "Trip Distance", "", 0, "km"),
        (12, 13, "tf1", "Trip Fuel", "", 0, "l"),
    ]
    data = []
    frames = seconds // 4
    for f in range(frames + 1):
        t = t0 + f * 4 * 10_000_000
        speed = 0.0 if f < 5 else 36.0
        data += [
            (1, "0D", f + 1, t, speed),
            (1, "0C", f + 1, t + 1, 800.0 if speed == 0 else 1800.0),
            (1, "5E", f + 1, t + 2, fuel_rate),
            (1, "07", f + 1, t + 3, 4.0),
            (1, "65", f + 1, t + 4, 16.0),
            (2, "ad1", f + 1, t + 5, 10.4 if f == 1 else 14.0),
            (10, "lat1", f + 1, t + 6, 41.1 + f / 1e5),
            (12, "ax1", f + 1, t + 7, 0.1),
        ]
        if f % 10 == 0:
            share = f / frames
            data.append(
                (1, "05", f + 1, t + 8, coolant[0] + (coolant[1] - coolant[0]) * share)
            )
            if odometer:
                data.append(
                    (
                        1,
                        "A6",
                        f + 1,
                        t + 9,
                        odometer[0] + (odometer[1] - odometer[0]) * share,
                    )
                )
    end = t0 + seconds * 10_000_000
    data += [(13, "td1", frames + 2, end, 9.9), (13, "tf1", frames + 2, end, 0.95)]
    write_dlg(
        path,
        {
            "IntEntry": [(1, "Version", 2)],
            "StringEntry": [(1, "Vin", vin)],
            "EventEntry": [(1, 0, t0), (2, 1, end)],
            "PidDataEntry": data,
            "PidMetadataEntry": meta,
        },
    )
    return path


def db_with(
    tmp_path: Path, data: Path, settings: str = "car_timezone: Europe/Berlin\n"
) -> Path:
    (tmp_path / "settings.yaml").write_text(settings)
    db = tmp_path / "t.duckdb"
    ingest(data, db, CONFIG, tmp_path / "settings.yaml")
    return db


def q(db: Path, sql: str, params=None):
    con = duckdb.connect(str(db), read_only=True)
    try:
        return con.execute(sql, params or []).fetchall()
    finally:
        con.close()


def test_reading_leaves_out_gps_the_accelerometer_and_bit_masks(tmp_path):
    trip = read_dlg(make_dlg(tmp_path / "a.dlg", datetime(2026, 7, 1, 8, 0)))
    pids = {pid for pid, *_ in trip.readings}
    assert pids == {
        "01.0D",
        "01.0C",
        "01.5E",
        "01.07",
        "01.05",
        "01.A6",
        "adapter_voltage",
    }
    assert trip.vin == VIN and trip.started_local == datetime(2026, 7, 1, 8, 0)
    assert trip.ended_local == datetime(2026, 7, 1, 8, 16, 40)
    assert (trip.app_km, trip.app_fuel_l) == (9.9, 0.95)
    # a value that never changes is kept at every reading (its times matter)
    assert len([r for r in trip.readings if r[0] == "01.07"]) == 251
    assert trip.signals["01.0C"] == ("EngineRPM", "RPM")


def test_a_file_that_is_not_a_trip_log_is_refused(tmp_path):
    bad = tmp_path / "x.dlg"
    bad.write_bytes(b"not sqlite at all")
    with pytest.raises(ValueError, match="not an OBDLink trip log"):
        read_dlg(bad)


def test_logs_are_found_in_any_folder_and_never_loaded_twice(tmp_path):
    data = tmp_path / "data"
    first = make_dlg(
        data / "obd_exports" / "2026-07-01 080000.dlg", datetime(2026, 7, 1, 8, 0)
    )
    assert [(k, p.name) for k, p in find_files(data)] == [
        ("obd", "2026-07-01 080000.dlg")
    ]
    # the same drive exported again under another name
    shutil.copyfile(first, data / "copy of the same drive.dlg")
    db = db_with(tmp_path, data)
    assert q(db, "SELECT count(*) FROM obd_trips") == [(1,)]
    n = q(db, "SELECT count(*) FROM obd_readings")[0][0]
    ingest(data, db, CONFIG, tmp_path / "settings.yaml")  # and the whole folder again
    assert q(db, "SELECT count(*) FROM obd_trips") == [(1,)]
    assert q(db, "SELECT count(*) FROM obd_readings") == [(n,)]
    # nothing of the phone's position or motion is stored, and the readings are named by PID
    assert q(
        db,
        "SELECT count(*) FROM obd_readings WHERE value BETWEEN 41 AND 42 AND pid <> '01.05'",
    ) == [(0,)]
    assert q(db, "SELECT DISTINCT pid FROM obd_readings ORDER BY 1")[0] == ("01.05",)
    assert distinct_vins(db) == [VIN]


def test_the_local_time_becomes_utc_with_the_cars_zone(tmp_path):
    data = tmp_path / "data"
    make_dlg(data / "summer.dlg", datetime(2026, 7, 1, 8, 0))
    make_dlg(data / "winter.dlg", datetime(2026, 12, 1, 8, 0))
    db = db_with(tmp_path, data)  # Berlin: UTC+2 in July, UTC+1 in December
    assert q(db, "SELECT start_utc, end_utc FROM v_obd_trips ORDER BY 1") == [
        (datetime(2026, 7, 1, 6, 0), datetime(2026, 7, 1, 6, 16, 40)),
        (datetime(2026, 12, 1, 7, 0), datetime(2026, 12, 1, 7, 16, 40)),
    ]


def test_the_figures_of_a_drive(tmp_path):
    data = tmp_path / "data"
    make_dlg(data / "a.dlg", datetime(2026, 7, 1, 8, 0))
    db = db_with(tmp_path, data)
    con = duckdb.connect(str(db), read_only=True)
    cur = con.execute("SELECT * FROM v_obd_trip_summary")
    row = dict(zip([d[0] for d in cur.description], cur.fetchone(), strict=True))
    con.close()
    # 3.6 l/h for 1000 s
    assert row["litres"] == pytest.approx(1.0, abs=0.001)
    assert (row["km"], row["km_from"], row["l_per_100km"]) == (10.0, "odometer", 10.0)
    assert (
        row["idle_s"] == 20 and row["engine_off_s"] is None
    )  # five passes standing, engine running
    # the coolant climbs from 60 to 85 over the drive: 80 is first read at 800 s (reads every 40 s)
    assert (row["coolant_start_c"], row["coolant_end_c"], row["warm_after_s"]) == (
        60,
        85,
        800,
    )
    assert row["start_voltage_min"] == 10.4 and row["ltft_median"] == 4.0
    assert row["hybrid_soc_start"] is None  # this car sends no hybrid battery PID
    assert (row["app_km"], row["app_fuel_l"]) == (9.9, 0.95)


def test_a_drive_that_starts_warm_or_never_warms_up_has_no_warm_up_time(tmp_path):
    data = tmp_path / "data"
    make_dlg(data / "warm.dlg", datetime(2026, 7, 1, 8, 0), coolant=(85.0, 90.0))
    make_dlg(data / "cold.dlg", datetime(2026, 7, 2, 8, 0), coolant=(10.0, 40.0))
    db = db_with(tmp_path, data)
    assert q(
        db,
        "SELECT coolant_start_c, warm_after_s FROM v_obd_trip_summary ORDER BY start_utc",
    ) == [
        (85, None),
        (10, None),
    ]


def test_without_an_odometer_the_distance_comes_from_the_speed(tmp_path):
    data = tmp_path / "data"
    make_dlg(data / "a.dlg", datetime(2026, 7, 1, 8, 0), odometer=None)
    db = db_with(tmp_path, data)
    km, source = q(db, "SELECT km, km_from FROM v_obd_trip_summary")[0]
    assert source == "speed" and km == pytest.approx(36 * 980 / 3600, abs=0.05)


@pytest.fixture(scope="module")
def sample(tmp_path_factory):
    """The CX-5 sample (whose trip logs fall inside stretches) plus one drive a day after its data."""
    root = tmp_path_factory.mktemp("obd")
    generate(root / "data")
    make_dlg(root / "data" / "after.dlg", datetime(2026, 7, 2, 9, 0), vin=CX5.vin)
    db = root / "s.duckdb"
    ingest(root / "data", db, CONFIG, root / "data" / "settings.yaml")
    mp = pytest.MonkeyPatch()
    mp.setenv("MAZDA_DB", str(db))
    yield TestClient(app), db
    mp.undo()


def test_each_drive_is_matched_to_the_stretch_around_it(sample):
    _, db = sample
    rows = q(
        db,
        "SELECT t.start_utc, t.end_utc, s.start_at, s.end_at, x.stretch_trips FROM v_obd_trips t "
        "LEFT JOIN v_obd_trip_stretch x ON x.trip_id = t.trip_id "
        "LEFT JOIN v_trip_segments s ON s.start_at = x.stretch_start ORDER BY 1",
    )
    matched, unmatched = rows[:2], rows[2]
    for start, end, s_start, s_end, trips in matched:
        assert s_start <= start and s_end >= end and trips == 1
    assert unmatched[2] is None  # after the data: no stretch, still listed


def test_the_trips_route_lists_every_drive_and_mazdas_totals_do_not_change(
    sample, tmp_path
):
    client, _ = sample
    trips = client.get("/api/obd/trips").json()["trips"]
    assert [t["local"] for t in trips] == [
        "2026-07-02 09:00",
        "2026-06-30 18:43",
        "2026-06-30 08:06",
    ]
    assert trips[0]["stretch_km"] is None and trips[1]["stretch_km"] > 0
    # not a period: a drive after the period is still listed
    assert client.get(
        "/api/obd/trips", params={"from": "2026-06-01", "to": "2026-06-30"}
    ).json() == {"trips": trips}
    # Mazda's figures are what they were without any trip log
    plain = tmp_path / "plain"
    generate(plain)
    for p in plain.glob("*.dlg"):
        p.unlink()
    ingest(plain, tmp_path / "p.duckdb", CONFIG, plain / "settings.yaml")
    with_logs = client.get("/api/overview").json()
    mp = pytest.MonkeyPatch()
    mp.setenv("MAZDA_DB", str(tmp_path / "p.duckdb"))
    try:
        assert client.get("/api/overview").json() == with_logs
        assert client.get("/api/trends/monthly").json()
    finally:
        mp.undo()


def test_one_drive_with_its_charts_gears_and_pids(sample):
    client, _ = sample
    trip = client.get("/api/obd/trips").json()["trips"][1]
    d = client.get("/api/obd/trip", params={"trip_id": trip["trip_id"]}).json()
    assert d["trip"] == trip
    assert (
        [s["pid"] for s in d["series"]]
        == [
            "01.0D",
            "01.0C",
            "01.49",
            "01.05",
            "01.04",
            "power_kw",
            "01.0F",
            "01.0E",
            "01.5E",
            "01.06",
            "01.5B",
            "01.9A.4",
            "01.42",
            "adapter_voltage",
            "01.3C",
        ]
    )  # M78: the sample CX-5 is a petrol mild hybrid; its fixed long-term fuel trim is not charted
    assert d["gears"] and all(g["gear"] > 0 and g["seconds"] > 0 for g in d["gears"])
    assert {p["pid"] for p in d["pids"]} >= {"01.0D", "01.A6", "01.07"}
    assert client.get("/api/obd/trip", params={"trip_id": "nope"}).status_code == 404
    assert client.get("/api/obd/trip").status_code == 422


def test_the_day_page_and_data_health_list_the_logs(sample):
    client, _ = sample
    day = client.get("/api/day", params={"date": "2026-06-30"}).json()
    logged = [e for e in day["entries"] if e["kind"] == "obd_trip"]
    assert [e["local"] for e in logged] == ["2026-06-30 08:06", "2026-06-30 18:43"]
    assert all(e["litres"] > 0 and e["ref"] for e in logged)
    health = client.get("/api/data/health").json()
    obd = next(k for k in health["kinds"] if k["kind"] == "obd")
    assert obd["records"] == 3
    assert {p["pid"]: p["trips"] for p in health["obd_pids"]}["01.0D"] == 3
    june = client.get(
        "/api/data/health", params={"from": "2026-06-01", "to": "2026-06-30"}
    ).json()
    assert next(k for k in june["kinds"] if k["kind"] == "obd")["records"] == 2


def test_the_pack_carries_the_logs_and_no_position(sample, tmp_path):
    _, db = sample
    manifest = build_pack(db, tmp_path / "s.cx5pack")
    assert manifest["tables"]["obd_trips"]["rows"] == 3
    assert manifest["tables"]["obd_readings"]["rows"] > 1000
    with zipfile.ZipFile(tmp_path / "s.cx5pack") as z:
        names = z.namelist()
    assert "tables/obd_pids.parquet" in names


def test_views_build_on_a_database_made_before_trip_logs(tmp_path):
    db = tmp_path / "old.duckdb"
    con = duckdb.connect(str(db))
    init_schema(con)
    for t in ("obd_trips", "obd_readings", "obd_pids"):
        con.execute(f"DROP TABLE {t}")
    build_model(con, CONFIG)  # `make model` after pulling M74
    assert con.execute("SELECT count(*) FROM v_obd_trip_summary").fetchone() == (0,)
    con.close()


def test_the_import_takes_a_trip_log_and_refuses_another_cars(tmp_path, monkeypatch):
    root = tmp_path / "root"
    shutil.copytree(REPO / "config", root / "config")
    monkeypatch.setenv("MAZDA_ROOT", str(root))
    model = load_registry(root).get("cx5")
    assert kind_of("2026-12-07 152802.dlg") == "obd" and kind_of("x.dlg.txt") is None
    log = make_dlg(tmp_path / "2026-07-01 080000.dlg", datetime(2026, 7, 1, 8, 0))
    summary = import_upload(model, log.name, log.read_bytes())
    assert [f["status"] for f in summary["files"]] == ["added"]
    assert [k["kind"] for k in summary["rows_new"]] == ["obd"]
    other = make_dlg(tmp_path / "other.dlg", datetime(2026, 7, 2, 8, 0), vin=OTHER_VIN)
    with pytest.raises(ImportRefused, match="another car"):
        import_upload(model, other.name, other.read_bytes())
    with pytest.raises(ImportRefused, match="not a trip log"):
        import_upload(model, "broken.dlg", b"nope")


def test_the_audit_reads_a_vin_from_a_trip_log_and_refuses_publishing_one(tmp_path):
    data = tmp_path / "data"
    secret = "ZZZREALVIN0000077"
    make_dlg(data / "cx5" / "obd" / "a.dlg", datetime(2026, 7, 1, 8, 0), vin=secret)
    assert secret in collect_tokens(data, [])
    repo = tmp_path / "repo"
    (repo / "sample_data" / "cx5").mkdir(parents=True)
    make_dlg(repo / "trip.dlg", datetime(2026, 7, 1, 8, 0), vin=CX5.vin)
    make_dlg(
        repo / "sample_data" / "cx5" / "s.dlg", datetime(2026, 7, 1, 8, 0), vin=CX5.vin
    )
    import subprocess

    subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
    report = audit(data, repo)
    assert report.bad_files == ["trip.dlg"]
    # the sample's log has a GPS row (make_dlg writes one): positions never belong in sample_data
    assert report.sample_tokens == ["GPS positions in sample_data/cx5/s.dlg"]


def test_the_committed_sample_logs_have_no_position():
    logs = sorted((REPO / "sample_data").rglob("*.dlg"))
    assert (
        len(logs) == 4 + 240
    )  # two per Mazda-fed sample car, every drive of the MX-5 (M80)
    for log in logs:
        con = sqlite3.connect(f"{log.resolve().as_uri()}?mode=ro", uri=True)
        assert con.execute(
            "SELECT count(*) FROM PidDataEntry WHERE PidType IN (10, 12)"
        ).fetchone() == (0,)
        con.close()


def test_a_log_made_a_minute_later_is_another_drive(tmp_path):
    data = tmp_path / "data"
    start = datetime(2026, 7, 1, 8, 0)
    make_dlg(data / "a.dlg", start)
    make_dlg(data / "b.dlg", start + timedelta(minutes=1))
    db = db_with(tmp_path, data)
    assert q(db, "SELECT count(*) FROM obd_trips") == [(2,)]


def test_a_car_known_only_from_its_trip_logs(tmp_path, monkeypatch):
    """M75: a model with trip logs and no Mazda export says so on /api/models (no first day, trip_logs), and its
    "All cars" card holds the logs' figures only; a car with Mazda data keeps its card and gains the logs'."""
    root = tmp_path / "root"
    (root / "config" / "models").mkdir(parents=True)
    (root / "config" / "models.yaml").write_text("models: [cx5, mx5]\n")
    for i, extra in (("cx5", "default: true\n"), ("mx5", "")):
        d = root / "config" / "models" / i
        d.mkdir()
        (d / "model.yaml").write_text(f"id: {i}\nname: Mazda {i.upper()}\n{extra}")
        (d / "settings.yaml").write_text("car_timezone: Europe/Lisbon\n")
    generate(root / "data" / "cx5")
    make_dlg(root / "data" / "mx5" / "obd" / "a.dlg", datetime(2026, 12, 8, 8, 15))
    make_dlg(
        root / "data" / "mx5" / "obd" / "b.dlg",
        datetime(2026, 12, 8, 18, 0),
        fuel_rate=1.8,
    )
    for m in load_registry(root).models:
        ingest(m.data_dir, m.db_path, m.codes_dir, m.settings_path)
    monkeypatch.setenv("MAZDA_ROOT", str(root))
    monkeypatch.delenv("MAZDA_DB", raising=False)
    client = TestClient(app)
    models = {m["id"]: m for m in client.get("/api/models").json()}
    assert models["mx5"]["has_data"] and models["mx5"]["trip_logs"]
    assert models["mx5"]["first_day"] is None and models["mx5"]["last_day"] is None
    assert models["cx5"]["first_day"] and models["cx5"]["trip_logs"]
    card = client.get("/api/garage", params={"model": "mx5"}).json()
    assert card["has_data"] is False and card["vin"] == VIN
    assert card["trips"] == 2 and card["trips_km"] == 20.0
    assert card["last_trip_local"] == "2026-12-08 18:00"
    litres = q(
        load_registry(root).get("mx5").db_path,
        "SELECT sum(litres) FROM v_obd_trip_summary",
    )[0][0]
    assert card["trips_litres"] == round(litres, 2) and card["odometer_km"] is None
    # the trips route still lists them; the Mazda routes answer empty rather than fail
    assert (
        len(client.get("/api/obd/trips", params={"model": "mx5"}).json()["trips"]) == 2
    )
    assert client.get("/api/overview", params={"model": "mx5"}).status_code == 200
    # a car with Mazda data: its card is Mazda's, the logs' figures apart
    cx5 = client.get("/api/garage").json()
    assert cx5["has_data"] and cx5["trips"] == 2 and cx5["vin"] == CX5.vin
    assert cx5["km_last_30_days"] > 0


def test_a_logs_only_card_leaves_out_litres_when_a_drive_has_none(
    tmp_path, monkeypatch
):
    data = tmp_path / "data"
    make_dlg(data / "a.dlg", datetime(2026, 12, 8, 8, 15))
    db = db_with(tmp_path, data, "car_timezone: Europe/Lisbon\n")
    con = duckdb.connect(str(db))
    con.execute("DELETE FROM obd_readings WHERE pid = '01.5E'")
    con.close()
    monkeypatch.setenv("MAZDA_DB", str(db))
    card = TestClient(app).get("/api/garage").json()
    assert (
        card["trips"] == 1 and card["trips_litres"] is None and card["trips_km"] == 10.0
    )


def test_litres_from_the_air_flow_when_a_car_sends_no_fuel_rate(tmp_path):
    """M76: the MX-5 sends no fuel rate (01.5E); its litres come from the mass air flow (01.10) at the commanded
    equivalence ratio (01.44), at 14.7:1 and 745 g/l, and say how they were found."""
    data = tmp_path / "data"
    make_dlg(data / "a.dlg", datetime(2026, 12, 8, 8, 15))
    db = db_with(tmp_path, data, "car_timezone: Europe/Lisbon\n")
    by_rate = q(db, "SELECT litres, fuel_from FROM v_obd_trip_summary")[0]
    assert by_rate[1] == "fuel_rate"
    con = duckdb.connect(str(db))
    # the same fuel as air: g/s of air = l/h of fuel x 14.7 x 745 / 3600
    con.execute(
        "UPDATE obd_readings SET pid = '01.10', value = value * 14.7 * 745 / 3600 WHERE pid = '01.5E'"
    )
    con.close()
    litres, source = q(db, "SELECT litres, fuel_from FROM v_obd_trip_summary")[0]
    assert source == "air_flow" and litres == pytest.approx(by_rate[0], abs=0.002)
    # a richer or leaner mixture: at an equivalence ratio of 2 half the fuel burns for the same air
    con = duckdb.connect(str(db))
    con.execute(
        "INSERT INTO obd_readings SELECT trip_id, '01.44', frame, t_s - 0.5, 2.0 FROM obd_readings "
        "WHERE pid = '01.10'"
    )
    con.close()
    assert q(db, "SELECT litres FROM v_obd_trip_summary")[0][0] == pytest.approx(
        by_rate[0] / 2, abs=0.002
    )
