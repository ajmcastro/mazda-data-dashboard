"""Parser for the OBDLink app's "Diagnostic Report" (an HTML file, M81).

The app writes one engine unit's view of the car: the monitor status (with the check-engine light and the number of
confirmed codes), the trouble codes (pending, stored, permanent), Mode 01 live data, the Mode 02 freeze frame,
Mode 05 (which oxygen sensors exist), Mode 06 on-board tests and Mode 09 (VIN, calibration, in-use counters). It is
read into the same tables as the CX-5's diagnostic-tool dump (``diag_*``, M10), so the Diagnostics page shows it.

Things to know (seen on the owner's MX-5, 11 Dec 2026):
- numbers use the phone's decimal comma (``0,31``); the date is the phone's format (``11/12/2026 06:54:37``, day
  first there, while the app's CSV logs put the month first), so the date in the FILE NAME
  (``Diagnostic Report 2026-12-11 065448.html``) settles which is which;
- ``taken_at`` is stored as the car's LOCAL time, as a trip log's (``v_diag_reports`` turns it into UTC with
  ``car_timezone``); the odometer is left empty (a trip-log car's is worked out in the views);
- Mode 01 keys are ``01.<pid> <description>`` (``01.31 Distance traveled since DTCs cleared``), the names the trip
  logs use, so the views can find a PID;
- no report with a trouble code or a freeze frame has been seen yet: those sections are read generically (any
  well-formed code under a heading that says pending, stored/confirmed or permanent) and a report whose code
  section is neither "no codes" nor any code it can read is refused, so a code is never lost in silence.
"""

import hashlib
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from html.parser import HTMLParser
from pathlib import Path

from .diag_parser import DiagReport

TOOL = "OBDLink"
DTC_RE = re.compile(r"\b([PCBU][0-9A-F]{4})\b")
PID_RE = re.compile(r"SAE\s+0x([0-9A-F]{2})", re.IGNORECASE)
MID_RE = re.compile(r"^\$([0-9A-F]{2})\s*-\s*(.*)$", re.IGNORECASE)
TID_RE = re.compile(r"^TID\s+\$([0-9A-F]{2})\s*-\s*(.*)$", re.IGNORECASE)
NAME_DATE_RE = re.compile(r"(\d{4})-(\d{2})-(\d{2})")
DATE_RE = re.compile(
    r"(\d{1,2})/(\d{1,2})/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(AM|PM)?",
    re.IGNORECASE,
)
NUMBER_RE = re.compile(r"^[-+]?\d+(?:[.,]\d+)?$")
# Mode 01 entries that describe the car's OBD support, not the car (as the trip-log loader skips them)
NOT_READINGS = {"13", "1C", "51"}


class ReportError(ValueError):
    """The file is not an OBDLink diagnostic report this dashboard can read."""


def is_report(name: str) -> bool:
    low = name.lower()
    return low.endswith(".html") and low.startswith("diagnostic report")


def number(text: str | None) -> float | None:
    """``0,31`` and ``0.31`` are 0.31; anything else is not a number."""
    if text is None:
        return None
    s = text.strip().replace("−", "-")
    if not NUMBER_RE.match(s):
        return None
    return float(s.replace(",", "."))


def phone_datetime(text: str, near: date | None, month_first: bool = False) -> datetime:
    """A date as the phone wrote it. ``near`` (from the file name) decides day/month order; without it a number
    over 12 is the day, otherwise the app's own order: the day first in its reports, the month first in its CSV logs
    (``month_first``), as seen on the owner's files."""
    m = DATE_RE.search(text)
    if not m:
        raise ReportError(f"cannot read the date {text!r}")
    a, b, y, hh, mi, ss, ampm = m.groups()
    a, b, y, hh, mi = int(a), int(b), int(y), int(hh), int(mi)
    ss = int(ss or 0)
    if ampm:
        hh = hh % 12 + (12 if ampm.upper() == "PM" else 0)
    orders = [(a, b), (b, a)]  # (day, month)
    if near is not None:
        for d, mo in orders:
            try:
                if date(y, mo, d) == near:
                    return datetime(y, mo, d, hh, mi, ss)
            except ValueError:
                continue
    if a > 12:
        d, mo = a, b
    elif b > 12 or month_first:
        d, mo = b, a
    else:
        d, mo = a, b
    try:
        return datetime(y, mo, d, hh, mi, ss)
    except ValueError as e:
        raise ReportError(f"cannot read the date {text!r}") from e


def name_date(name: str) -> date | None:
    m = NAME_DATE_RE.search(name)
    if not m:
        compact = re.search(r"(20\d{2})(\d{2})(\d{2})", name)
        if not compact:
            return None
        m = compact
    try:
        return date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        return None


@dataclass
class _Table:
    rows: list[list[str]] = field(default_factory=list)


class _Flow(HTMLParser):
    """The page as a flow of headings, text lines and tables, in order."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.items: list[
            tuple[str, object]
        ] = []  # ('h2'|'h3'|'text', str) or ('table', _Table)
        self._heading: str | None = None
        self._buf: list[str] = []
        self._table: _Table | None = None
        self._depth = 0  # nested tables (the header block is a table of its own)
        self._row: list[str] | None = None
        self._cell: list[str] | None = None
        self._skip = 0

    def _flush_text(self) -> None:
        text = " ".join("".join(self._buf).split())
        self._buf = []
        if text:
            self.items.append(("text", text))

    def handle_starttag(self, tag, attrs):
        if tag in ("style", "script"):
            self._skip += 1
        elif tag in ("h1", "h2", "h3"):
            self._flush_text()
            self._heading = tag
        elif tag == "table":
            self._flush_text()
            self._depth += 1
            if self._depth == 1:
                self._table = _Table()
        elif tag == "tr" and self._table is not None:
            self._row = []
        elif tag in ("td", "th") and self._row is not None:
            self._cell = []
        elif tag in ("br", "hr", "p", "div") and self._table is None:
            self._flush_text()

    def handle_endtag(self, tag):
        if tag in ("style", "script"):
            self._skip = max(0, self._skip - 1)
        elif tag in ("h1", "h2", "h3") and self._heading == tag:
            text = " ".join("".join(self._buf).split())
            self._buf = []
            self.items.append((tag, text))
            self._heading = None
        elif tag in ("td", "th") and self._cell is not None and self._row is not None:
            self._row.append(" ".join("".join(self._cell).split()))
            self._cell = None
        elif tag == "tr" and self._row is not None and self._table is not None:
            if self._row:
                self._table.rows.append(self._row)
            self._row = None
        elif tag == "table":
            self._depth -= 1
            if self._depth == 0 and self._table is not None:
                self.items.append(("table", self._table))
                self._table = None
        elif tag in ("div", "p") and self._table is None:
            self._flush_text()

    def handle_data(self, data):
        if self._skip:
            return
        if self._cell is not None:
            self._cell.append(data)
        elif self._table is None:
            self._buf.append(data)

    def close(self):
        super().close()
        self._flush_text()


def _list_of(text: str) -> str | None:
    low = text.lower()
    if "pending" in low:
        return "pending"
    if "permanent" in low:
        return "permanent"
    if "stored" in low or "confirmed" in low:
        return "stored"
    return None


def parse_report_text(text: str, source_file: str = "") -> DiagReport:
    flow = _Flow()
    flow.feed(text)
    flow.close()
    if not any(k == "h1" and "Diagnostic Report" in str(v) for k, v in flow.items):
        raise ReportError(
            f"{source_file or 'the file'} is not an OBDLink diagnostic report"
        )
    report = DiagReport(hashlib.sha256(text.encode()).hexdigest()[:12], source_file)
    near = name_date(source_file)
    seqs: dict[tuple, int] = {}

    def value(ecu, section, key, raw, unit=None, numeric=True):
        n = (ecu, section, key)
        seqs[n] = seqs.get(n, 0) + 1
        num = number(raw) if numeric else None
        shown = raw if num is None else (raw or "").replace(",", ".")
        report.values.append((ecu, section, seqs[n], key, shown, num, unit or None))

    section = None  # the h2 in force
    ecu = None  # the last h3 under "Monitor Status Report": the engine unit the report is about
    code_list = None
    codes_section_said_none = False
    codes_section_seen = False
    frame_rows: list[tuple[str, str, str | None]] = []
    for kind, item in flow.items:
        if kind == "h1":
            continue
        if kind == "h2":
            section = str(item)
            code_list = None
            if section.lower().startswith("trouble code"):
                codes_section_seen = True
            continue
        if kind == "h3":
            if section and section.lower().startswith("monitor status"):
                ecu = str(item)
            elif section and section.lower().startswith("trouble code"):
                code_list = _list_of(str(item)) or code_list
            continue
        if kind == "text":
            line = str(item)
            if section is None:
                k, _, v = line.partition(":")
                if not v:
                    continue
                k, v = k.strip(), v.strip()
                if k == "Date":
                    report.taken_at = phone_datetime(v, near)
                elif k == "VIN":
                    report.vin = v or None
                elif k in ("Year", "Make", "Model", "Option"):
                    value(None, "Vehicle", k, v, numeric=k == "Year")
            elif section.lower().startswith("monitor status"):
                if line.startswith("MIL"):
                    on = line.split()[-1].lower() == "on"
                    report.values.append(
                        (
                            ecu,
                            "Monitor status",
                            1,
                            "MIL",
                            "On" if on else "Off",
                            1.0 if on else 0.0,
                            None,
                        )
                    )
                elif ":" in line:
                    k, _, v = line.partition(":")
                    value(
                        ecu,
                        "Monitor status",
                        k.strip(),
                        v.strip(),
                        numeric=k.strip().startswith("Number"),
                    )
                else:
                    value(ecu, "Monitor status", "Readiness", line, numeric=False)
            elif section.lower().startswith("trouble code"):
                if "there are no" in line.lower():
                    codes_section_said_none = True
                    continue
                code_list = _list_of(line) or code_list
                for code in DTC_RE.findall(line):
                    report.dtcs.append((code_list or "stored", ecu, code, None, None))
            elif section.lower().startswith("mode $02"):
                for code in DTC_RE.findall(line):
                    frame_rows.append(("DTC", code, None))
            continue
        table: _Table = item  # type: ignore[assignment]
        if not table.rows:
            continue
        head, body = table.rows[0], table.rows[1:]
        low = (section or "").lower()
        if low.startswith("monitor status"):
            for r in body:
                if len(r) >= 3:
                    value(ecu, "Monitor status", r[0], r[2], numeric=False)
        elif low.startswith("trouble code"):
            for r in table.rows:
                for cell in r:
                    lst = _list_of(cell)
                    if lst and not DTC_RE.search(cell):
                        code_list = lst
                codes = [c for cell in r for c in DTC_RE.findall(cell)]
                for code in codes[:1]:
                    report.dtcs.append((code_list or "stored", ecu, code, None, None))
        elif low.startswith(("mode $01", "mode $02")):
            for r in body:
                if len(r) < 3:
                    continue
                pid_m = PID_RE.search(r[0])
                desc = r[1]
                raw = r[2]
                unit = r[3] if len(r) > 3 else None
                if low.startswith("mode $01"):
                    if (
                        not pid_m
                        or pid_m[1].upper() in NOT_READINGS
                        or desc.lower().endswith("supported")
                    ):
                        if pid_m:
                            value(
                                None,
                                "Mode 01",
                                f"01.{pid_m[1].upper()} {desc}",
                                raw,
                                unit,
                                numeric=False,
                            )
                        continue
                    value(None, "Mode 01", f"01.{pid_m[1].upper()} {desc}", raw, unit)
                else:
                    key = f"01.{pid_m[1].upper()} {desc}" if pid_m else desc
                    frame_rows.append((key, raw, unit or None))
        elif low.startswith("mode $05"):
            for r in body:
                if len(r) >= 2:
                    value(None, "Mode 05", r[0], r[1], numeric=False)
        elif low.startswith("mode $06"):
            for r in body:
                if len(r) < 7:
                    continue
                mid, tid = MID_RE.match(r[0]), TID_RE.match(r[1])
                mid_s = f"{mid[1].upper()} {mid[2].strip()}" if mid else r[0]
                tid_s = f"{tid[1].upper()} {_short(tid[2])}" if tid else r[1]
                report.obd_tests.append(
                    (
                        ecu,
                        mid_s,
                        tid_s,
                        number(r[3]),
                        number(r[4]),
                        number(r[2]),
                        r[5] or None,
                    )
                )
        elif low.startswith("mode $09"):
            names = [h.lower() for h in head]
            if "counter" in names:
                for r in body:
                    if len(r) >= 4:
                        value(r[0], "In-use performance", f"{r[1]} {r[2]}", r[3])
            else:
                for r in body:
                    if len(r) >= 2:
                        numeric = False
                        value(None, "Mode 09", r[0], r[1], numeric=numeric)
                        if (
                            r[0].lower().startswith("vehicle identification")
                            and not report.vin
                        ):
                            report.vin = r[1] or None
    if codes_section_seen and not codes_section_said_none and not report.dtcs:
        raise ReportError(
            f"{source_file or 'the report'}: its trouble-code section lists codes this dashboard cannot read; "
            "nothing was loaded (please keep the file: the reader needs it)"
        )
    if frame_rows:
        code = next((v for k, v, _ in frame_rows if k == "DTC"), None)
        for k, raw, unit in frame_rows:
            if k == "DTC":
                continue
            num = number(raw)
            shown = raw if num is None else raw.replace(",", ".")
            report.snapshots.append((ecu, code, None, None, "1", k, shown, num, unit))
    # one code in several lists is one row per list (a stored code can also be permanent)
    report.dtcs = list(dict.fromkeys(report.dtcs))
    if report.taken_at is None:
        raise ReportError(f"{source_file or 'the report'} has no date")
    return report


def _short(text: str) -> str:
    """A test's description without its long parenthesis: "EWMA (Exponential ...) misfire counts" -> "EWMA misfire
    counts"."""
    return " ".join(re.sub(r"\([^()]*\)", "", text).split())


def parse_report_file(path: Path) -> DiagReport:
    try:
        text = path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError as e:
        raise ReportError(f"{path.name} is not an OBDLink diagnostic report") from e
    return parse_report_text(text, path.name)
