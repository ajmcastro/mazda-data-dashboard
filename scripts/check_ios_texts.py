"""Every text written in Swift must have its Portuguese (run by `make ios-build`, after the build).

Xcode writes the texts it found next to the compiled files; they are compared with Localizable.xcstrings. The texts of
the shared engine have their own test (frontend/src/i18n/phrases.test.ts).
"""

import json
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent / "ios"
found = root / ".build/xcode/Build/Intermediates.noindex/MazdaDash.build/Debug-iphonesimulator/MazdaDash.build"
used = {
    entry["key"]
    for path in found.rglob("*.stringsdata")
    for table in json.loads(path.read_text()).get("tables", {}).values()
    for entry in table
}
if not used:
    sys.exit(f"no texts found in {found}: build first")
# a text of nothing but values ("%@ %@") has nothing to translate
used = {key for key in used if re.search(r"[A-Za-z]", re.sub(r"%(\d+\$)?(@|l*[du]|f)", "", key))}
have = set(json.loads((root / "MazdaDash/Localizable.xcstrings").read_text())["strings"])
for key in sorted(used - have):
    print(f"no Portuguese: {key!r}")
for key in sorted(have - used):
    print(f"not used any more: {key!r}")
sys.exit(1 if used != have else 0)
