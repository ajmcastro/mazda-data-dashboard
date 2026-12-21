"""Check that nothing private from your own data is about to be published.

The private values (VINs, positions) are read from your real export files, so they never need
to be written down anywhere. The tool then looks for them in every file git would publish
(tracked files and untracked files that are not ignored) and in the whole git history, and
lists the commit author emails for you to review.

``--data`` is searched recursively, so every model's folder (data/cx5/, data/cx60/, ...) is covered, trip logs
of an OBD adapter (``*.dlg``, M74) included: their VIN is a private value, and a trip log is never published
outside ``sample_data/`` (it holds the route of a drive). The synthetic data in ``sample_data/<model>/`` must hold
only the synthetic VINs and no position, so a sample trip log must have no GPS row.

Usage: python -m mazda_dash.audit --data ../data --repo ..   (exit status 1 when something is found)
"""

import argparse
import csv
import os
import re
import sqlite3
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

VIN_RE = re.compile(r"\bVIN\s+([A-HJ-NPR-Z0-9]{17})\b")
SENSITIVE_COLUMNS = {"vin", "latitude", "longitude"}
# Obviously fake values used by the sample data and tests; never reported.
SAFE = {
    "SAMPLEVIN00000001",
    "SAMPLEVIN00000002",
    "SAMPLEVIN00000003",
    "TESTVIN0000000001",
    "TESTVIN0000000002",
}


@dataclass
class Report:
    tokens: int = 0
    file_hits: list[tuple[str, int, str]] = field(
        default_factory=list
    )  # path, line, masked token
    history_hits: list[tuple[str, str]] = field(
        default_factory=list
    )  # commit, masked token
    bad_files: list[str] = field(default_factory=list)
    sample_tokens: list[str] = field(
        default_factory=list
    )  # private-looking values in sample_data/<model>/ (masked)
    emails: list[str] = field(default_factory=list)

    @property
    def clean(self) -> bool:
        return not (
            self.file_hits or self.history_hits or self.bad_files or self.sample_tokens
        )


# the placeholder the docs and Config.xcconfig show
TEAM_EXAMPLE = "ABCDE12345"
TEAM = re.compile(r"DEVELOPMENT_TEAM\s*=\s*\"?([A-Z0-9]{10})\b")


def mask(token: str) -> str:
    return (
        token if len(token) <= 6 else f"{token[:3]}…{token[-3:]} ({len(token)} chars)"
    )


def collect_tokens(data_dir: Path, extra: list[str]) -> set[str]:
    """Private values found in the raw exports, plus any ``extra`` ones given explicitly."""
    tokens = {t for t in extra if t}
    for path in sorted(data_dir.rglob("*.csv")) if data_dir.exists() else []:
        with path.open(newline="", errors="replace") as f:
            reader = csv.DictReader(f)
            columns = [
                c for c in reader.fieldnames or [] if c.lower() in SENSITIVE_COLUMNS
            ]
            for row in reader:
                tokens.update(row[c] for c in columns if row[c])
    for path in sorted(data_dir.rglob("*.txt")) if data_dir.exists() else []:
        tokens.update(VIN_RE.findall(path.read_text(errors="replace")))
    # the OBDLink app's diagnostic reports (M81) carry the VIN twice
    from .ingest.obdlink_report import (  # here: the ingest imports this module
        is_report,
        parse_report_file,
    )

    for path in sorted(data_dir.rglob("*.html")) if data_dir.exists() else []:
        try:
            vin = parse_report_file(path).vin if is_report(path.name) else None
        except ValueError:
            vin = None
        tokens.update([vin] if vin else [])
    for path in sorted(data_dir.rglob("*.dlg")) if data_dir.exists() else []:
        vin, _ = dlg_private(path)
        tokens.update([vin] if vin else [])
    return {t for t in tokens if t not in SAFE and len(t) >= 5}


def dlg_private(path: Path) -> tuple[str | None, bool]:
    """A trip log's VIN, and whether it holds positions (the phone's GPS, kind 10). An unreadable file has
    neither."""
    try:
        con = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    except sqlite3.Error:
        return None, False
    try:
        vin = con.execute(
            "SELECT Value FROM StringEntry WHERE Key = 'Vin' AND Value <> '' LIMIT 1"
        ).fetchone()
        gps = con.execute(
            "SELECT 1 FROM PidDataEntry WHERE PidType = 10 LIMIT 1"
        ).fetchone()
        return (vin[0].strip() if vin else None), gps is not None
    except sqlite3.Error:
        return None, False
    finally:
        con.close()


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *args], capture_output=True, text=True, check=False
    )
    return result.stdout if result.returncode == 0 else ""


def publishable_files(repo: Path) -> list[Path]:
    out = _git(repo, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
    return [repo / p for p in out.split("\0") if p]


def audit(data_dir: Path, repo: Path, extra: list[str] | None = None) -> Report:
    report = Report()
    tokens = collect_tokens(data_dir, extra or [])
    report.tokens = len(tokens)
    files = publishable_files(repo)
    # the synthetic data of every model must hold only the synthetic VINs and no position: a real value
    # pasted there (or a generator that starts copying one) would be published with the repository
    sample = repo / "sample_data"
    if sample.is_dir():
        report.sample_tokens = sorted(mask(t) for t in collect_tokens(sample, []))
        report.sample_tokens += [
            f"GPS positions in {p.relative_to(repo)}"
            for p in sorted(sample.rglob("*.dlg"))
            if dlg_private(p)[1]
        ]

    for path in files:
        rel = str(path.relative_to(repo))
        # data packs for the phone app (*.cx5pack) hold the VIN too: only gitignored ones are fine; and the
        # owner's bought 3D models (M73) are theirs, never published (models3d/ and any 3D model file)
        if (
            re.search(r"\.(duckdb|wal|cx5pack)$|(^|/)\.env$", rel)
            or rel.startswith(("data/", "models3d/", "maps/"))
            # an offline map file (M79) is the owner's download, never published (and large)
            or rel.lower().endswith(".pmtiles")
            # a trip log (M74) holds a VIN and the route of a drive: only the synthetic ones are published
            or (rel.lower().endswith(".dlg") and not rel.startswith("sample_data/"))
            # the app's CSV trip log (M82) holds the route in plain columns: never published, not even a sample
            or re.search(r"(^|/)csvlog_[^/]*\.csv$", rel, re.IGNORECASE)
            # an OBDLink diagnostic report (M81) holds a VIN: only the synthetic ones are published
            or (
                re.search(r"(^|/)diagnostic report [^/]*\.html$", rel, re.IGNORECASE)
                and not rel.startswith("sample_data/")
            )
            or re.search(
                r"\.(glb|gltf|fbx|obj|blend|blend1|max|3ds|usdz|reality)$",
                rel,
                re.IGNORECASE,
            )
            # the native app (M86–M95): the owner's signing (a profile, a key, the team in Local.xcconfig), test
            # results (they hold screenshots of the owner's screen and room), and pictures outside an asset catalog
            or re.search(
                r"\.(mobileprovision|provisionprofile|p12|p8|cer|certSigningRequest)$",
                rel,
                re.IGNORECASE,
            )
            or rel.endswith("Local.xcconfig")
            or ".xcresult/" in rel
            or (
                rel.startswith("ios/")
                and ".xcassets/" not in rel
                and re.search(r"\.(png|jpe?g|heic|mov|mp4)$", rel, re.IGNORECASE)
            )
        ):
            report.bad_files.append(rel)
            continue
        try:
            text = path.read_text()
        except (UnicodeDecodeError, OSError):
            continue
        for n, line in enumerate(text.splitlines(), 1):
            report.file_hits += [(rel, n, mask(t)) for t in tokens if t in line]
            # a signing team written into the Xcode project (Xcode does it when the project is opened): it belongs in
            # the git-ignored ios/Local.xcconfig only
            team = TEAM.search(line)
            if team and team.group(1) != TEAM_EXAMPLE:
                report.file_hits.append(
                    (rel, n, f"DEVELOPMENT_TEAM {mask(team.group(1))}")
                )

    for token in sorted(tokens):
        commits = _git(
            repo, "log", "--all", f"-S{token}", "--format=%h %s"
        ).splitlines()
        report.history_hits += [(c, mask(token)) for c in commits]

    report.emails = sorted(
        set(_git(repo, "log", "--all", "--format=%an <%ae>").splitlines())
    )
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data", type=Path, default=Path("../data"))
    ap.add_argument("--repo", type=Path, default=Path(".."))
    ap.add_argument(
        "--extra", action="append", default=[], help="another private value to look for"
    )
    args = ap.parse_args()
    extra = [*args.extra, *os.environ.get("AUDIT_EXTRA", "").split(",")]
    report = audit(args.data, args.repo, extra)

    print(f"Looked for {report.tokens} private value(s) taken from {args.data}")
    if report.tokens == 0:
        print("  (no private values found; is --data pointing at your real exports?)")
    for rel in report.bad_files:
        print(
            f"  NOT FOR PUBLISHING: {rel} would be published (data, database or data pack)"
        )
    for token in report.sample_tokens:
        print(
            f"  SAMPLE  sample_data/ holds {token}, which is not one of the synthetic VINs"
        )
    for rel, line, token in report.file_hits:
        print(f"  FILE    {rel}:{line} contains {token}")
    for commit, token in report.history_hits:
        print(f"  HISTORY commit {commit} touches {token}")
    print("Commit authors (check these emails are ones you want public):")
    for e in report.emails:
        print(f"  {e}")
    print("OK: nothing private found" if report.clean else "PROBLEMS FOUND")
    sys.exit(0 if report.clean else 1)


if __name__ == "__main__":
    main()
