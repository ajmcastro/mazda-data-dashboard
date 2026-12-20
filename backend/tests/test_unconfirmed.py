"""M85: a fault whose unit did not answer the latest read-out is "not confirmed", and the MyMazda commands."""

from datetime import datetime

import duckdb
import pytest
from conftest import VIN
from fastapi.testclient import TestClient

from mazda_dash.api.app import app
from mazda_dash.importer import KIND_LABEL, _snapshot, kind_of, vins_of
from mazda_dash.ingest import find_files, ingest
from mazda_dash.ingest.csv_loaders import load_rcr
from mazda_dash.ingest.schema import init_schema
from mazda_dash.model import build_model

ERROR = "19 02 8F"


@pytest.fixture
def con(tmp_path):
    db = duckdb.connect(str(tmp_path / "m.duckdb"))
    init_schema(db)
    codes = tmp_path / "codes"
    codes.mkdir()
    build_model(db, codes)
    yield db
    db.close()


def readout(con, tx, day, units, copied=None, triggered=True):
    """One read-out: {unit: None (no fault) | "P1200" | "error"}."""
    at = datetime(2026, 11, day, 12, 0)
    con.execute(
        "INSERT INTO dtc_headers VALUES (?, ?, ?, NULL, ?, 100)",
        [tx, VIN, copied or at, at if triggered else None],
    )
    for ecu, said in units.items():
        kind = {None: "none", "error": "read_error"}.get(said, "fault")
        code = said if kind == "fault" else None
        con.execute(
            "INSERT INTO dtc_readings VALUES (?, ?, ?, ?, ?, '00', 1, '28', 3)",
            [tx, ecu, kind, ERROR if kind == "read_error" else said, code],
        )


def state(con):
    """{(unit, code): active | unconfirmed | past}"""
    rows = con.execute(
        "SELECT ecu, dtc_code, active_in_latest_readout, unconfirmed FROM v_dtc_frequency"
    ).fetchall()
    assert not any(a and u for *_, a, u in rows)  # never both
    return {(e, c): "active" if a else "unconfirmed" if u else "past" for e, c, a, u in rows}  # fmt: skip


def test_a_unit_that_does_not_answer_leaves_its_fault_unconfirmed(con):
    readout(con, "a", 1, {"ECM": "P1200", "BCM": "U0198"})
    assert state(con) == {("ECM", "P1200"): "active", ("BCM", "U0198"): "active"}
    readout(con, "b", 2, {"ECM": "error", "BCM": None})
    assert state(con) == {("ECM", "P1200"): "unconfirmed", ("BCM", "U0198"): "past"}
    readout(con, "c", 3, {"ECM": "error", "BCM": None})  # a second silence: the same
    assert state(con)[("ECM", "P1200")] == "unconfirmed"
    at = con.execute(
        "SELECT last_answer_at FROM v_dtc_frequency WHERE ecu = 'ECM'"
    ).fetchone()[0]
    assert at == datetime(2026, 11, 1, 12, 0)
    readout(con, "d", 4, {"ECM": None})  # it answers again, without the fault
    assert state(con)[("ECM", "P1200")] == "past"


def test_only_the_units_last_answer_counts(con):
    readout(con, "a", 1, {"ECM": "P1200"})
    readout(con, "b", 2, {"ECM": None})
    readout(con, "c", 3, {"ECM": "error"})
    assert state(con) == {("ECM", "P1200"): "past"}


def test_a_unit_missing_from_the_latest_read_out_is_as_before(con):
    readout(con, "a", 1, {"ADU": "C1A10", "ECM": None})
    readout(con, "b", 2, {"ECM": None})
    assert state(con) == {("ADU", "C1A10"): "past"}


def test_every_unit_failing_leaves_every_listed_fault_unconfirmed(con):
    readout(con, "a", 1, {"ECM": "P1200", "BCM": "U0198", "DCM": None})
    readout(con, "b", 2, {"ECM": "error", "BCM": "error", "DCM": "error"})
    assert set(state(con).values()) == {"unconfirmed"}


def test_an_answer_without_a_trigger_time_counts(con):
    """The real case: the ADU's nine faults were gone in a read-out that had only its copy time."""
    readout(con, "a", 1, {"ADU": "C1A10"})
    readout(con, "b", 2, {"ADU": None}, triggered=False)
    readout(con, "c", 3, {"ADU": "error"})
    assert state(con) == {("ADU", "C1A10"): "past"}


def test_read_outs_copied_at_the_same_second_are_told_apart_by_their_own_time(con):
    copied = datetime(2026, 11, 9, 18, 6, 9)
    readout(con, "z-first", 7, {"ECM": "P1200"}, copied=copied)
    readout(con, "a-second", 8, {"ECM": None}, copied=copied)
    assert con.execute("SELECT transaction_id FROM v_newest_readout").fetchall() == [
        ("a-second",)
    ]
    assert state(con) == {("ECM", "P1200"): "past"}


def test_the_api_lists_it_apart_whatever_the_period(con, tmp_path, monkeypatch):
    readout(con, "a", 1, {"ECM": "P1200", "BCM": "U0198"})
    readout(con, "b", 2, {"ECM": "error", "BCM": "U0198"})
    con.close()
    monkeypatch.setenv("MAZDA_DB", str(tmp_path / "m.duckdb"))
    client = TestClient(app)
    o = client.get("/api/overview").json()
    assert (o["active_faults"], o["unconfirmed_faults"]) == (1, 1)
    for params in ({}, {"from": "2020-01-01", "to": "2020-01-02"}):
        got = client.get("/api/dtcs/frequency", params=params).json()
        assert [
            (f["dtc_code"], f["active_in_latest_readout"], f["unconfirmed"])
            for f in got
        ] == [("U0198", True, False), ("P1200", False, True)]
        assert got[1]["last_answer_at"] == "2026-11-01T12:00:00Z"


def test_the_import_summary_does_not_call_it_gone(con, tmp_path):
    readout(con, "a", 1, {"ECM": "P1200"})
    readout(con, "b", 2, {"ECM": "error"})
    con.close()
    after = _snapshot(tmp_path / "m.duckdb")
    assert (after["active"], after["unconfirmed"]) == ([], ["P1200"])


# ---------------------------------------------------------------- the remote control history
HEADER = (
    '"vin","fileid_datetime","requesttype","requeststatus","resultcode","isinservicemode",'
    '"centertimestamp","requestreceptiontime","operationendtime","datacreationtime"\n'
)


def rcr(path, *rows):
    path.write_text(
        HEADER + "".join(",".join(f'"{v}"' for v in (VIN, *r)) + "\n" for r in rows)
    )
    return path


BARE = ("2026-12-06 08:44:22", "Doors", "ResponseTimeout", "0101", "", "", "", "", "")


def test_commands_are_loaded_once_and_completed_later(con, tmp_path):
    path = rcr(tmp_path / "all-rcr-24pf_rcr-24pf.csv", BARE)
    assert load_rcr(con, path) == (1, 1)
    assert load_rcr(con, path) == (1, 0)
    got = "SELECT at_utc, approximate, request_type, result_code FROM v_remote_commands"
    assert con.execute(got).fetchall() == [
        (datetime(2026, 12, 6, 8, 44, 22), True, "Doors", "0101")
    ]
    # a later export of the same command that has its event times
    full = (*BARE[:4], "false", "", "2026-12-06T08:43:50.250Z", "2026-12-06T08:44:20Z", "")  # fmt: skip
    assert load_rcr(con, rcr(path, full)) == (1, 0)
    assert con.execute(got).fetchall() == [
        (datetime(2026, 12, 6, 8, 43, 50, 250000), False, "Doors", "0101")
    ]


def test_a_time_that_is_not_utc_is_not_taken_for_utc(con, tmp_path):
    row = (*BARE[:4], "", "", "2026-12-06T09:43:50+01:00", "", "")
    load_rcr(con, rcr(tmp_path / "all-rcr-x_rcr-x.csv", row))
    assert con.execute(
        "SELECT at_utc, approximate FROM v_remote_commands"
    ).fetchone() == (datetime(2026, 12, 6, 8, 44, 22), True)


def test_the_day_page_the_importer_and_data_health_know_the_kind(
    data_dir, tmp_path, monkeypatch
):
    name = "all-rcr-24pf_rcr-24pf.csv"
    path = rcr(data_dir / name, BARE)
    assert ("rcr", path) in find_files(data_dir)
    assert kind_of(name) == "rcr" and KIND_LABEL["rcr"]
    assert vins_of(name, "rcr", path.read_bytes()) == {VIN}
    codes = tmp_path / "codes"
    codes.mkdir(exist_ok=True)
    db = tmp_path / "d.duckdb"
    ingest(data_dir, db, codes)
    monkeypatch.setenv("MAZDA_DB", str(db))
    client = TestClient(app)
    [entry] = client.get("/api/day", params={"date": "2026-12-06"}).json()["entries"]
    assert {k: entry[k] for k in ("kind", "at", "code", "text", "ref", "doubtful")} == {
        "kind": "remote", "at": "2026-12-06T08:44:22Z", "code": "Doors", "text": "ResponseTimeout", "ref": "0101", "doubtful": True,
    }  # fmt: skip
    kinds = {k["kind"]: k["records"] for k in client.get("/api/data/health").json()["kinds"]}  # fmt: skip
    assert kinds["rcr"] == 1
