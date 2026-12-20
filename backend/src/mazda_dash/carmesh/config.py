"""``models3d/<id>/mesh.yaml``: how to turn the owner's bought 3D model into ``car.glb`` (PLAN.md M73).

The file sits next to the bought files and is gitignored with them: it describes the owner's file, not the
project. A strict loader, like the other configuration files: an unknown key, part or tone fails loudly.

    source: export/OBJ low poly.obj     # the file to convert, relative to this folder
    axes: {front: -x, up: +y, right: -z} # the source's axes, as Blender reads the file
    unit_m: 0.001                        # metres per source unit
    budget: 150000                       # triangles at most in car.glb
    hide: [interior, plate]              # pieces left out
    tones: {glass: [windshield]}         # a colour for pieces, or for loose parts of one as under `parts`
                                         # (otherwise from the material's name)
    parts:                               # the parts the dashboard shows a state for
      door_front_left: [front_left_door] # whole pieces...
      wheel_fl:                          # ...or the loose parts of a piece whose centre is inside a box
        - {piece: Object_101, box: {x: [0.5, 3], side: left}}  # (metres, project axes: front +x, up +y,
      door_front_left:                                         #  right +z, centred), or with faces: true
        - {piece: Object_160, box: {x: [-0.29, 2], side: left}, faces: true}  # each face's centre
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import yaml

from .core import MESH_PARTS, TONES, frame_matrix

MESH_FILE = "mesh.yaml"
GLB_FILE = "car.glb"
# what Blender can open; the shops' .max needs 3ds Max (use their OBJ or FBX export instead)
SOURCES = (".blend", ".fbx", ".obj", ".glb", ".gltf")
_KEYS = {"source", "axes", "unit_m", "budget", "hide", "tones", "parts"}
_BOX_KEYS = {"x", "y", "z", "side"}
DEFAULT_BUDGET = 150_000


class MeshConfigError(ValueError):
    """mesh.yaml is wrong; the message says what to fix."""


@dataclass(frozen=True)
class Pick:
    """Faces of one piece of the model (all of them without a box)."""

    piece: str
    box: dict | None = None
    # with a box: test each face's centre instead of each loose part's (to cut one shell, a window across two doors)
    faces: bool = False

    def as_dict(self) -> dict:
        return {"piece": self.piece, "box": self.box, "faces": self.faces}


@dataclass(frozen=True)
class MeshConfig:
    folder: Path
    source: Path
    axes: dict[str, str]
    unit_m: float
    budget: int
    hide: tuple[str, ...] = ()
    tones: dict[str, tuple[Pick, ...]] = field(default_factory=dict)
    parts: dict[str, tuple[Pick, ...]] = field(default_factory=dict)

    @property
    def glb_path(self) -> Path:
        return self.folder / GLB_FILE

    def pieces_named(self) -> set[str]:
        named = set(self.hide)
        for picks in (*self.tones.values(), *self.parts.values()):
            named.update(p.piece for p in picks)
        return named

    def job(self) -> dict:
        """What the Blender script needs, as plain JSON."""
        return {
            "source": str(self.source),
            "axes": self.axes,
            "unit_m": self.unit_m,
            "budget": self.budget,
            "hide": list(self.hide),
            "tones": {k: [p.as_dict() for p in v] for k, v in self.tones.items()},
            "parts": {k: [p.as_dict() for p in v] for k, v in self.parts.items()},
        }


def _range(path: Path, where: str, value) -> list[float]:
    if (
        not isinstance(value, list)
        or len(value) != 2
        or not all(
            isinstance(v, (int, float)) and not isinstance(v, bool) for v in value
        )
        or value[0] > value[1]
    ):
        raise MeshConfigError(f"{path}: {where} must be [low, high] in metres")
    return [float(value[0]), float(value[1])]


def _box(path: Path, where: str, value) -> dict | None:
    if value is None:
        return None
    if not isinstance(value, dict) or not value:
        raise MeshConfigError(f"{path}: {where}.box must be a mapping of x, y, z, side")
    unknown = set(value) - _BOX_KEYS
    if unknown:
        raise MeshConfigError(
            f"{path}: {where}.box: unknown key(s) {', '.join(sorted(unknown))}"
        )
    box: dict = {
        k: _range(path, f"{where}.box.{k}", value[k]) for k in "xyz" if k in value
    }
    if "side" in value:
        if value["side"] not in ("left", "right"):
            raise MeshConfigError(f"{path}: {where}.box.side must be left or right")
        box["side"] = value["side"]
    return box


def _names(path: Path, where: str, value) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(v, str) and v for v in value):
        raise MeshConfigError(f"{path}: {where} must be a list of piece names")
    return tuple(value)


def _picks(path: Path, where: str, picks) -> tuple[Pick, ...]:
    """Piece names, or {piece, box, faces} for some of a piece."""
    if not isinstance(picks, list) or not picks:
        raise MeshConfigError(f"{path}: {where} must be a list of pieces")
    out = []
    for i, p in enumerate(picks):
        here = f"{where}[{i}]"
        if isinstance(p, str) and p:
            out.append(Pick(p))
        elif isinstance(p, dict) and set(p) <= {"piece", "box", "faces"}:
            names = p.get("piece")
            names = [names] if isinstance(names, str) else names
            if (
                not isinstance(names, list)
                or not names
                or not all(isinstance(n, str) and n for n in names)
            ):
                raise MeshConfigError(
                    f"{path}: {here}.piece must be a piece name or a list of them"
                )
            faces = p.get("faces", False)
            if not isinstance(faces, bool):
                raise MeshConfigError(f"{path}: {here}.faces must be true or false")
            box = _box(path, here, p.get("box"))
            out.extend(Pick(n, box, faces) for n in names)
        else:
            raise MeshConfigError(
                f"{path}: {here} must be a piece name or {{piece, box}}"
            )
    return tuple(out)


def load_mesh_config(folder: Path) -> MeshConfig:
    path = folder / MESH_FILE
    try:
        data = yaml.safe_load(path.read_text())
    except FileNotFoundError:
        raise MeshConfigError(
            f"{path} not found: write one (see `make car-mesh-inspect` and the README, 'Use your own 3D model')"
        ) from None
    except yaml.YAMLError as e:
        raise MeshConfigError(f"{path} is not valid YAML: {e}") from e
    if not isinstance(data, dict):
        raise MeshConfigError(f"{path} must contain a mapping")
    unknown = set(data) - _KEYS
    if unknown:
        raise MeshConfigError(f"{path}: unknown key(s) {', '.join(sorted(unknown))}")

    source = data.get("source")
    if not isinstance(source, str) or not source:
        raise MeshConfigError(
            f"{path}: source is required (the bought file, relative to {folder})"
        )
    source_path = (folder / source).resolve()
    if folder.resolve() not in source_path.parents:
        raise MeshConfigError(f"{path}: source must be inside {folder}")
    if source_path.suffix.lower() not in SOURCES:
        hint = (
            " (a 3ds Max file: use the OBJ or FBX export that came with it)"
            if source_path.suffix.lower() == ".max"
            else ""
        )
        raise MeshConfigError(
            f"{path}: source must be one of {', '.join(SOURCES)}{hint}"
        )
    if not source_path.is_file():
        raise MeshConfigError(f"{path}: source {source!r} not found")

    axes = data.get("axes")
    if not isinstance(axes, dict) or set(axes) != {"front", "up", "right"}:
        raise MeshConfigError(
            f"{path}: axes must give front, up and right (for example front: -x)"
        )
    try:
        frame_matrix(str(axes["front"]), str(axes["up"]), str(axes["right"]))
    except ValueError as e:
        raise MeshConfigError(f"{path}: axes: {e}") from None

    unit_m = data.get("unit_m", 1.0)
    if (
        not isinstance(unit_m, (int, float))
        or isinstance(unit_m, bool)
        or not 0 < unit_m <= 100
    ):
        raise MeshConfigError(
            f"{path}: unit_m must be a positive number (0.001 for millimetres)"
        )
    budget = data.get("budget", DEFAULT_BUDGET)
    if (
        not isinstance(budget, int)
        or isinstance(budget, bool)
        or not 5_000 <= budget <= 1_000_000
    ):
        raise MeshConfigError(
            f"{path}: budget must be a number of triangles from 5000 to 1000000"
        )

    hide = _names(path, "hide", data.get("hide", []))
    tones_raw = data.get("tones", {}) or {}
    if not isinstance(tones_raw, dict):
        raise MeshConfigError(f"{path}: tones must be a mapping of tone to piece names")
    tones: dict[str, tuple[Pick, ...]] = {}
    for tone, picks in tones_raw.items():
        if tone not in TONES:
            raise MeshConfigError(
                f"{path}: tones: {tone!r} is not one of {', '.join(TONES)}"
            )
        tones[tone] = _picks(path, f"tones.{tone}", picks)

    parts_raw = data.get("parts", {}) or {}
    if not isinstance(parts_raw, dict):
        raise MeshConfigError(f"{path}: parts must be a mapping of part to pieces")
    parts: dict[str, tuple[Pick, ...]] = {}
    for part, picks in parts_raw.items():
        if part not in MESH_PARTS:
            raise MeshConfigError(
                f"{path}: parts: {part!r} is not one of {', '.join(MESH_PARTS)}"
            )
        parts[part] = _picks(path, f"parts.{part}", picks)

    # a whole piece in two places is a mistake (a box may share a piece between parts: the doors of one skin)
    whole: dict[str, str] = {}
    for part, picks in parts.items():
        for p in picks:
            if p.box is None:
                if p.piece in whole:
                    raise MeshConfigError(
                        f"{path}: the whole of {p.piece!r} is given to {whole[p.piece]} and {part}"
                    )
                whole[p.piece] = part
    for p in hide:
        if p in whole:
            raise MeshConfigError(
                f"{path}: {p!r} is both hidden and part of {whole[p]}"
            )
    seen: dict[str, str] = {}
    for tone, picks in tones.items():
        for n in (p.piece for p in picks if p.box is None):
            if n in seen:
                raise MeshConfigError(
                    f"{path}: {n!r} is given two tones ({seen[n]}, {tone})"
                )
            seen[n] = tone

    return MeshConfig(
        folder,
        source_path,
        {k: str(v) for k, v in axes.items()},
        float(unit_m),
        budget,
        hide,
        tones,
        parts,
    )
