"""The owner's own 3D model (PLAN.md M73): the maths, mesh.yaml, the route, the model list and the pack.

Blender is not needed here: the conversion's pure parts are in ``carmesh/core.py``; a tiny stand-in file is
served (the route sends the bytes as they are)."""

import json
import re
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from mazda_dash.api.app import app
from mazda_dash.carmesh.config import MeshConfigError, load_mesh_config
from mazda_dash.carmesh.core import (
    MESH_PARTS,
    TONES,
    frame_matrix,
    in_box,
    parse_axis,
    recentre_offset,
    suggest_part,
    to_frame,
    tone_of,
)
from mazda_dash.models import load_registry
from mazda_dash.pack import MESH_IN_PACK, build_pack, mesh_file, model_info
from mazda_dash.pack import main as pack_main

REPO = Path(__file__).resolve().parents[2]
GLB = b"glTF\x02\x00\x00\x00 a stand-in for car.glb"

# ---- the maths ----


def test_axes():
    assert (
        parse_axis("-x") == (0, -1)
        and parse_axis("+Z") == (2, 1)
        and parse_axis("y") == (1, 1)
    )
    with pytest.raises(ValueError, match="not an axis"):
        parse_axis("-w")
    # Blender's own frame turned into the project's: front -y, up +z, right -x (the bought CX-5)
    rows = frame_matrix("-y", "+z", "-x")
    assert to_frame((1.0, -2.0, 0.5), rows, 1.0) == (2.0, 0.5, -1.0)
    assert to_frame((1000.0, 0.0, 0.0), frame_matrix("+x", "+z", "-y"), 0.001) == (
        1.0,
        0.0,
        0.0,
    )


def test_a_frame_that_would_mirror_the_car_is_refused():
    with pytest.raises(ValueError, match="mirror"):
        frame_matrix("+x", "+z", "+y")
    with pytest.raises(ValueError, match="different axes"):
        frame_matrix("+x", "+x", "+y")


def test_recentre_and_boxes():
    assert recentre_offset((-2.0, -0.1, -1.0), (2.4, 1.6, 0.8)) == pytest.approx(
        (-0.2, 0.1, 0.1)
    )
    assert in_box((1.0, 0.5, -0.8), {"x": [0, 3], "side": "left"})
    assert not in_box((1.0, 0.5, 0.8), {"x": [0, 3], "side": "left"})
    assert not in_box((-1.0, 0.5, -0.8), {"x": [0, 3]})
    assert in_box((5.0, 5.0, 5.0), None)


def test_tones_from_material_names():
    assert [tone_of(n) for n in ("Car paint", "GlassBlack", "Tire", "MetallicBlack02_Pl", "front_white_light", "wire_141007058")] == [
        "body", "glass", "tire", "trim", "lamp", "body",
    ]  # fmt: skip
    assert tone_of("Mirror") == "glass"


def test_suggestions_from_where_a_piece_sits():
    car = (4.7, 1.68, 1.86)
    assert suggest_part((1.4, 0.36, -0.85), (0.72, 0.72, 0.04), *car) == "wheel_fl"
    assert suggest_part((-1.4, 0.36, 0.85), (0.72, 0.72, 0.04), *car) == "wheel_rr"
    assert (
        suggest_part((0.31, 0.77, -0.86), (1.12, 0.77, 0.14), *car) == "door_front_left"
    )
    assert (
        suggest_part((-0.73, 0.79, 0.84), (1.15, 0.79, 0.17), *car) == "door_rear_right"
    )
    assert suggest_part((1.64, 1.05, 0.0), (1.14, 0.24, 1.59), *car) == "hood"
    assert suggest_part((-2.19, 1.16, 0.0), (0.3, 0.16, 1.42), *car) == "trunk"
    assert suggest_part((0.0, 1.6, 0.0), (1.9, 0.1, 1.2), *car) is None  # the roof
    assert (
        suggest_part((1.38, 0.36, 0.89), (0.06, 0.06, 0.01), *car) is None
    )  # a wheel nut, not a door


def test_the_lists_match_the_frontend():
    text = (REPO / "frontend" / "src" / "car3d" / "mesh.ts").read_text()

    def listed(name):
        body = re.search(
            rf"export const {name} = \[(.*?)\] as const", text, re.DOTALL
        ).group(1)
        return tuple(re.findall(r"'([a-z_]+)'", body))

    assert listed("MESH_PARTS") == MESH_PARTS and listed("TONES") == TONES


# ---- mesh.yaml ----


def folder(tmp_path: Path, text: str) -> Path:
    (tmp_path / "car.obj").write_text("o x\n")
    (tmp_path / "scene.max").write_text("x")
    (tmp_path / "mesh.yaml").write_text(text)
    return tmp_path


GOOD = """
source: car.obj
axes: {front: -x, up: +z, right: +y}
unit_m: 0.001
hide: [interior]
tones: {glass: [windshield]}
parts:
  door_front_left: [front_left_door]
  wheel_fl:
    - {piece: [tire, rim], box: {x: [0, 3], side: left}}
  door_rear_left:
    - {piece: side_glass, box: {x: [-2, -0.3]}, faces: true}
"""


def test_a_good_file(tmp_path):
    cfg = load_mesh_config(folder(tmp_path, GOOD))
    assert cfg.unit_m == 0.001 and cfg.budget == 150_000
    assert [p.piece for p in cfg.parts["wheel_fl"]] == ["tire", "rim"]
    assert cfg.parts["door_rear_left"][0].faces
    job = cfg.job()
    assert job["parts"]["wheel_fl"][0] == {
        "piece": "tire",
        "box": {"x": [0.0, 3.0], "side": "left"},
        "faces": False,
    }
    assert job["source"].endswith("car.obj") and json.dumps(job)
    assert cfg.pieces_named() == {
        "interior",
        "windshield",
        "front_left_door",
        "tire",
        "rim",
        "side_glass",
    }
    assert cfg.glb_path == tmp_path / "car.glb"


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (("unit_m: 0.001", "unit_m: 0.001\ncolour: red"), "unknown key"),
        (("source: car.obj", "source: scene.max"), "3ds Max"),
        (("source: car.obj", "source: gone.obj"), "not found"),
        (("source: car.obj", "source: ../car.obj"), "inside"),
        (
            ("{front: -x, up: +z, right: +y}", "{front: -x, up: +z, right: -y}"),
            "mirror",
        ),
        (
            ("{front: -x, up: +z, right: +y}", "{front: -x, up: +z}"),
            "front, up and right",
        ),
        (("unit_m: 0.001", "unit_m: 0"), "unit_m"),
        (("unit_m: 0.001", "unit_m: 0.001\nbudget: 10"), "budget"),
        (("door_front_left:", "door_driver:"), "is not one of"),
        (
            ("tones: {glass: [windshield]}", "tones: {chrome: [windshield]}"),
            "is not one of",
        ),
        (
            (
                "tones: {glass: [windshield]}",
                "tones: {glass: [windshield], lamp: [windshield]}",
            ),
            "two tones",
        ),
        (("hide: [interior]", "hide: [front_left_door]"), "both hidden"),
        (
            (
                "door_front_left: [front_left_door]",
                "door_front_left: [front_left_door]\n  hood: [front_left_door]",
            ),
            "given to",
        ),
        (("box: {x: [0, 3], side: left}", "box: {x: [3, 0]}"), "low, high"),
        (("box: {x: [0, 3], side: left}", "box: {side: top}"), "left or right"),
        (("box: {x: [0, 3], side: left}", "box: {w: [0, 1]}"), "unknown key"),
        (("faces: true", "faces: yes please"), "true or false"),
    ],
)
def test_a_broken_file_says_what_to_fix(tmp_path, change, message):
    old, new = change
    assert old in GOOD
    with pytest.raises(MeshConfigError, match=message):
        load_mesh_config(folder(tmp_path, GOOD.replace(old, new, 1)))


def test_a_colour_for_some_loose_parts_of_a_piece(tmp_path):
    """The pane of a door that is one piece: glass in the box, the rest of the piece as it was (M88)."""
    text = GOOD.replace(
        "{glass: [windshield]}",
        "{glass: [windshield, {piece: front_left_door, box: {y: [1.3, 1.5]}}], body: [front_left_door]}",
    )
    cfg = load_mesh_config(folder(tmp_path, text))
    assert cfg.job()["tones"]["glass"][1] == {
        "piece": "front_left_door",
        "box": {"y": [1.3, 1.5]},
        "faces": False,
    }
    with pytest.raises(MeshConfigError, match=r"tones.glass\[1\].box: unknown key"):
        load_mesh_config(folder(tmp_path, text.replace("box: {y", "box: {h")))


def test_no_file(tmp_path):
    with pytest.raises(MeshConfigError, match="car-mesh-inspect"):
        load_mesh_config(tmp_path)


# ---- the route, the model list and the pack ----


@pytest.fixture
def root(tmp_path, monkeypatch):
    """Two models; only cx60 has a car.glb."""
    (tmp_path / "config" / "models").mkdir(parents=True)
    (tmp_path / "config" / "models.yaml").write_text("models: [cx5, cx60]\n")
    for i in ("cx5", "cx60"):
        d = tmp_path / "config" / "models" / i
        d.mkdir()
        (d / "model.yaml").write_text(
            f"id: {i}\nname: Mazda {i.upper()}\n"
            + ("default: true\n" if i == "cx5" else "")
        )
    (tmp_path / "models3d" / "cx60").mkdir(parents=True)
    (tmp_path / "models3d" / "cx60" / "car.glb").write_bytes(GLB)
    (tmp_path / "models3d" / "cx5").mkdir(
        parents=True
    )  # bought files, but no car.glb made yet
    monkeypatch.setenv("MAZDA_ROOT", str(tmp_path))
    monkeypatch.delenv("MAZDA_DB", raising=False)
    monkeypatch.delenv("MAZDA_DB_PREFIX", raising=False)
    monkeypatch.delenv("MAZDA_DEMO_MESH", raising=False)
    return tmp_path


def test_the_route_serves_only_that_models_file(root):
    client = TestClient(app)
    r = client.get("/api/car-mesh", params={"model": "cx60"})
    assert r.status_code == 200 and r.content == GLB
    assert r.headers["content-type"] == "model/gltf-binary"
    # the default model has none: never the other model's
    for params in ({}, {"model": "cx5"}):
        r = client.get("/api/car-mesh", params=params)
        assert r.status_code == 404 and "make car-mesh" in r.json()["detail"]
    assert client.get("/api/car-mesh", params={"model": "cx9"}).status_code == 404
    assert {m["id"]: m["mesh"] for m in client.get("/api/models").json()} == {
        "cx5": False,
        "cx60": True,
    }


def test_never_under_a_database_override(root, monkeypatch):
    """Tests and the goldens answer another database: the owner's file must not end up in what they record."""
    monkeypatch.setenv("MAZDA_DB", str(root / "other.duckdb"))
    client = TestClient(app)
    assert client.get("/api/car-mesh", params={"model": "cx60"}).status_code == 404
    assert not any(m["mesh"] for m in client.get("/api/models").json())


def test_never_in_the_demo(root, monkeypatch):
    monkeypatch.setenv("MAZDA_DB_PREFIX", "demo-")
    reg = load_registry(root)
    assert all(m.mesh_dir is None and m.mesh_path is None for m in reg.models)
    assert (
        TestClient(app).get("/api/car-mesh", params={"model": "cx60"}).status_code
        == 404
    )
    # unless asked on this machine (the screenshots): served by the local API like the owner's own
    monkeypatch.setenv("MAZDA_DEMO_MESH", "1")
    assert load_registry(root).get("cx60").mesh_path is not None
    assert TestClient(app).get("/api/car-mesh", params={"model": "cx60"}).content == GLB


@pytest.fixture
def sample_db(tmp_path_factory):
    from mazda_dash.ingest import ingest

    db = tmp_path_factory.mktemp("db") / "s.duckdb"
    ingest(
        REPO / "sample_data" / "cx60",
        db,
        REPO / "config" / "models" / "cx60" / "codes",
        REPO / "sample_data" / "cx60" / "settings.yaml",
    )
    return db


def test_a_pack_leaves_the_file_out_unless_asked(root, sample_db):
    """Its licence forbids giving the model away and a pack is a zip anyone can open: only on request."""
    cx60 = load_registry(root).get("cx60")
    out = sample_db.with_suffix(".cx5pack")
    assert build_pack(sample_db, out, model=cx60)["model"]["mesh"] is False
    with zipfile.ZipFile(out) as z:
        assert MESH_IN_PACK not in z.namelist()
    manifest = build_pack(sample_db, out, model=cx60, mesh=mesh_file(cx60, root))
    assert manifest["model"]["mesh"] is True and model_info(cx60)["mesh"] is False
    with zipfile.ZipFile(out) as z:
        assert z.read(MESH_IN_PACK) == GLB


def test_the_command_line_option(root, sample_db, monkeypatch, capsys):
    out = root / "mine.cx5pack"
    pack_main(
        [
            "--model",
            "cx60",
            "--root",
            str(root),
            "--db",
            str(sample_db),
            "--out",
            str(out),
            "--with-mesh",
        ]
    )
    with zipfile.ZipFile(out) as z:
        assert MESH_IN_PACK in z.namelist()
    assert "for your own phone only" in capsys.readouterr().out
    pack_main(
        [
            "--model",
            "cx60",
            "--root",
            str(root),
            "--db",
            str(sample_db),
            "--out",
            str(out),
        ]
    )
    with zipfile.ZipFile(out) as z:
        assert MESH_IN_PACK not in z.namelist()
    # the demo's models have no mesh_dir, but a demo pack for the owner's own phone may still take the file
    monkeypatch.setenv("MAZDA_DB_PREFIX", "demo-")
    pack_main(
        [
            "--model",
            "cx60",
            "--root",
            str(root),
            "--db",
            str(sample_db),
            "--out",
            str(out),
            "--with-mesh",
        ]
    )
    with zipfile.ZipFile(out) as z:
        assert z.read(MESH_IN_PACK) == GLB
    # a model without car.glb says what to do
    with pytest.raises(SystemExit, match="make car-mesh MODEL=cx5"):
        pack_main(
            [
                "--model",
                "cx5",
                "--root",
                str(root),
                "--db",
                str(sample_db),
                "--out",
                str(out),
                "--with-mesh",
            ]
        )
