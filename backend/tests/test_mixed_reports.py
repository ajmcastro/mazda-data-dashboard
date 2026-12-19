"""Mazda's data and the OBDLink app's reports in one database (PLAN.md M83): a car known only from its logs says it has
a report, and when its Mazda export arrives no figure of Mazda's moves. Synthetic data only."""

from datetime import datetime
from pathlib import Path

import duckdb
import pytest
from fastapi.testclient import TestClient
from test_obd import make_dlg

from mazda_dash.api.app import app
from mazda_dash.ingest import ingest
from mazda_dash.models import load_registry
from mazda_dash.sample import PROFILES, generate
from mazda_dash.sample_report import Report, file_name, report_html

CX60 = PROFILES["cx60"]
ZONE = "Europe/Lisbon"


def obdlink_files(data: Path) -> None:
    """Two reports and a drive, all NEWER than the sample's Mazda data (it ends on 31 Jul)."""
    data.mkdir(parents=True, exist_ok=True)
    for day, counter in ((13, 6161), (19, 6491)):
        r = Report(datetime(2026, 12, day, 14, 48), counter, 150, 60.0, 16.0, 12.0)
        (data / file_name(r, ZONE)).write_text(
            report_html(r, CX60.vin, ZONE), encoding="utf-8"
        )
    make_dlg(data / "a.dlg", datetime(2026, 12, 13, 16, 49))


@pytest.fixture
def root(tmp_path, monkeypatch):
    config = tmp_path / "config" / "models"
    (config / "cx60").mkdir(parents=True)
    (tmp_path / "config" / "models.yaml").write_text("models: [cx60]\n")
    (config / "cx60" / "model.yaml").write_text(
        "id: cx60\nname: Mazda CX-60\ndefault: true\n"
    )
    (config / "cx60" / "settings.yaml").write_text(f"car_timezone: {ZONE}\n")
    monkeypatch.setenv("MAZDA_ROOT", str(tmp_path))
    for name in ("MAZDA_DB", "MAZDA_DB_PREFIX"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path


def load(root: Path):
    m = load_registry(root).get("cx60")
    ingest(m.data_dir, m.db_path, m.codes_dir, m.settings_path)
    return m


def the_car(client: TestClient) -> dict:
    return client.get("/api/models").json()[0]


def test_a_logs_only_car_says_whether_it_has_a_report(root):
    data = root / "data" / "cx60"
    make_dlg(data / "a.dlg", datetime(2026, 12, 13, 16, 49))
    load(root)
    client = TestClient(app)
    assert the_car(client)["trip_logs"] and not the_car(client)["diag_reports"]
    obdlink_files(data)
    load(root)
    car = the_car(client)
    assert car["diag_reports"] and car["first_day"] is None
    assert len(client.get("/api/diag/history").json()) == 2


def test_mazdas_figures_do_not_move_next_to_obdlink_reports(root):
    data = root / "data" / "cx60"
    generate(data, profile=CX60)
    m = load(root)
    client = TestClient(app)
    # everything Mazda's data feeds, each compared whole
    paths = [
        "/api/overview", "/api/span", "/api/trends/monthly", "/api/odometer/daily", "/api/fuel/monthly",
        "/api/fuel/refuels", "/api/trips/segments", "/api/trips/pattern", "/api/status/timeline",
        "/api/dtcs/frequency", "/api/dtcs/readouts", "/api/dtcs/comeback", "/api/forecast",
        "/api/forecast/month", "/api/warnings/frequency", "/api/service-log", "/api/activity/pattern",
    ]  # fmt: skip
    before = {p: client.get(p).json() for p in paths}
    assert before["/api/overview"]["lifetime_l_per_100km"] is not None
    obdlink_files(data)
    load(
        root
    )  # the order of arrival does not matter: a database is the sum of its files
    after = {p: client.get(p).json() for p in paths}
    for p in paths:
        assert after[p] == before[p], p
    assert the_car(client)["first_day"] and the_car(client)["diag_reports"]
    with duckdb.connect(str(m.db_path), read_only=True) as con:
        kinds = con.execute(
            "SELECT obdlink, count(*) FROM v_diag_reports GROUP BY 1 ORDER BY 1"
        ).fetchall()
    assert kinds == [(False, 2), (True, 2)]


def test_the_mazda_export_may_come_after_the_reports(root):
    data = root / "data" / "cx60"
    obdlink_files(data)
    load(root)
    client = TestClient(app)
    assert the_car(client)["first_day"] is None
    generate(data, profile=CX60)
    load(root)
    assert the_car(client)["first_day"]
    tool = [r for r in client.get("/api/diag/reports").json() if not r["obdlink"]]
    app_ = [r for r in client.get("/api/diag/reports").json() if r["obdlink"]]
    assert len(tool) == 2 and len(app_) == 2
    both = client.get(
        "/api/diag/compare",
        params={"a": tool[0]["report_id"], "b": app_[0]["report_id"]},
    )
    assert (
        both.status_code == 200 and both.json() == []
    )  # nothing in common: the page says so
