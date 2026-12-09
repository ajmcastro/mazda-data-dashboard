"""A drive's map on the Mac (PLAN.md M79): the GPS of a trip log read on demand and never stored, the privacy zone,
the accuracy filter, finding a moved file, the offline map file served in ranges, and the audit refusing a map file.
Every position here is made up (at sea, 10°N 20°W) and written only into temporary folders."""

import math
import shutil
import subprocess
from datetime import datetime
from pathlib import Path

import duckdb
import pytest
from fastapi.testclient import TestClient

from mazda_dash.api.app import app
from mazda_dash.audit import audit
from mazda_dash.ingest import ingest
from mazda_dash.ingest.obd_loader import EPOCH_TICKS
from mazda_dash.models import load_registry
from mazda_dash.route import Fix, find_log, metres, read_fixes, without_ends
from mazda_dash.sample_obd import write_dlg

VIN = "TESTVIN0000000001"
START = datetime(2026, 12, 8, 8, 0)
LAT, LON = 10.0, -20.0
STEP_M = 20.0  # metres east between two fixes
DEG_LON = STEP_M / (111_320 * math.cos(math.radians(LAT)))


def gps_log(path: Path, fixes: int = 30, bad: dict[int, tuple] | None = None) -> Path:
    """A drive of ``fixes`` GPS fixes 4 s apart, 20 m east each, with the speed and engine speed of each pass.
    ``bad`` replaces fix i's (lat, lon, accuracy)."""
    d = START - datetime(1970, 1, 1)
    t0 = EPOCH_TICKS + (d.days * 86400 + d.seconds) * 10_000_000
    data = []
    for i in range(fixes):
        t = t0 + i * 40_000_000
        lat, lon, acc = (bad or {}).get(i, (LAT, LON + i * DEG_LON, 5.0))
        data += [
            (1, "0D", i + 1, t, 18.0),
            (1, "0C", i + 1, t + 1, 1500.0),
            (10, "lat1", i + 1, t + 2, lat),
            (10, "lon1", i + 1, t + 3, lon),
            (10, "acc1", i + 1, t + 4, acc),
        ]
    end = t0 + fixes * 40_000_000
    write_dlg(
        path,
        {
            "IntEntry": [(1, "Version", 2)],
            "StringEntry": [(1, "Vin", VIN)],
            "EventEntry": [(1, 0, t0), (2, 1, end)],
            "PidDataEntry": data,
            "PidMetadataEntry": [
                (1, 1, "0D", "VehicleSpeed", "", 0, "km/h"),
                (2, 1, "0C", "EngineRPM", "", 0, "RPM"),
                (3, 10, "lat1", "Latitude", "", 0, "deg"),
                (4, 10, "lon1", "Longitude", "", 0, "deg"),
                (5, 10, "acc1", "Horz Accuracy", "", 0, "m"),
            ],
        },
    )
    return path


@pytest.fixture
def root(tmp_path, monkeypatch):
    """A repository root with one model, its settings and a drive with positions."""
    root = tmp_path / "root"
    (root / "config" / "models" / "mx5").mkdir(parents=True)
    (root / "config" / "models.yaml").write_text("models: [mx5]\n")
    (root / "config" / "models" / "mx5" / "model.yaml").write_text(
        "id: mx5\nname: Mazda MX-5\ndefault: true\n"
    )
    (root / "config" / "models" / "mx5" / "settings.yaml").write_text(
        "car_timezone: Europe/Lisbon\nroute_privacy_m: 30\n"
    )
    gps_log(root / "data" / "mx5" / "obd_exports" / "2026-12-08 080000.dlg")
    model = load_registry(root).get("mx5")
    ingest(model.data_dir, model.db_path, model.codes_dir, model.settings_path)
    monkeypatch.setenv("MAZDA_ROOT", str(root))
    monkeypatch.delenv("MAZDA_DB", raising=False)
    return root


def trip_id(client) -> str:
    return client.get("/api/obd/trips").json()["trips"][0]["trip_id"]


def test_the_positions_are_never_stored(root):
    db = load_registry(root).get("mx5").db_path
    con = duckdb.connect(str(db), read_only=True)
    try:
        pids = {
            r[0]
            for r in con.execute("SELECT DISTINCT pid FROM obd_readings").fetchall()
        }
        tables = [
            r[0]
            for r in con.execute("SELECT table_name FROM duckdb_tables()").fetchall()
        ]
    finally:
        con.close()
    assert pids == {"01.0D", "01.0C"}  # no latitude, longitude or accuracy
    assert not any("route" in t or "position" in t for t in tables)


def test_the_route_leaves_out_the_ends_of_the_drive(root):
    client = TestClient(app)
    r = client.get("/api/obd/route", params={"trip_id": trip_id(client)})
    assert r.status_code == 200
    route = r.json()
    assert route["privacy_m"] == 30 and route["max_accuracy_m"] == 50
    assert route["route_m"] == pytest.approx(29 * STEP_M, rel=3e-3)
    # 20 m between fixes: the fixes under 30 m from either end are left out (two at each end)
    assert len(route["points"]) == 30 - 4
    first = route["points"][0]
    assert first["t_s"] == 8.0 and first["lat"] == LAT and first["accuracy_m"] == 5.0
    assert [p["t_s"] for p in route["points"]] == sorted(
        p["t_s"] for p in route["points"]
    )


def test_the_privacy_zone_comes_from_the_settings_and_defaults_to_10_m(root):
    settings = root / "config" / "models" / "mx5" / "settings.yaml"
    settings.write_text("car_timezone: Europe/Lisbon\n")
    model = load_registry(root).get("mx5")
    ingest(model.data_dir, model.db_path, model.codes_dir, model.settings_path)
    client = TestClient(app)
    route = client.get("/api/obd/route", params={"trip_id": trip_id(client)}).json()
    assert route["privacy_m"] == 10 and len(route["points"]) == 30 - 2
    settings.write_text("car_timezone: Europe/Lisbon\nroute_privacy_m: 0\n")
    ingest(model.data_dir, model.db_path, model.codes_dir, model.settings_path)
    assert (
        len(
            client.get("/api/obd/route", params={"trip_id": trip_id(client)}).json()[
                "points"
            ]
        )
        == 30
    )
    settings.write_text("car_timezone: Europe/Lisbon\nroute_privacy_m: -5\n")
    with pytest.raises(ValueError, match="route_privacy_m"):
        ingest(model.data_dir, model.db_path, model.codes_dir, model.settings_path)


def test_inaccurate_and_empty_fixes_are_left_out(tmp_path):
    log = gps_log(tmp_path / "a.dlg", 10, bad={3: (LAT, LON, 80.0), 5: (0.0, 0.0, 5.0)})
    fixes = read_fixes(log)
    assert len(fixes) == 8
    assert all(f.accuracy_m <= 50 for f in fixes) and all(f.lat != 0 for f in fixes)


def test_a_moved_or_renamed_log_is_still_found_and_a_missing_one_answers_404(root):
    client = TestClient(app)
    tid = trip_id(client)
    data = root / "data" / "mx5"
    moved = data / "archive" / "renamed.dlg"
    moved.parent.mkdir()
    shutil.move(data / "obd_exports" / "2026-12-08 080000.dlg", moved)
    assert find_log(data, tid, "2026-12-08 080000.dlg") == moved
    assert client.get("/api/obd/route", params={"trip_id": tid}).status_code == 200
    moved.unlink()
    r = client.get("/api/obd/route", params={"trip_id": tid})
    assert r.status_code == 404 and "data folder" in r.json()["detail"]
    assert client.get("/api/obd/route", params={"trip_id": "nope"}).status_code == 404


def test_the_ends_and_the_distance():
    a = Fix(0, LAT, LON, 5.0)
    b = Fix(4, LAT, LON + DEG_LON, 5.0)
    assert metres(a, b) == pytest.approx(STEP_M, rel=3e-3)
    assert without_ends([], 10) == ([], 0.0)
    kept, total = without_ends([a, b], 0)
    assert kept == [a, b] and total == pytest.approx(STEP_M, rel=3e-3)
    assert (
        without_ends([a, b], 15)[0] == []
    )  # a drive shorter than both ends has nothing to draw


def test_the_offline_map_file_is_served_in_ranges(root):
    client = TestClient(app)
    r = client.get("/api/map/tiles")
    assert r.status_code == 404 and "make map-download" in r.json()["detail"]
    (root / "maps").mkdir()
    (root / "maps" / "portugal.pmtiles").write_bytes(bytes(range(256)) * 4)
    r = client.get("/api/map/tiles", headers={"Range": "bytes=10-19"})
    assert r.status_code == 206 and r.content == bytes(range(10, 20))
    assert client.get("/api/map/tiles").content[:3] == bytes([0, 1, 2])


def test_the_audit_refuses_a_map_file_and_the_maps_folder(tmp_path):
    repo = tmp_path / "repo"
    (repo / "maps").mkdir(parents=True)
    (repo / "maps" / "portugal.pmtiles").write_bytes(b"x")
    (repo / "elsewhere.pmtiles").write_bytes(b"x")
    subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
    report = audit(tmp_path / "data", repo)
    assert sorted(report.bad_files) == ["elsewhere.pmtiles", "maps/portugal.pmtiles"]


def test_the_label_fonts_are_served_from_the_mac(root):
    client = TestClient(app)
    url = "/api/map/fonts/Noto Sans Regular/0-255.pbf"
    r = client.get(url)
    assert r.status_code == 404 and "make map-fonts" in r.json()["detail"]
    fonts = root / "maps" / "fonts" / "Noto Sans Regular"
    fonts.mkdir(parents=True)
    (fonts / "0-255.pbf").write_bytes(b"glyphs")
    assert client.get(url).content == b"glyphs"
    # a stack of fonts answers with the first one there
    assert (
        client.get("/api/map/fonts/Missing Font,Noto Sans Regular/0-255.pbf").content
        == b"glyphs"
    )
    # nothing outside maps/fonts, and only glyph ranges
    for bad in (
        "/api/map/fonts/..%2F..%2Fconfig/0-255.pbf",
        "/api/map/fonts/Noto Sans Regular/x.pbf",
    ):
        assert client.get(bad).status_code == 404
