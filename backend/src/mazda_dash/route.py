"""The route of a logged drive, for its map on the Mac (PLAN.md M79).

The positions are the phone's GPS rows (kind 10) of the drive's own ``.dlg`` file, **read when the map is asked for
and never stored**: the loader that fills the database (``ingest/obd_loader.py``) keeps skipping them, so no table,
view, data pack, golden or sample ever holds a position. Only the Python API answers this (the phone has no twin).

A fix is one pass (``Frame``) of the GPS rows: latitude, longitude and the phone's horizontal accuracy. A fix with
no position, a position of 0/0, or an accuracy over ``MAX_ACCURACY_M`` is left out. The first and last
``route_privacy_m`` metres of the drive (the model's ``settings.yaml``) are cut off before anything is returned."""

import math
import sqlite3
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path

from .ingest.obd_loader import TICKS_PER_SECOND, DlgError, _open, _vin, trip_key

GPS = 10  # the phone's GPS rows in a .dlg
MAX_ACCURACY_M = 50.0  # a fix less accurate than this is left out of the line
EARTH_M = 6_371_008.8  # mean radius


@dataclass(frozen=True)
class Fix:
    t_s: float  # seconds from the start of the drive (the clock of obd_readings.t_s)
    lat: float
    lon: float
    accuracy_m: float | None


def _start(con: sqlite3.Connection) -> int | None:
    """The moment logging started, as ``read_dlg`` takes it (so the times match the readings')."""
    try:
        found = con.execute(
            "SELECT min(Time) FROM EventEntry WHERE EventType = 0"
        ).fetchone()
        if found and found[0] is not None:
            return found[0]
    except sqlite3.DatabaseError:
        pass
    return con.execute("SELECT min(Time) FROM PidDataEntry").fetchone()[0]


def dlg_trip_id(path: Path) -> str | None:
    """The trip id of a log (the same as the loader's), or None when it is not a readable trip log."""
    try:
        con = _open(path)
    except DlgError:
        return None
    try:
        start = _start(con)
        return trip_key(_vin(con), start) if start is not None else None
    finally:
        con.close()


def find_log(
    data_dir: Path, trip_id: str, source_file: str | None = None
) -> Path | None:
    """The ``.dlg`` of a drive under the model's data folder: the file named as when it was loaded first, then any
    other (it may have been renamed or moved), matched by its trip id."""
    if not data_dir.is_dir():
        return None
    logs = sorted(data_dir.rglob("*.dlg"))
    named = [p for p in logs if p.name == source_file]
    for path in named + [p for p in logs if p not in named]:
        if dlg_trip_id(path) == trip_id:
            return path
    return None


def read_fixes(path: Path) -> list[Fix]:
    """Every usable GPS fix of a log, in time order. Nothing else of the file is read."""
    con = _open(path)
    try:
        start = _start(con)
        if start is None:
            return []
        names = {
            uid: name
            for uid, name in con.execute(
                "SELECT UniqueId, PidName FROM PidMetadataEntry WHERE PidType = ?",
                [GPS],
            )
        }
        by_frame: dict[int, dict] = {}
        for uid, frame, ticks, value in con.execute(
            "SELECT UniqueId, Frame, Time, Value FROM PidDataEntry WHERE PidType = ? ORDER BY Time, UniqueId",
            [GPS],
        ):
            if value is None or not math.isfinite(value):
                continue
            fix = by_frame.setdefault(frame, {"ticks": ticks})
            fix["ticks"] = min(fix["ticks"], ticks)
            fix[names.get(uid, uid)] = value
    finally:
        con.close()
    out = []
    for fix in sorted(by_frame.values(), key=lambda f: f["ticks"]):
        lat, lon = fix.get("Latitude"), fix.get("Longitude")
        accuracy = fix.get("Horz Accuracy")
        if lat is None or lon is None or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        if lat == 0 and lon == 0:
            continue
        if accuracy is not None and accuracy > MAX_ACCURACY_M:
            continue
        out.append(
            Fix(round((fix["ticks"] - start) / TICKS_PER_SECOND, 3), lat, lon, accuracy)
        )
    return out


def metres(a: Fix, b: Fix) -> float:
    """The distance between two fixes (haversine)."""
    p1, p2 = math.radians(a.lat), math.radians(b.lat)
    dp, dl = p2 - p1, math.radians(b.lon - a.lon)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_M * math.asin(min(1.0, math.sqrt(h)))


def without_ends(fixes: list[Fix], privacy_m: float) -> tuple[list[Fix], float]:
    """The fixes with the first and last ``privacy_m`` metres of the route left out; also the route's length."""
    if not fixes:
        return [], 0.0
    along = [0.0]
    for a, b in pairwise(fixes):
        along.append(along[-1] + metres(a, b))
    total = along[-1]
    if privacy_m <= 0:
        return fixes, total
    kept = [
        f
        for f, d in zip(fixes, along, strict=True)
        if privacy_m <= d <= total - privacy_m
    ]
    return kept, total
