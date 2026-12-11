"""The OBDLink app's diagnostic report (PLAN.md M81) and its trip log in CSV (M82).

Reports are made with the sample generator's writer (the structure of the app's page, made-up values); a car fed by
its trip logs gets them as fault read-outs, an odometer worked out from PID 01.31 and the alerts; any other car shows
them on Diagnostics only. The CSV log carries made-up positions (at sea, 10°N 20°W), only in temporary folders."""

import math
import subprocess
from datetime import date, datetime
from pathlib import Path

import pytest
from test_trip_log_source import VIN, build, drive, q

from mazda_dash.alerts import evaluate
from mazda_dash.audit import audit
from mazda_dash.importer import kind_of
from mazda_dash.ingest import find_files, ingest
from mazda_dash.ingest.obd_csv import column_pid, read_csv_log
from mazda_dash.ingest.obdlink_report import (
    ReportError,
    number,
    parse_report_text,
    phone_datetime,
)
from mazda_dash.route import find_log, read_fixes
from mazda_dash.sample_report import Report, file_name, report_html

ZONE = "Europe/Lisbon"


def report(folder: Path, at: datetime, counter: int, **kw) -> Path:
    r = Report(at, counter, 50, 61.2, 20.0, 12.31, **kw)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / file_name(r, ZONE)
    path.write_text(report_html(r, VIN, ZONE), encoding="utf-8")
    return path


def test_the_report_is_read_with_its_decimal_commas_and_its_lists():
    r = Report(
        datetime(2026, 12, 9, 7, 59),
        1006,
        51,
        61.2,
        20.0,
        12.31,
        mil_on=True,
        codes=(("Pending", "P0301"), ("Stored", "P0420"), ("Permanent", "P0420")),
        catalyst_g=0.8,
    )
    parsed = parse_report_text(report_html(r, VIN, ZONE), file_name(r, ZONE))
    assert parsed.vin == VIN
    assert parsed.taken_at == datetime(
        2026, 12, 9, 7, 59
    )  # the car's local time (Lisbon = UTC in December)
    values = {(s, k): (v, n) for _, s, _, k, v, n, _ in parsed.values}
    assert values[("Mode 01", "01.42 Control module voltage")] == ("12.31", 12.31)
    assert values[("Mode 01", "01.31 Distance traveled since DTCs cleared")][1] == 1006
    assert values[("Monitor status", "MIL")] == ("On", 1.0)
    assert values[("Monitor status", "Number of Confirmed Codes")][1] == 1
    assert sorted((lst, code) for lst, _, code, _, _ in parsed.dtcs) == [
        ("pending", "P0301"),
        ("permanent", "P0420"),
        ("stored", "P0420"),
    ]
    catalyst = next(t for t in parsed.obd_tests if t[1].startswith("21 "))
    assert catalyst[1:] == (
        "21 Catalyst Monitor Bank 1",
        "82 Manufacturer Defined",
        1,
        655.35,
        0.8,
        "g",
    )


def test_numbers_and_dates_as_the_phone_writes_them():
    assert (
        number("0,31") == 0.31
        and number("-327,68") == -327.68
        and number("EOBD") is None
    )
    # the file name's date settles the order: day first in the reports, month first in the CSV logs
    assert phone_datetime("11/12/2026 06:54:37", date(2026, 12, 11)) == datetime(
        2026, 12, 11, 6, 54, 37
    )
    assert phone_datetime(
        "12/11/2026 06:54:50.7413 AM", date(2026, 12, 11)
    ) == datetime(2026, 12, 11, 6, 54, 50)
    assert phone_datetime("12/11/2026 06:54:50 PM", date(2026, 12, 11)) == datetime(
        2026, 12, 11, 18, 54, 50
    )
    assert phone_datetime("25/12/2026 10:00:00", None) == datetime(2026, 12, 25, 10, 0)
    # without a date in the file name, the app's own order
    assert phone_datetime("12/09/2026 08:00:00", None) == datetime(2026, 9, 12, 8, 0)
    assert phone_datetime("12/09/2026 08:00:00", None, month_first=True) == datetime(
        2026, 12, 9, 8, 0
    )


def test_a_code_section_it_cannot_read_is_refused_not_skipped():
    r = Report(datetime(2026, 12, 9, 8), 1006, 51, 61.2, 20.0, 12.3)
    text = report_html(r, VIN, ZONE).replace(
        "There are no pending, stored, or permanent diagnostic trouble codes (DTCs).",
        "1 code found, see the app",
    )
    with pytest.raises(ReportError, match="cannot read"):
        parse_report_text(text, "Diagnostic Report 2026-12-09 080000.html")
    with pytest.raises(ReportError, match="not an OBDLink"):
        parse_report_text("<html><h1>Something else</h1></html>", "x.html")


def test_the_file_names_say_what_they_are():
    assert kind_of("Diagnostic Report 2026-12-11 065448.html") == "diag"
    assert kind_of("CSVLog_20261211_065404.csv") == "obd"
    assert kind_of("notes.html") is None and kind_of("CSVLog.txt") is None


def with_reports(tmp_path: Path, switch: bool = True) -> Path:
    """The three drives of test_trip_log_source (01.31: 1,000 -> 1,001.6, then 1,006.6 -> 1,008.2 with 2 km driven
    with the light on, then a reset to 0 -> 1.6) and four reports around them."""
    data = tmp_path / "data"
    report(
        data / "reports", datetime(2026, 12, 8, 7, 55), 1000
    )  # before the first drive: all clear
    report(  # after the first drive: a pending code
        data / "reports",
        datetime(2026, 12, 8, 8, 5),
        1001,
        codes=(("Pending", "P0420"),),
    )
    report(  # before the second: stored, the light on, the catalyst test outside its limits
        data / "reports",
        datetime(2026, 12, 9, 7, 59),
        1006,
        mil_on=True,
        codes=(("Stored", "P0420"),),
        catalyst_g=0.8,
    )
    report(
        data / "reports", datetime(2026, 12, 10, 7, 59), 0
    )  # before the third: codes cleared, all clear
    return build(tmp_path, switch=switch)


def test_reports_are_read_outs_of_a_car_fed_by_its_trip_logs(tmp_path):
    db = with_reports(tmp_path)
    assert len([k for k, _ in find_files(tmp_path / "data") if k == "diag"]) == 4
    heads = q(db, "SELECT odometer_km FROM v_dtc_headers ORDER BY copied_at")
    # the drive's own odometer plus the rise of 01.31 since (48,314 at 1,000 km on the counter)
    assert [h[0] for h in heads] == pytest.approx(
        [48314, 48315, 48320, 48322.2], abs=0.05
    )
    rows = q(
        db,
        "SELECT dtc_code, pending, confirmed, warning_indicator FROM v_dtc_events ORDER BY event_at",
    )
    assert rows == [("P0420", True, False, False), ("P0420", False, True, True)]
    assert q(
        db, "SELECT kind, count(*) FROM v_dtc_readings GROUP BY kind ORDER BY kind"
    ) == [
        ("fault", 2),
        ("none", 2),
    ]
    assert q(db, "SELECT readouts, active_in_latest_readout FROM v_dtc_frequency") == [
        (2, False)
    ]
    summary = q(
        db,
        "SELECT mil_on, confirmed_codes, codes_cleared_km FROM v_diag_summary ORDER BY taken_at",
    )
    assert summary[2] == (True, 1, 1006)


def test_reports_raise_the_alerts(tmp_path):
    db = with_reports(tmp_path)
    evaluate(db, tmp_path / "config" / "models" / "mx5" / "alerts.yaml")
    rules = q(db, "SELECT rule, dedup_key FROM alerts ORDER BY rule, dedup_key")
    by_rule: dict[str, list[str]] = {}
    for rule, key in rules:
        by_rule.setdefault(rule, []).append(key)
    assert by_rule["new_dtc"] == ["new_dtc:ECM-EngineControl:P0420:"]
    assert len(by_rule["mil_on"]) == 1
    assert by_rule["obd_test_failed"][0].startswith(
        "obd_test_failed:21 Catalyst Monitor Bank 1:82 Manufacturer Defined:"
    )
    # the counter fell before the report of 10 Dec (it read 0), not again before the third drive
    assert [k.split(":")[1] for k in by_rule["codes_cleared"]] == ["report"]


def test_without_the_switch_reports_stay_on_the_diagnostics_page(tmp_path):
    db = with_reports(tmp_path, switch=False)
    assert q(db, "SELECT count(*) FROM v_diag_reports") == [(4,)]
    assert q(db, "SELECT count(*) FROM v_dtc_headers") == [(0,)]
    assert q(db, "SELECT count(*) FROM v_dtc_events") == [(0,)]


# ---------------------------------------------------------------------------------------------- M82: the CSV log

HEADER = [
    "Time (sec)",
    "Engine RPM (RPM)",
    "Vehicle speed (km/h)",
    "Fuel level input (%)",
    "Distance traveled since DTCs cleared (km)",
    "Hybrid battery pack remaining charge (%)",  # a PID the car does not answer: 0 in every row
    "Trip Distance (km)",
    "Latitude (deg)",
    "Longitude (deg)",
    "Altitude (m)",
    "Horz Accuracy (m)",
]
LAT, LON = 10.0, -20.0
DEG_LON = 20.0 / (111_320 * math.cos(math.radians(LAT)))


def csv_log(path: Path, start: str, rows: int = 40) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = [f"﻿# StartTime = {start}", ", ".join(HEADER)]
    for i in range(rows):
        moving = 2 <= i < rows - 2
        lines.append(
            ",".join(
                str(v)
                for v in (
                    f"{i * 4:.3f}",
                    1500 if moving else 800,
                    36 if moving else 0,
                    40,
                    1006.6 + 1.6 * i / (rows - 1),
                    0,
                    round(0.04 * i, 3),
                    LAT,
                    round(LON + i * DEG_LON, 7),
                    120.5,
                    5,
                )
            )
        )
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def test_csv_columns_are_named_as_the_trip_logs_pids():
    assert column_pid("Engine RPM (RPM)") == ("01.0C", "RPM")
    assert column_pid("O2 voltage (Bank 1  Sensor 2) (V)") == ("01.15", "V")
    assert column_pid("Fuel rail pressure (absolute) (kPa)") == ("01.59", "kPa")
    # differ by case only
    assert column_pid("Engine fuel rate (l/hr)")[0] == "01.5E"
    assert column_pid("Engine Fuel Rate (l/hr)")[0] == "01.9D"
    for gps in (
        "Latitude (deg)",
        "Longitude (deg)",
        "Altitude (m)",
        "GPS Speed (km/h)",
        "Horz Accuracy (m)",
    ):
        assert column_pid(gps) == (None, None)


def test_a_csv_log_loads_like_a_dlg_without_positions(tmp_path):
    data = tmp_path / "data"
    # the first drive as .dlg (so the car's PIDs and VIN are known), the second only as CSV, month first
    drive(data / "a.dlg", datetime(2026, 12, 8, 8, 0), (1000, 1001.6), (40, 37))
    csv_log(
        data / "exports" / "CSVLog_20261209_080000.csv", "12/09/2026 08:00:00.5000 AM"
    )
    db = tmp_path / "t.duckdb"
    ingest(data, db)
    trips = q(
        db,
        "SELECT source_file, started_local, ended_local, app_km FROM obd_trips ORDER BY started_local",
    )
    assert trips[1] == (
        "CSVLog_20261209_080000.csv",
        datetime(2026, 12, 9, 8),
        datetime(2026, 12, 9, 8, 2, 36),
        1.56,
    )
    pids = {
        r[0]
        for r in q(
            db,
            "SELECT DISTINCT pid FROM obd_readings WHERE trip_id = (SELECT trip_id FROM obd_trips WHERE source_file LIKE 'CSV%')",
        )
    }
    # the PIDs this car answers; not the hybrid battery the app wrote as 0, never a position
    assert pids == {"01.0C", "01.0D", "01.2F", "01.31"}
    # nothing of the GPS columns is stored (the made-up latitude and altitude appear nowhere)
    assert q(
        db,
        f"SELECT count(*) FROM obd_readings r JOIN obd_trips t USING (trip_id) "
        f"WHERE t.source_file LIKE 'CSV%' AND r.value IN ({LAT}, 120.5)",
    ) == [(0,)]
    # loading again adds nothing
    assert all(new == 0 for _, _, _, new in ingest(data, db))


def test_the_dlg_of_the_same_drive_replaces_its_csv(tmp_path):
    data = tmp_path / "data"
    drive(data / "a.dlg", datetime(2026, 12, 8, 8, 0), (1000, 1001.6), (40, 37))
    csv_log(data / "CSVLog_20261209_080000.csv", "12/09/2026 08:00:00.5000 AM")
    db = tmp_path / "t.duckdb"
    ingest(data, db)
    drive(data / "b.dlg", datetime(2026, 12, 9, 8, 0, 20), (1006.6, 1008.2), (40, 37))
    ingest(data, db)
    assert q(db, "SELECT source_file FROM obd_trips ORDER BY started_local") == [
        ("a.dlg",),
        ("b.dlg",),
    ]
    assert q(
        db,
        "SELECT count(*) FROM obd_readings WHERE trip_id NOT IN (SELECT trip_id FROM obd_trips)",
    ) == [(0,)]


def test_the_map_reads_a_csv_logs_positions_when_asked(tmp_path):
    data = tmp_path / "data"
    drive(data / "a.dlg", datetime(2026, 12, 8, 8, 0), (1000, 1001.6), (40, 37))
    path = csv_log(data / "CSVLog_20261209_080000.csv", "12/09/2026 08:00:00.5000 AM")
    db = tmp_path / "t.duckdb"
    ingest(data, db)
    trip_id, vin = q(
        db, "SELECT trip_id, vin FROM obd_trips WHERE source_file LIKE 'CSV%'"
    )[0]
    assert vin == VIN  # the car's, from its other logs
    moved = data / "elsewhere" / "CSVLog_renamed.csv"
    moved.parent.mkdir()
    path.rename(moved)
    assert find_log(data, trip_id, "CSVLog_20261209_080000.csv", vin) == moved
    fixes = read_fixes(moved)
    assert len(fixes) == 40 and fixes[1].t_s == 4.0 and fixes[0].lat == LAT
    assert read_csv_log(moved, {"01.0C"}, vin).trip_id == trip_id


def test_the_audit_refuses_a_csv_log_and_a_real_report(tmp_path):
    repo = tmp_path / "repo"
    (repo / "sample_data" / "mx5").mkdir(parents=True)
    csv_log(repo / "exports" / "CSVLog_20261209_080000.csv", "12/09/2026 08:00:00 AM")
    csv_log(
        repo / "sample_data" / "mx5" / "CSVLog_20261209_080000.csv",
        "12/09/2026 08:00:00 AM",
    )
    report(repo / "reports", datetime(2026, 12, 9, 7, 59), 1006)
    report(
        repo / "sample_data" / "mx5", datetime(2026, 12, 9, 7, 59), 1006
    )  # a synthetic one may be published
    subprocess.run(["git", "-C", str(repo), "init", "-q"], check=True)
    bad = sorted(audit(tmp_path / "data", repo).bad_files)
    assert bad == [
        "exports/CSVLog_20261209_080000.csv",
        "reports/Diagnostic Report 2026-12-09 075900.html",
        "sample_data/mx5/CSVLog_20261209_080000.csv",
    ]
    # the VIN of a report in the data folder is one of the private values looked for
    r = Report(datetime(2026, 12, 9, 7, 59), 1006, 50, 61.2, 20.0, 12.3)
    (tmp_path / "data" / "mx5").mkdir(parents=True)
    (tmp_path / "data" / "mx5" / file_name(r, ZONE)).write_text(
        report_html(
            r, "MADEUPVIN12345678", ZONE
        )  # not one of the test VINs the audit ignores
    )
    assert audit(tmp_path / "data", repo).tokens == 1
