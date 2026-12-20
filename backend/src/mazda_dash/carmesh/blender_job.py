"""Runs INSIDE Blender (``blender -b --factory-startup --disable-autoexec --python blender_job.py -- job.json``),
started by ``python -m mazda_dash.carmesh`` (PLAN.md M73). Blender's Python has numpy but none of the project's
packages, so this file imports only ``core.py`` (by path) and keeps the Blender part thin.

Two jobs:
- ``inspect``: list every piece of the source with its size and position (project axes when mesh.yaml gives
  them) and the loose parts it is made of, with a suggested part for each; written as JSON.
- ``convert``: the faces of the source sorted into the parts of mesh.yaml and neutral tones, reduced to the
  triangle budget, recentred, and written as ``car.glb`` in the project's axes, without textures or UVs.
"""

import json
import math
import sys
from pathlib import Path

import bpy  # type: ignore[import-not-found]
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import core


def load_source(source: str) -> None:
    path = Path(source)
    suffix = path.suffix.lower()
    if suffix == ".blend":
        bpy.ops.wm.open_mainfile(filepath=str(path), load_ui=False)
        return
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if suffix == ".obj":
        bpy.ops.wm.obj_import(filepath=str(path))
    elif suffix == ".fbx":
        bpy.ops.import_scene.fbx(filepath=str(path))
    elif suffix in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=str(path))
    else:
        raise SystemExit(f"cannot read {path.name}")


def pieces():
    """Every drawn mesh of the scene: (name, vertices in world space, polygons, material per polygon)."""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    out = []
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or obj.hide_render:
            continue
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        n = len(mesh.vertices)
        if n == 0 or len(mesh.polygons) == 0:
            evaluated.to_mesh_clear()
            continue
        co = np.empty(n * 3)
        mesh.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        world = np.array(obj.matrix_world)
        co = co @ world[:3, :3].T + world[:3, 3]
        starts = np.empty(len(mesh.polygons), dtype=np.int64)
        totals = np.empty(len(mesh.polygons), dtype=np.int64)
        mesh.polygons.foreach_get("loop_start", starts)
        mesh.polygons.foreach_get("loop_total", totals)
        loops = np.empty(len(mesh.loops), dtype=np.int64)
        mesh.loops.foreach_get("vertex_index", loops)
        mats = np.empty(len(mesh.polygons), dtype=np.int64)
        mesh.polygons.foreach_get("material_index", mats)
        names = [s.material.name if s.material else "" for s in obj.material_slots] or [
            ""
        ]
        material = [names[min(i, len(names) - 1)] for i in mats]
        polys = [loops[s : s + t] for s, t in zip(starts, totals)]
        out.append((obj.name, co, polys, material))
        evaluated.to_mesh_clear()
    return out


def frame(job):
    axes = job.get("axes") or {"front": "+x", "up": "+z", "right": "-y"}
    rows = np.array(core.frame_matrix(axes["front"], axes["up"], axes["right"]))
    return rows * float(job.get("unit_m", 1.0))


def box_mask(centres: np.ndarray, box) -> np.ndarray:
    """core.in_box for many points at once (keep the two the same)."""
    keep = np.ones(len(centres), dtype=bool)
    if not box:
        return keep
    for i, key in enumerate("xyz"):
        r = box.get(key)
        if r is not None:
            keep &= (centres[:, i] >= r[0]) & (centres[:, i] <= r[1])
    if box.get("side") == "right":
        keep &= centres[:, 2] >= 0
    if box.get("side") == "left":
        keep &= centres[:, 2] <= 0
    return keep


def loose_parts(n_verts: int, polys) -> np.ndarray:
    """A label per vertex: which connected piece it is in (union-find over the polygons' edges)."""
    parent = np.arange(n_verts)

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for p in polys:
        r0 = find(p[0])
        for v in p[1:]:
            r = find(v)
            if r != r0:
                parent[r] = r0
    return np.array([find(v) for v in range(n_verts)])


def loose_part_centres(co: np.ndarray, polys) -> np.ndarray:
    """For each polygon, the centre of the box around the loose part it belongs to: a box in mesh.yaml takes
    whole loose parts (a door skin, one tire), so a part never ends up cut where two pieces overlap."""
    labels = loose_parts(len(co), polys)
    centre = {}
    for label in np.unique(labels):
        pts = co[labels == label]
        centre[label] = (pts.min(0) + pts.max(0)) / 2
    return np.array([centre[labels[p[0]]] for p in polys])


def transformed(job, found):
    """The pieces in project axes, recentred on the pieces that are drawn."""
    m = frame(job)
    hide = set(job.get("hide", []))
    moved = [(name, co @ m.T, polys, mat) for name, co, polys, mat in found]
    drawn = [co for name, co, _, _ in moved if name not in hide]
    allv = np.concatenate(drawn) if drawn else np.zeros((1, 3))
    offset = np.array(core.recentre_offset(tuple(allv.min(0)), tuple(allv.max(0))))
    return [
        (name, co + offset, polys, mat) for name, co, polys, mat in moved
    ], allv.max(0) - allv.min(0)


def inspect(job, out_path: str) -> None:
    found = pieces()
    moved, size = transformed(job, found)
    length, height, width = (float(v) for v in size)
    rows = []
    for name, co, polys, mat in moved:
        tris = int(sum(len(p) - 2 for p in polys))
        lo, hi = co.min(0), co.max(0)
        labels = loose_parts(len(co), polys)
        comps = []
        for label in np.unique(labels):
            pts = co[labels == label]
            if len(pts) < max(30, 0.02 * len(co)):
                continue
            clo, chi = pts.min(0), pts.max(0)
            centre, extent = (clo + chi) / 2, chi - clo
            comps.append(
                {
                    "vertices": len(pts),
                    "centre": [round(float(v), 3) for v in centre],
                    "size": [round(float(v), 3) for v in extent],
                    "suggest": core.suggest_part(
                        tuple(centre), tuple(extent), length, height, width
                    ),
                }
            )
        comps.sort(key=lambda c: -c["vertices"])
        rows.append(
            {
                "piece": name,
                "triangles": tris,
                "materials": sorted(set(mat)),
                "centre": [round(float(v), 3) for v in (lo + hi) / 2],
                "size": [round(float(v), 3) for v in hi - lo],
                "loose_parts": comps[:12],
                "more_loose_parts": max(0, len(comps) - 12),
            }
        )
    Path(out_path).write_text(
        json.dumps({"size": [length, height, width], "pieces": rows}, indent=1)
    )


def sort_faces(groups: dict, name: str, co, polys, face_centres) -> np.ndarray:
    """The group (a part, or a tone) each face of a piece is given to: the first pick that holds it, or ""."""
    given = np.full(len(polys), "", dtype=object)
    loose_centres = None  # each face's loose part's centre, only when a box needs it
    # picks with a box are the more exact ones: they win over a whole piece
    for boxed in (True, False):
        for group, picks in groups.items():
            for pick in picks:
                if pick["piece"] != name or bool(pick.get("box")) != boxed:
                    continue
                centres = face_centres
                if boxed and not pick.get("faces"):
                    if loose_centres is None:
                        loose_centres = loose_part_centres(co, polys)
                    centres = loose_centres
                mask = box_mask(centres, pick.get("box"))
                given[(given == "") & mask] = group
    return given


def convert(job, out_path: str) -> None:
    found = pieces()
    names = {name for name, *_ in found}
    missing = sorted(job_names(job) - names)
    if missing:
        raise SystemExit(
            f"mesh.yaml names pieces the file does not have: {', '.join(missing)}"
        )
    moved, _ = transformed(job, found)
    hide = set(job.get("hide", []))

    buckets: dict[
        tuple[str, str], list
    ] = {}  # (part or "", tone) -> list of (vertices, polygons)
    for name, co, polys, mat in moved:
        if name in hide:
            continue
        face_centres = np.array([co[p].mean(0) for p in polys])

        owner = sort_faces(job.get("parts", {}), name, co, polys, face_centres)
        chosen = sort_faces(job.get("tones", {}), name, co, polys, face_centres)
        tones = [c or core.tone_of(m) for c, m in zip(chosen, mat)]
        for i, poly in enumerate(polys):
            buckets.setdefault((owner[i], tones[i]), []).append((co, poly))

    # a new scene with one object per (part, tone), in project axes
    bpy.ops.wm.read_factory_settings(use_empty=True)
    materials = {}
    objects = []
    for (part, tone), faces in sorted(buckets.items()):
        index: dict[tuple[int, int], int] = {}
        verts, polys = [], []
        for co, poly in faces:
            out = []
            for v in poly:
                key = (id(co), int(v))
                if key not in index:
                    index[key] = len(verts)
                    verts.append(tuple(float(c) for c in co[v]))
                out.append(index[key])
            polys.append(out)
        name = (
            f"part-{part}-{tone}" if part else f"body-{tone}"
        )  # no ":" (three.js strips it)
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(verts, [], polys)
        mesh.validate()
        if tone not in materials:
            materials[tone] = bpy.data.materials.new(f"tone-{tone}")
        mesh.materials.append(materials[tone])
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        objects.append(obj)

    def triangles():
        return sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objects)

    total = triangles()
    budget = int(job["budget"])
    if total > budget:
        ratio = max(0.01, budget / total)
        for obj in objects:
            if len(obj.data.polygons) < 64:
                continue
            mod = obj.modifiers.new("reduce", "DECIMATE")
            mod.decimate_type = "COLLAPSE"
            mod.ratio = ratio
            mod.use_collapse_triangulate = True
            bpy.context.view_layer.objects.active = obj
            bpy.ops.object.modifier_apply(modifier=mod.name)
    for obj in objects:
        # smooth shading with sharp edges kept, so a reduced mesh does not look faceted
        for p in obj.data.polygons:
            p.use_smooth = True
        if hasattr(obj.data, "set_sharp_from_angle"):
            obj.data.set_sharp_from_angle(angle=math.radians(35))

    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=False,  # the vertices are already in the project's axes (y up)
        export_texcoords=False,
        export_normals=True,
        export_materials="EXPORT",
        export_cameras=False,
        export_lights=False,
        export_extras=False,
        export_apply=True,
    )
    print(
        json.dumps(
            {
                "triangles_before": total,
                "triangles": triangles(),
                "objects": len(objects),
            }
        )
    )


def job_names(job) -> set[str]:
    named = set(job.get("hide", []))
    for group in ("tones", "parts"):
        for picks in job.get(group, {}).values():
            named.update(p["piece"] for p in picks)
    return named


def main() -> None:
    args = sys.argv[sys.argv.index("--") + 1 :]
    job = json.loads(Path(args[0]).read_text())
    load_source(job["source"])
    if job["action"] == "inspect":
        inspect(job, job["out"])
    else:
        convert(job, job["out"])


main()
