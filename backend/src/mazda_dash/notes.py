"""Entries written on the iPhone, iPad or watch, back on the Mac (PLAN.md M92).

The native app shares one file, ``mazda-notes-<day>.json``: fill-ups and service notes, each with an id, the car's
model id and when and where it was made, never a VIN. ``make import-notes FILE=<file>`` lists every entry as
**new**, **already there** or **refused** (with the reason) and writes nothing; ``--add`` adds the new ones (or
``--add <id> ...`` some of them). A fill-up goes to the car's ``fuel_log.yaml``, a service note to its
``service_log.yaml`` through the dashboard's own ``add_service_entry``; both keep the files' comments and never
add an entry the file already has, so a file imported twice adds nothing the second time. Then ``make model``."""

import argparse
import json
import sys
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import yaml

from .model.settings import (
    SERVICE_KINDS,
    add_service_entry,
    fuel_paid,
    service_entries,
    service_entry,
)
from .models import DEFAULT_ROOT, ModelConfigError, Registry, load_registry

FORMAT = 1
FUEL_HEADER = (
    "# What was paid for fuel. One line per fill-up:\n"
    "#   - {date: 2026-05-15, paid: 62.40, litres: 34.1}   # litres is optional\n"
    "# The amounts are in fuel_currency of settings.yaml. Then run `make model`.\n"
)


class NotesError(ValueError):
    """The file cannot be read as notes; the message says why."""


@dataclass(frozen=True)
class Entry:
    id: str
    car: str
    kind: str  # fill_up or service
    day: date | None
    made: str  # where and when, for the listing
    fields: dict
    status: str = "new"  # new, already there, refused
    reason: str = ""

    def line(self) -> str:
        if self.kind == "fill_up":
            litres = self.fields.get("litres")
            what = f"fill-up {self.fields.get('paid')} {self.fields.get('currency') or ''}".rstrip()
            what += f", {litres} l" if litres is not None else ""
        else:
            what = f"{self.fields.get('service_kind')}: {self.fields.get('note')}"
        day = self.day.isoformat() if self.day else "?"
        return f"{self.status:<14} {self.id[:8]}  {self.car:<6} {day}  {what}  ({self.made})"


def read(path: Path) -> list[dict]:
    """The file's entries, as they are; refused when it is not a notes file of this format."""
    if not path.is_file():
        raise NotesError(f"{path}: no such file")
    try:
        data = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as e:
        raise NotesError(
            f"{path}: not a notes file from the Mazda Data app ({e})"
        ) from e
    if (
        not isinstance(data, dict)
        or data.get("format") != FORMAT
        or not isinstance(data.get("entries"), list)
    ):
        raise NotesError(
            f"{path}: not a notes file of format {FORMAT} (a newer app may have written it: update this repository)"
        )
    return data["entries"]


def _day(raw) -> date | None:
    try:
        return date.fromisoformat(str(raw))
    except ValueError:
        return None


def _number(raw, low: float, high: float) -> float | None:
    if (
        isinstance(raw, bool)
        or not isinstance(raw, int | float)
        or not low <= raw <= high
    ):
        return None
    return float(raw)


def judge(raw: dict, registry: Registry) -> Entry:
    """One entry, checked against the car's files: new, already there, or refused with the reason."""
    if not isinstance(raw, dict):
        return Entry("?", "?", "?", None, "", {}, "refused", "not an entry")
    made = ", ".join(str(raw[k]) for k in ("made_on", "made_at") if raw.get(k))
    entry = Entry(
        str(raw.get("id", "?")),
        str(raw.get("car", "?")),
        str(raw.get("kind", "?")),
        _day(raw.get("date")),
        made,
        raw,
    )

    def refused(reason: str) -> Entry:
        return Entry(
            entry.id, entry.car, entry.kind, entry.day, made, raw, "refused", reason
        )

    try:
        model = registry.get(entry.car)
    except (KeyError, ModelConfigError):
        return refused(f"no car {entry.car!r} in config/models.yaml")
    if entry.day is None:
        return refused("no date")
    if entry.kind == "fill_up":
        paid = _number(raw.get("paid"), 0.01, 10_000)
        litres = raw.get("litres")
        if paid is None:
            return refused("the amount paid must be a number")
        if litres is not None and _number(litres, 0.1, 500) is None:
            return refused("the litres must be a number")
        settings = model.config_dir / "settings.yaml"
        data = yaml.safe_load(settings.read_text()) if settings.exists() else {}
        currency = (data or {}).get("fuel_currency")
        if not currency:
            return refused(
                f"{settings} has no fuel_currency: set it, with a fuel price, first"
            )
        if raw.get("currency") and raw["currency"] != currency:
            return refused(
                f"paid in {raw['currency']}, but the car's fuel_currency is {currency}"
            )
        have = fuel_paid(model.config_dir / "fuel_log.yaml")
        mine = (entry.day, paid, None if litres is None else float(litres))
        if mine in have:
            return Entry(
                entry.id, entry.car, entry.kind, entry.day, made, raw, "already there"
            )
        return entry
    if entry.kind == "service":
        try:
            checked = service_entry(
                "entry",
                raw.get("date"),
                raw.get("service_kind"),
                raw.get("note"),
                raw.get("odometer_km"),
            )
        except ValueError as e:
            return refused(str(e).removeprefix("entry: "))
        if checked in service_entries(model.config_dir / "service_log.yaml"):
            return Entry(
                entry.id, entry.car, entry.kind, entry.day, made, raw, "already there"
            )
        return entry
    return refused(f"unknown kind {entry.kind!r} (fill_up or service)")


def fuel_line(day: date, paid: float, litres: float | None) -> str:
    text = f"- {{date: {day.isoformat()}, paid: {paid:g}"
    if litres is not None:
        text += f", litres: {litres:g}"
    return text + "}"


def add_fuel_entry(path: Path, day: date, paid: float, litres: float | None) -> bool:
    """Append one payment to ``fuel_log.yaml``, keeping everything that is there. One the file already has is not
    added again (False). The file is checked before and after."""
    if (day, paid, litres) in fuel_paid(path):
        return False
    before = path.read_text() if path.exists() else FUEL_HEADER
    if before and not before.endswith("\n"):
        before += "\n"
    path.write_text(before + fuel_line(day, paid, litres) + "\n")
    fuel_paid(path)  # what was written must read back
    return True


def add(entry: Entry, registry: Registry) -> bool:
    model = registry.get(entry.car)
    f = entry.fields
    if entry.kind == "fill_up":
        litres = None if f.get("litres") is None else float(f["litres"])
        return add_fuel_entry(
            model.config_dir / "fuel_log.yaml", entry.day, float(f["paid"]), litres
        )
    return add_service_entry(
        model.config_dir / "service_log.yaml",
        f["date"],
        f["service_kind"],
        f["note"],
        f.get("odometer_km"),
    )


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument(
        "--file",
        type=Path,
        required=True,
        help="the mazda-notes-<day>.json the app shared",
    )
    ap.add_argument(
        "--add",
        nargs="*",
        metavar="ID",
        help="add the new entries (all of them, or those whose id starts with the given ones)",
    )
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT, help=argparse.SUPPRESS)
    args = ap.parse_args(argv)
    try:
        raw = read(args.file)
    except NotesError as e:
        print(e, file=sys.stderr)
        return 2
    registry = load_registry(args.root)
    entries = [judge(r, registry) for r in raw]
    if not entries:
        print("The file holds no entries.")
        return 0
    for e in entries:
        print(e.line())
        if e.reason:
            print(f"{'':15}{e.reason}")
    if args.add is None:
        new = sum(e.status == "new" for e in entries)
        print(
            f'\nNothing was written. {new} new: add them with ARGS=--add, or some with ARGS="--add <id> ...".'
            if new
            else "\nNothing new to add."
        )
        return 0
    chosen = [
        e
        for e in entries
        if e.status == "new"
        and (not args.add or any(e.id.startswith(p) for p in args.add))
    ]
    added = [e for e in chosen if add(e, registry)]
    cars = sorted({e.car for e in added})
    print(
        f"\nAdded {len(added)}."
        + (
            f" Now run `make model` (cars: {', '.join(cars)}) and make a new data pack."
            if added
            else ""
        )
    )
    unknown = [p for p in args.add if not any(e.id.startswith(p) for e in entries)]
    if unknown:
        print(f"No entry with the id {', '.join(unknown)}.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())


__all__ = [
    "SERVICE_KINDS",
    "Entry",
    "NotesError",
    "add_fuel_entry",
    "judge",
    "main",
    "read",
]
