"""The pure maths of converting a bought 3D model (PLAN.md M73).

Standard library only: this file is also imported by the script Blender runs (``blender_job.py``), whose
Python has none of the project's packages. Everything here works on plain tuples, so it is tested without Blender.

The project's axes (the same as ``frontend/src/car3d``): metres, x along the car with the FRONT at +x, y up with
the ground at 0, z across with the car's RIGHT side at +z; the origin is under the middle of the car's length.
"""

from __future__ import annotations

import math
import re

Vec = tuple[float, float, float]

# The parts a model file can give (physical names: which door is the driver's is the app's business, from the
# model's `steering`). Keep equal to MESH_PARTS in frontend/src/car3d/mesh.ts (a frontend test reads this file).
MESH_PARTS = (
    "wheel_fl",
    "wheel_fr",
    "wheel_rl",
    "wheel_rr",
    "door_front_left",
    "door_front_right",
    "door_rear_left",
    "door_rear_right",
    "hood",
    "trunk",
    "fuel",
)
# The neutral colours a piece can be drawn in (never a state colour). Keep equal to TONES in mesh.ts.
TONES = ("body", "glass", "trim", "tire", "lamp")

_AXIS = re.compile(r"([+-]?)([xyz])")


def parse_axis(text: str) -> tuple[int, int]:
    """'-x' -> (index 0, sign -1)."""
    m = _AXIS.fullmatch(text.strip().lower())
    if not m:
        raise ValueError(f"{text!r} is not an axis (one of +x, -x, +y, -y, +z, -z)")
    return "xyz".index(m.group(2)), -1 if m.group(1) == "-" else 1


def frame_matrix(front: str, up: str, right: str) -> tuple[Vec, Vec, Vec]:
    """Rows that turn a source point into the project's axes: (front, up, right) as source axes."""
    rows = []
    used = set()
    for name in (front, up, right):
        index, sign = parse_axis(name)
        if index in used:
            raise ValueError("front, up and right must be three different axes")
        used.add(index)
        row = [0.0, 0.0, 0.0]
        row[index] = float(sign)
        rows.append(tuple(row))
    a, b, c = rows
    # a right-handed frame keeps faces facing out; a mirrored one would turn the car inside out (and swap sides)
    cross = (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )
    if sum(x * y for x, y in zip(cross, c)) < 0:  # front x up must be right
        raise ValueError(
            "front, up and right as given mirror the car (the right side would come out on the left): check the signs"
        )
    return rows[0], rows[1], rows[2]


def to_frame(p: Vec, rows: tuple[Vec, Vec, Vec], unit_m: float) -> Vec:
    return tuple(unit_m * sum(r[i] * p[i] for i in range(3)) for r in rows)  # type: ignore[return-value]


def bounds(points) -> tuple[Vec, Vec]:
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for p in points:
        for i in range(3):
            lo[i] = min(lo[i], p[i])
            hi[i] = max(hi[i], p[i])
    return tuple(lo), tuple(hi)  # type: ignore[return-value]


def recentre_offset(lo: Vec, hi: Vec) -> Vec:
    """What to add to every point so the car stands on the ground, centred along and across."""
    return (-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2)


def in_box(p: Vec, box: dict | None) -> bool:
    """Whether a point (project axes, after recentring) is inside a box of mesh.yaml (missing limits are open)."""
    if not box:
        return True
    for i, key in enumerate("xyz"):
        r = box.get(key)
        if r is not None and not (r[0] <= p[i] <= r[1]):
            return False
    side = box.get("side")
    if side == "right" and p[2] < 0:
        return False
    return not (side == "left" and p[2] > 0)


# How a material's name says what it is (the shops' usual words); the first that matches wins, else body.
_TONE_WORDS = (
    ("glass", ("glass", "window", "windshield", "windscreen", "mirror")),
    ("tire", ("tire", "tyre", "rubber")),
    ("lamp", ("light", "lamp", "chrome", "metallicwhite", "logo", "emblem")),
    (
        "trim",
        (
            "black",
            "plastic",
            "trim",
            "grille",
            "rim",
            "disc",
            "brake",
            "metal",
            "carbon",
        ),
    ),
    ("body", ("paint", "body", "car")),
)


def tone_of(material: str) -> str:
    """The neutral colour a face is drawn in, from its material's name (mesh.yaml `tones` overrides by piece)."""
    name = material.lower().replace(" ", "").replace("_", "")
    for tone, words in _TONE_WORDS:
        if any(w in name for w in words):
            return tone
    return "body"


def suggest_part(
    centre: Vec, size: Vec, length: float, height: float, width: float
) -> str | None:
    """A part a piece of the model may be, from where it sits (project axes, recentred): only a suggestion for
    `make car-mesh-inspect`, which the owner confirms. None when nothing fits."""
    x, y, z = centre
    side = "right" if z > 0 else "left"
    front = "f" if x > 0 else "r"
    # a wheel: low, near a corner, about as tall as it is long
    if (
        y < 0.3 * height
        and abs(x) > 0.2 * length
        and abs(z) > 0.25 * width
        and size[1] > 0.15 * height
    ):
        return f"wheel_{front}{side[0]}"
    # a door skin: on the side, between the wheels, thin across, and door-sized (not a handle or a nut)
    if (
        abs(z) > 0.4 * width
        and abs(x) < 0.3 * length
        and 0.2 * height < y < 0.75 * height
        and size[2] < 0.12 * width
        and size[0] > 0.12 * length
        and size[1] > 0.2 * height
    ):
        return f"door_{'front' if x > 0 else 'rear'}_{side}"
    # the hood: high at the front, across the middle
    if (
        x > 0.22 * length
        and y > 0.45 * height
        and abs(z) < 0.1 * width
        and size[2] > 0.5 * width
    ):
        return "hood"
    # the tailgate: at the back, above the bumper, across the middle
    if (
        x < -0.35 * length
        and y > 0.45 * height
        and abs(z) < 0.1 * width
        and size[2] > 0.5 * width
    ):
        return "trunk"
    return None
