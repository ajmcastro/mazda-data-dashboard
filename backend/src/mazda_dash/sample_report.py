"""Synthetic OBDLink diagnostic reports (PLAN.md M81) for the sample car fed by its trip logs (the MX-5).

Four reports around drives the generator already simulated, from the clock only (**no random numbers**, so the rest
of the sample does not change): one before the first drive (all clear), one with a pending code, one a week later
with the code stored, the check-engine light on and the catalyst test outside its limits, and one three drives later
with the light off and no code. The counters (distance since codes cleared, warm-ups) and the fuel level are the
trip logs' own at that moment. The page has the structure of the app's report; how the app lists a trouble code has
not been seen yet (the owner's reports had none), so the code lists are a guess the reader must also accept.
"""

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from html import escape
from pathlib import Path
from zoneinfo import ZoneInfo

from .sample_obd import Drive

ECU = "ECM-EngineControl"
MONITORS = [
    ("Misfire", "Yes", True),
    ("Fuel System", "Yes", True),
    ("Comprehensive Component", "Yes", True),
    ("Catalyst", "No", True),
    ("Heated Catalyst", "No", None),
    ("Evap System", "No", True),
    ("Secondary Air System", "No", None),
    ("Oxygen Sensor", "No", True),
    ("Oxygen Sensor Heater", "No", True),
    ("EGR and/or VVT System", "No", True),
]


@dataclass(frozen=True)
class Report:
    at: datetime  # UTC
    counter_km: int
    warmups: int
    fuel_pct: float
    coolant: float
    voltage: float
    mil_on: bool = False
    codes: tuple[
        tuple[str, str], ...
    ] = ()  # (list: Pending | Stored | Permanent, code)
    catalyst_g: float = 2.5  # the catalyst monitor's value; its limits are 1 to 655.35
    misfires: tuple[int, int, int, int] = (3, 2, 4, 1)
    extra: dict = field(default_factory=dict)


def _num(v: float) -> str:
    """The phone's decimal comma, as in the owner's reports."""
    return f"{v:g}".replace(".", ",")


def _row(cells: list[str], i: int, head: bool = False) -> str:
    tag = "th" if head else "td"
    cls = "tableHeader" if head else ("tableRow" if i % 2 == 0 else "tableAlternateRow")
    inner = "\n".join(f"<{tag}>{escape(c)}</{tag}>" for c in cells)
    return f'<tr class="{cls}">\n{inner}\n</tr>'


def _table(head: list[str], rows: list[list[str]]) -> str:
    body = "\n".join(_row(r, i) for i, r in enumerate(rows))
    return (
        '<div align="left">\n<table cellpadding="3" cellspacing="1" style="text-align:center" border="1" '
        f'width="100%">\n{_row(head, 0, True)}\n{body}\n</table>\n</div>'
    )


def report_html(r: Report, vin: str, zone: str) -> str:
    local = r.at.replace(tzinfo=UTC).astimezone(ZoneInfo(zone))
    confirmed = sum(1 for lst, _ in r.codes if lst == "Stored")
    monitors = [
        [
            name,
            cont,
            "ECU does not support this test"
            if done is None
            else "ECU has completed this test",
        ]
        for name, cont, done in MONITORS
    ]
    if r.codes:
        lists = []
        for lst in ("Pending", "Stored", "Permanent"):
            codes = [c for name, c in r.codes if name == lst]
            if codes:
                lists.append(
                    f"<h3>{lst} Codes</h3>\n" + _table(["Code"], [[c] for c in codes])
                )
        trouble = "\n".join(lists)
    else:
        trouble = "There are no pending, stored, or permanent diagnostic trouble codes (DTCs).<br />"
    mode01 = [
        ["SAE 0x04", "Calculated load value", "0", "%"],
        ["SAE 0x05", "Engine coolant temperature", _num(r.coolant), "°C"],
        ["SAE 0x0C", "Engine RPM", "0", "RPM"],
        ["SAE 0x0D", "Vehicle speed", "0", "km/h"],
        ["SAE 0x10", "Mass air flow rate", "0,31", "g/s"],
        ["SAE 0x1F", "Time since engine start", "0", "sec"],
        ["SAE 0x21", "Distance traveled while MIL is activated", "0", "km"],
        ["SAE 0x2F", "Fuel level input", _num(r.fuel_pct), "%"],
        ["SAE 0x30", "Number of warm-ups since DTCs cleared", str(r.warmups), ""],
        ["SAE 0x31", "Distance traveled since DTCs cleared", str(r.counter_km), "km"],
        ["SAE 0x33", "Barometric pressure", "102", "kPa"],
        ["SAE 0x42", "Control module voltage", _num(r.voltage), "V"],
    ]
    tests = [
        [
            "$21 - Catalyst Monitor Bank 1",
            "TID $82 - Manufacturer Defined",
            _num(r.catalyst_g),
            "1",
            "655,35",
            "g",
            "Pass" if 1 <= r.catalyst_g <= 655.35 else "Fail",
        ],
    ]
    for cyl, n in enumerate(r.misfires, start=1):
        tests.append(
            [
                f"$A{cyl + 1} - Misfire Cylinder {cyl} Data",
                "TID $0C - Misfire counts for last/current driving cycles (calculated, rounded to an integer value)",
                str(n),
                "0",
                "65535",
                "counts",
                "Pass",
            ]
        )
    counters = [
        [
            ECU,
            "0x00",
            "OBD Monitoring Conditions Encountered Counts",
            str(r.warmups - 10),
        ],
        [ECU, "0x01", "Ignition Cycle Counter", str(r.warmups * 2)],
    ]
    return f"""<!doctype html>
<html>
  <head>
    <meta http-equiv="content-type" content="text/html; charset=utf-8" />
  </head>
  <body>
<h1 style="text-align: center;">Diagnostic Report</h1>
<div>
<hr />
<b>Date:</b> {local:%d/%m/%Y %H:%M:%S}<br />
<br />
<b>VIN:</b> {escape(vin)}
<br />
<b>Year:</b> 2016<br />
<b>Make:</b> Mazda<br />
<b>Model:</b> MX-5 (sample)<br />
</div>
<div>
<hr />
<h2>Monitor Status Report</h2>
<br />
<p>
<h3>{ECU}</h3>
{_table(["Name", "Continuous", "Status"], monitors)}
<br />
MIL {"On" if r.mil_on else "Off"}<br />
Number of Confirmed Codes: {confirmed}<br />
Readiness Standard: None<br />
<br />
</div>
<div>
<hr />
<h2>Trouble Code Report</h2>
<br />
{trouble}
</div>
<div>
<hr />
<h2>Mode $01 - Powertrain Diagnostic Data</h2>
{_table(["PID", "Description", "Value", "Units"], mode01)}
</div>
<div>
<hr />
<h2>Mode $02 - Freeze Frame</h2>
<br />
Freeze Frame data is not available.<br />
</div>
<div>
<hr />
<h2>Mode $06 - On-Board Monitoring</h2>
{_table(["Component", "Description", "Value", "Minimum", "Maximum", "Units", "Result"], tests)}
</div>
<div>
<hr />
<h2>Mode $09 - Vehicle Information</h2>
<h3>General Information</h3>
{_table(["Description", "Value"], [["Vehicle Identification Number", vin]])}
<h3>In-Performance Tracking</h3>
{_table(["ECU", "Counter", "Description", "Value"], counters)}
</div>
  </body>
</html>
"""


def file_name(r: Report, zone: str) -> str:
    local = r.at.replace(tzinfo=UTC).astimezone(ZoneInfo(zone))
    return f"Diagnostic Report {local:%Y-%m-%d %H%M%S}.html"


def plan_reports(
    drives: list[Drive], counters: list[tuple[float, int]]
) -> list[Report]:
    """The four reports, placed on the drives nearest fixed days (the alerts look back 30 days from the newest
    data, so the eventful ones are in September)."""

    def nearest(day: datetime) -> int:
        return min(range(len(drives)), key=lambda i: (abs(drives[i].start - day), i))

    def before(i: int, **kw) -> Report:
        d, (c, w) = drives[i], counters[i]
        return Report(
            d.start - timedelta(minutes=2), int(c), w, d.fuel_before, 20.0, 12.3, **kw
        )

    def after(i: int, **kw) -> Report:
        d, (c, w) = drives[i], counters[i]
        return Report(
            d.end + timedelta(minutes=3),
            int(c + d.km),
            w + 1,
            d.fuel_after,
            88.0,
            12.4,
            **kw,
        )

    pending = nearest(datetime(2026, 9, 10, 12))
    stored = nearest(datetime(2026, 9, 17, 12))
    return [
        before(0),
        after(pending, codes=(("Pending", "P0420"),), catalyst_g=1.2),
        after(
            stored,
            mil_on=True,
            codes=(("Stored", "P0420"),),
            catalyst_g=0.8,
            misfires=(5, 3, 6, 2),
        ),
        before(min(stored + 4, len(drives) - 1), catalyst_g=2.1),
    ]


def write_reports(
    out: Path,
    drives: list[Drive],
    counters: list[tuple[float, int]],
    vin: str,
    zone: str,
) -> list[Path]:
    """The reports as files in ``out`` (rewritten only when their text changes); a report no longer planned goes."""
    paths = []
    for r in plan_reports(drives, counters):
        path = out / file_name(r, zone)
        text = report_html(r, vin, zone)
        if not path.exists() or path.read_text(encoding="utf-8") != text:
            path.write_text(text, encoding="utf-8", newline="\n")
        paths.append(path)
    for stale in out.glob("Diagnostic Report *.html"):
        if stale not in paths:
            stale.unlink()
    return paths
