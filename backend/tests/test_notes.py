"""Entries written on the iPhone, iPad or watch, back on the Mac (PLAN.md M92): listed first, written only when
asked, once."""

import json
from datetime import date

import pytest

from mazda_dash.model.settings import fuel_paid, service_entries
from mazda_dash.notes import main


@pytest.fixture
def root(tmp_path):
    """A throwaway repository root with two cars: one with a fuel price, one without (never the real config/)."""
    (tmp_path / "config" / "models" / "cx5").mkdir(parents=True)
    (tmp_path / "config" / "models" / "mx5").mkdir(parents=True)
    (tmp_path / "config" / "models.yaml").write_text("models: [cx5, mx5]\n")
    (tmp_path / "config" / "models" / "cx5" / "model.yaml").write_text(
        "id: cx5\nname: Mazda CX-5\ndefault: true\n"
    )
    (tmp_path / "config" / "models" / "mx5" / "model.yaml").write_text(
        "id: mx5\nname: Mazda MX-5\n"
    )
    (tmp_path / "config" / "models" / "cx5" / "settings.yaml").write_text(
        "car_timezone: Europe/Lisbon\nfuel_currency: EUR\nfuel_price_per_l: 1.80\n"
    )
    (tmp_path / "config" / "models" / "cx5" / "fuel_log.yaml").write_text(
        "# my own comment\n- {date: 2026-12-01, paid: 50.0, litres: 28.0}\n"
    )
    return tmp_path


def notes(tmp_path, entries):
    path = tmp_path / "mazda-notes-2026-12-21.json"
    path.write_text(json.dumps({"format": 1, "app": "Mazda Data", "entries": entries}))
    return path


FILL = {
    "id": "aaaa1111",
    "car": "cx5",
    "kind": "fill_up",
    "date": "2026-12-20",
    "paid": 61.4,
    "litres": 33.2,
    "currency": "EUR",
    "made_on": "Apple Watch",
    "made_at": "2026-12-20T18:01:00Z",
}
SERVICE = {
    "id": "bbbb2222",
    "car": "cx5",
    "kind": "service",
    "date": "2026-12-19",
    "service_kind": "tires",
    "note": "Winter tires, all four",
    "odometer_km": 5120,
    "made_on": "iPhone",
}


def run(root, file, *args):
    return main(["--root", str(root), "--file", str(file), *args])


def test_nothing_is_written_until_asked(root, tmp_path, capsys):
    file = notes(tmp_path, [FILL, SERVICE])
    before = (root / "config/models/cx5/fuel_log.yaml").read_text()
    assert run(root, file) == 0
    out = capsys.readouterr().out
    assert (
        "new" in out
        and "aaaa1111" in out
        and "Winter tires" in out
        and "Nothing was written" in out
    )
    assert (root / "config/models/cx5/fuel_log.yaml").read_text() == before
    assert not (root / "config/models/cx5/service_log.yaml").exists()


def test_added_once_keeping_the_files(root, tmp_path, capsys):
    file = notes(tmp_path, [FILL, SERVICE])
    assert run(root, file, "--add") == 0
    fuel = root / "config/models/cx5/fuel_log.yaml"
    assert fuel.read_text().startswith("# my own comment\n")
    assert (date(2026, 12, 20), 61.4, 33.2) in fuel_paid(fuel)
    assert service_entries(root / "config/models/cx5/service_log.yaml") == [
        (date(2026, 12, 19), "tires", "Winter tires, all four", 5120.0)
    ]
    # the same file again: both are already there, nothing changes
    text = fuel.read_text()
    capsys.readouterr()
    assert run(root, file, "--add") == 0
    out = capsys.readouterr().out
    assert out.count("already there") == 2 and "Added 0." in out
    assert fuel.read_text() == text


def test_some_by_id(root, tmp_path):
    file = notes(tmp_path, [FILL, SERVICE])
    assert run(root, file, "--add", "bbbb") == 0
    assert (
        len(fuel_paid(root / "config/models/cx5/fuel_log.yaml")) == 1
    )  # the fill-up was not added
    assert len(service_entries(root / "config/models/cx5/service_log.yaml")) == 1
    assert run(root, file, "--add", "zzzz") == 1  # no such entry


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"car": "cx99"}, "no car 'cx99'"),
        ({"car": "mx5"}, "has no fuel_currency"),
        ({"currency": "GBP"}, "the car's fuel_currency is EUR"),
        ({"paid": -3}, "amount paid"),
        ({"date": "yesterday"}, "no date"),
        ({"kind": "wash"}, "unknown kind"),
    ],
)
def test_refused_with_a_reason(root, tmp_path, capsys, change, reason):
    file = notes(tmp_path, [{**FILL, **change}])
    assert run(root, file, "--add") == 0
    out = capsys.readouterr().out
    assert "refused" in out and reason in out and "Added 0." in out


def test_a_bad_service_note_says_why(root, tmp_path, capsys):
    file = notes(
        tmp_path,
        [{**SERVICE, "service_kind": "wash"}, {**SERVICE, "id": "c", "note": ""}],
    )
    run(root, file)
    out = capsys.readouterr().out
    assert "`kind` must be one of" in out and "`note` must be one line" in out


def test_not_a_notes_file(root, tmp_path, capsys):
    other = tmp_path / "x.json"
    other.write_text('{"format": 9, "entries": []}')
    assert run(root, other) == 2
    assert "format 1" in capsys.readouterr().err


def test_a_missing_file_says_so(root, tmp_path, capsys):
    assert run(root, tmp_path / "nowhere.json") == 2
    assert "no such file" in capsys.readouterr().err
