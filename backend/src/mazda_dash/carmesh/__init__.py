"""The owner's own 3D model of a car (PLAN.md M73): ``make car-mesh-inspect`` and ``make car-mesh``.

The bought files stay in ``models3d/<id>/`` (gitignored, never committed, never deployed). Blender, run headless
with scripts in the file switched off, reads them; ``car.glb`` is written next to them, and the API (and the
phone, through the pack) serves that one file.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from ..models import add_model_option, resolve
from .config import MESH_FILE, MeshConfigError, load_mesh_config

BLENDER_PATHS = ("/Applications/Blender.app/Contents/MacOS/Blender",)
JOB = Path(__file__).with_name("blender_job.py")


def find_blender() -> str:
    """$BLENDER, then `blender` on the PATH, then the usual place on a Mac."""
    for candidate in (
        os.environ.get("BLENDER"),
        shutil.which("blender"),
        *BLENDER_PATHS,
    ):
        if candidate and Path(candidate).exists():
            return candidate
    raise SystemExit(
        "Blender not found: install it (brew install --cask blender) or set BLENDER to its path"
    )


def run_blender(job: dict) -> str:
    with tempfile.TemporaryDirectory() as tmp:
        job_path = Path(tmp) / "job.json"
        job_path.write_text(json.dumps(job))
        # --disable-autoexec: scripts saved inside a bought .blend file never run
        cmd = [
            find_blender(),
            "-b",
            "--factory-startup",
            "--disable-autoexec",
            "--python",
            str(JOB),
            "--",
            str(job_path),
        ]
        done = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if (
            done.returncode != 0
            or "Traceback" in done.stderr
            or "Error:" in done.stdout
        ):
            tail = "\n".join((done.stdout + done.stderr).strip().splitlines()[-25:])
            raise SystemExit(f"Blender failed:\n{tail}")
        return done.stdout


def _fmt(v: list[float]) -> str:
    return "(" + ", ".join(f"{x:6.2f}" for x in v) + ")"


def inspect(folder: Path, source: Path | None) -> None:
    job: dict = {"action": "inspect"}
    if (folder / MESH_FILE).exists():
        cfg = load_mesh_config(folder)
        job.update(cfg.job())
        axes_note = "project axes (metres; front +x, up +y, right +z; centred)"
    elif source:
        job["source"] = str(source.resolve())
        job["unit_m"] = 1.0
        axes_note = "as Blender reads the file (x, y, z in the file's units), centred: write mesh.yaml's axes from this"
    else:
        raise SystemExit(
            f"no {folder / MESH_FILE}: give --source <file> to look at a file first"
        )
    with tempfile.TemporaryDirectory() as tmp:
        job["out"] = str(Path(tmp) / "inspect.json")
        run_blender(job)
        found = json.loads(Path(job["out"]).read_text())
    print(f"Positions: {axes_note}. Overall size {_fmt(found['size'])}.\n")
    for p in found["pieces"]:
        print(
            f"{p['piece']:<28} {p['triangles']:>8} triangles  centre {_fmt(p['centre'])}  size {_fmt(p['size'])}  {', '.join(p['materials'])[:60]}"
        )
        for c in p["loose_parts"]:
            hint = f"  -> maybe {c['suggest']}" if c["suggest"] else ""
            print(
                f"    loose part {c['vertices']:>6} vertices  centre {_fmt(c['centre'])}  size {_fmt(c['size'])}{hint}"
            )
        if p["more_loose_parts"]:
            print(f"    ... and {p['more_loose_parts']} more loose parts")
    print(
        "\nSuggestions are only from where a piece sits: check each one before writing it into mesh.yaml."
    )


def convert(folder: Path) -> None:
    cfg = load_mesh_config(folder)
    job = {"action": "convert", **cfg.job()}
    out = cfg.glb_path
    with tempfile.TemporaryDirectory() as tmp:
        job["out"] = str(Path(tmp) / "car.glb")
        stdout = run_blender(job)
        shutil.move(job["out"], out)
    stats = next(
        (
            json.loads(line)
            for line in stdout.splitlines()
            if line.startswith('{"triangles_before"')
        ),
        {},
    )
    size_mb = out.stat().st_size / 1e6
    print(
        f"Wrote {out} ({size_mb:.1f} MB, {stats.get('triangles', '?')} triangles from {stats.get('triangles_before', '?')}, "
        f"{stats.get('objects', '?')} pieces)."
    )
    if size_mb > 8:
        print("That is large for a phone: lower `budget` in mesh.yaml.")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(
        prog="python -m mazda_dash.carmesh", description=__doc__
    )
    ap.add_argument("action", choices=("inspect", "convert"))
    add_model_option(ap)
    ap.add_argument(
        "--source", type=Path, help="inspect: a file to look at before mesh.yaml exists"
    )
    args = ap.parse_args(argv)
    model = resolve(args.model, args.root)
    folder = model.mesh_dir
    if folder is None or not folder.is_dir():
        raise SystemExit(
            f"no folder {args.root / 'models3d' / model.id}: put the bought files there first"
        )
    try:
        if args.action == "inspect":
            inspect(
                folder,
                args.source
                if args.source is None or args.source.is_absolute()
                else folder / args.source,
            )
        else:
            convert(folder)
    except MeshConfigError as e:
        print(e, file=sys.stderr)
        raise SystemExit(1) from None
