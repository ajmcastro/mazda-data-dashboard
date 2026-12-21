"""Every text written in Swift must have its Portuguese (run by `make ios-build`, after the build).

Xcode writes the texts it found next to the compiled files, per target; they are compared with that target's
catalogues (the app's Siri phrases are in AppShortcuts.xcstrings). The texts of the shared engine have their own test
(frontend/src/i18n/phrases.test.ts).
"""

import json
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent / "ios"
builds = root / ".build/xcode/Build/Intermediates.noindex/MazdaDash.build"
TARGETS = {"MazdaDash": ["MazdaDash/Localizable.xcstrings", "MazdaDash/AppShortcuts.xcstrings"], "MazdaWidgets": ["MazdaWidgets/Localizable.xcstrings"],
    "MazdaWatch": ["MazdaWatch/Localizable.xcstrings", "MazdaWatch/AppShortcuts.xcstrings"], "MazdaWatchWidgets": ["MazdaWatchWidgets/Localizable.xcstrings"]}
wrong = False
for target, catalogues in TARGETS.items():
    used = {
        entry["key"]
        for path in builds.glob(f"Debug-*simulator/{target}.build/**/*.stringsdata")
        for table in json.loads(path.read_text()).get("tables", {}).values()
        for entry in table
    }
    if not used:
        sys.exit(f"no texts found for {target} in {builds}: build first")
    # a text of nothing but values ("%@ %@") has nothing to translate
    used = {key for key in used if re.search(r"[A-Za-z]", re.sub(r"%(\d+\$)?(@|l*[du]|f)|\$\{\w+\}", "", key))}
    have = set()
    phrases = set()  # Siri phrases: Xcode lists only some of them, so they are checked for Portuguese only
    for catalogue in catalogues:
        keys = set(json.loads((root / catalogue).read_text())["strings"])
        (phrases if catalogue.endswith("AppShortcuts.xcstrings") else have).update(keys)
    # Xcode adds texts of nothing but values to the catalogues by itself: nothing to translate in them
    have = {key for key in have if re.search(r"[A-Za-z]", re.sub(r"%(\d+\$)?(@|l*[du]|f)|\$\{\w+\}", "", key))}
    missing = sorted(used - have - phrases)
    unused = sorted(have - used)
    for key in missing:
        print(f"{target}: no Portuguese: {key!r}")
    for key in unused:
        print(f"{target}: not used any more: {key!r}")
    wrong |= bool(missing or unused)
sys.exit(1 if wrong else 0)
