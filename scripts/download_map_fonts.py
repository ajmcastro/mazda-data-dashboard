"""Download, once, the label fonts of the drive's map (PLAN.md M79) into maps/fonts/ (git-ignored).

MapLibre draws a map's labels from glyph files (`<font>/<first>-<last>.pbf`, 256 characters each). The Mac serves
these from maps/fonts/ (`GET /api/map/fonts/...`), so the dashboard itself never asks a server for them. This script
fetches the three fonts the Protomaps base map uses from Protomaps' published assets, for the characters of Latin,
Greek and Cyrillic scripts (the first 8,192 code points: Portuguese and English place names and more). A file already
there is kept. Usage (from the repository root): `make map-fonts`."""

import sys
import urllib.parse
import urllib.request
from pathlib import Path

BASE = "https://protomaps.github.io/basemaps-assets/fonts/"
FONTS = ("Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic")
LAST = 8191  # the code points covered: 32 files of 256 per font


def main() -> int:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "maps/fonts")
    fetched = kept = 0
    for font in FONTS:
        folder = out / font
        folder.mkdir(parents=True, exist_ok=True)
        for first in range(0, LAST + 1, 256):
            name = f"{first}-{first + 255}.pbf"
            path = folder / name
            if path.exists() and path.stat().st_size > 0:
                kept += 1
                continue
            url = BASE + urllib.parse.quote(f"{font}/{name}")
            with urllib.request.urlopen(url, timeout=60) as r:  # noqa: S310 (a fixed https address)
                path.write_bytes(r.read())
            fetched += 1
        print(f"{font}: done")
    print(f"{fetched} files fetched, {kept} already there, in {out}/")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
