import subprocess
from pathlib import Path

import pytest

from mazda_dash.audit import audit, collect_tokens, mask
from mazda_dash.sample import VIN, generate
from mazda_dash.sample_obd import contents

SECRET_VIN = "ZZZREALVIN0000042"  # made up for the test; looks like a VIN, is not one


def git(repo: Path, *args: str) -> None:
    subprocess.run(
        [
            "git",
            "-C",
            str(repo),
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.com",
            *args,
        ],
        check=True,
        capture_output=True,
    )


@pytest.fixture
def repo(tmp_path):
    data = tmp_path / "data"
    data.mkdir()
    (data / "x_war-1.csv").write_text(f'"VIN","other"\n"{SECRET_VIN}","a"\n')
    (data / "diag-tool.txt").write_text(f"VIN   {SECRET_VIN}\nVIN   {VIN}\n")
    (data / "all-rts_rts-1.csv").write_text(
        '"vin","latitude","longitude"\n"V","41.1234","-8.5678"\n'
    )
    repo = tmp_path / "repo"
    repo.mkdir()
    git(repo, "init", "-q")
    (repo / ".gitignore").write_text("*.duckdb\n")
    (repo / "README.md").write_text("nothing private here\n")
    git(repo, "add", ".")
    git(repo, "commit", "-qm", "init")
    return repo, data


def test_tokens_come_from_the_data_not_from_safe_values(repo):
    _, data = repo
    assert collect_tokens(data, []) == {SECRET_VIN, "41.1234", "-8.5678", "V"} - {"V"}


def test_clean_repo_passes(repo):
    repo_dir, data = repo
    report = audit(data, repo_dir)
    assert report.clean and report.tokens == 3
    assert report.emails == ["T <t@example.com>"]


def test_finds_secrets_in_files_and_in_history(repo):
    repo_dir, data = repo
    (repo_dir / "notes.md").write_text(f"vehicle {SECRET_VIN}\n")
    git(repo_dir, "add", ".")
    git(repo_dir, "commit", "-qm", "oops")
    (repo_dir / "notes.md").write_text(
        "scrubbed\n"
    )  # fixed in the tree, still in history
    git(repo_dir, "commit", "-qam", "scrub")
    report = audit(data, repo_dir)
    assert not report.clean
    assert report.file_hits == []
    assert len(report.history_hits) == 2  # added, then removed
    (repo_dir / "again.txt").write_text(f"{SECRET_VIN}\n")
    report = audit(data, repo_dir)
    assert report.file_hits == [("again.txt", 1, mask(SECRET_VIN))]


def test_flags_databases_and_data_files(repo):
    repo_dir, data = repo
    (repo_dir / "mazda.duckdb").write_text("x")  # ignored by .gitignore: fine
    (repo_dir / "other.wal").write_text("x")
    (repo_dir / "data").mkdir()
    (repo_dir / "data" / "export.csv").write_text("a\n")
    report = audit(data, repo_dir)
    assert sorted(report.bad_files) == ["data/export.csv", "other.wal"]


def test_flags_data_packs_unless_gitignored(repo):
    repo_dir, data = repo
    (repo_dir / "mine.cx5pack").write_bytes(
        b"PK"
    )  # would be published: contains the VIN
    (repo_dir / "mobile").mkdir()
    (repo_dir / "mobile" / "demo.cx5pack").write_bytes(b"PK")
    (repo_dir / ".gitignore").write_text(
        "*.duckdb\nmobile/*.cx5pack\n"
    )  # ignored: fine
    report = audit(data, repo_dir)
    assert report.bad_files == ["mine.cx5pack"] and not report.clean


def test_flags_bought_3d_models_unless_gitignored(repo):
    """The owner's bought 3D models (M73) are never published: the folder, or a model file anywhere."""
    repo_dir, data = repo
    (repo_dir / "models3d" / "cx5").mkdir(parents=True)
    (repo_dir / "models3d" / "cx5" / "mesh.yaml").write_text("source: a.blend\n")
    (repo_dir / "car.glb").write_bytes(b"glTF")
    (repo_dir / "Scene.BLEND").write_bytes(b"BLENDER")
    report = audit(data, repo_dir)
    assert sorted(report.bad_files) == [
        "Scene.BLEND",
        "car.glb",
        "models3d/cx5/mesh.yaml",
    ]
    (repo_dir / ".gitignore").write_text("models3d/\n*.glb\n*.BLEND\n")
    assert audit(data, repo_dir).bad_files == []


def test_the_native_apps_private_files_are_flagged(repo):
    """The native app (M95): signing, a team in the project, test results and pictures from a device never go in."""
    repo_dir, data = repo
    ios = repo_dir / "ios"
    (ios / "MazdaDash.xcodeproj").mkdir(parents=True)
    team = (
        "QWERT" + "67890"
    )  # made up; joined here so this file never holds one written out
    (ios / "MazdaDash.xcodeproj" / "project.pbxproj").write_text(
        f"\t\t\t\tDEVELOPMENT_TEAM = {team};\n"
    )
    (ios / "Local.xcconfig").write_text(f"DEVELOPMENT_TEAM = {team}\n")
    (ios / "dev.mobileprovision").write_bytes(b"x")
    (ios / "room.xcresult").mkdir()
    (ios / "room.xcresult" / "Info.plist").write_text("x")
    (ios / "shot.png").write_bytes(b"x")
    (ios / "car.usdz").write_bytes(b"x")
    (ios / "Assets.xcassets" / "AppIcon.appiconset").mkdir(parents=True)
    (ios / "Assets.xcassets" / "AppIcon.appiconset" / "icon.png").write_bytes(b"x")
    report = audit(data, repo_dir)
    assert sorted(report.bad_files) == [
        "ios/Local.xcconfig",
        "ios/car.usdz",
        "ios/dev.mobileprovision",
        "ios/room.xcresult/Info.plist",
        "ios/shot.png",
    ]
    assert [(f, n) for f, n, _ in report.file_hits] == [
        ("ios/MazdaDash.xcodeproj/project.pbxproj", 1)
    ]
    assert not report.clean
    # Xcode's own setting without a team, the docs' placeholder, and an icon in an asset catalog, are fine
    (ios / "README.md").write_text("DEVELOPMENT_TEAM = ABCDE12345\n")
    (ios / "MazdaDash.xcodeproj" / "project.pbxproj").write_text(
        '\t\t\t\tDEVELOPMENT_TEAM = "";\n'
    )
    (repo_dir / ".gitignore").write_text(
        "*.duckdb\nios/Local.xcconfig\n*.mobileprovision\n*.xcresult/\nios/shot.png\n*.usdz\n"
    )
    report = audit(data, repo_dir)
    assert report.bad_files == [] and report.file_hits == []


def test_mask_hides_most_of_the_value():
    assert "REALVIN" not in mask(SECRET_VIN)
    assert mask("abc") == "abc"


def test_sample_data_is_clean_and_deterministic(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    generate(a, seed=3)
    generate(b, seed=3)
    assert sorted(p.name for p in a.iterdir()) == sorted(p.name for p in b.iterdir())
    for p in a.iterdir():
        assert contents(p) == contents(b / p.name)
    assert collect_tokens(a, []) == set()  # only the safe sample VIN, no positions


def test_the_real_sample_data_of_every_model_is_clean():
    """The committed synthetic data of every model holds only the synthetic VINs and no position."""
    repo_root = Path(__file__).parents[2]
    folders = sorted(
        p.name for p in (repo_root / "sample_data").iterdir() if p.is_dir()
    )
    assert {"cx5", "cx60"} <= set(folders)
    assert collect_tokens(repo_root / "sample_data", []) == set()


def test_a_private_value_in_any_models_sample_data_is_reported(repo):
    repo_dir, _ = repo
    folder = repo_dir / "sample_data" / "cx9"
    folder.mkdir(parents=True)
    (folder / "all-war-s_war-s.csv").write_text(f'"VIN","other"\n"{SECRET_VIN}","a"\n')
    (repo_dir / "sample_data" / "cx5").mkdir()
    (repo_dir / "sample_data" / "cx5" / "all-war-s_war-s.csv").write_text(
        '"VIN"\n"SAMPLEVIN00000001"\n"SAMPLEVIN00000002"\n'
    )
    report = audit(tmp_empty(repo_dir), repo_dir)  # no real data needed for this check
    assert report.sample_tokens == [mask(SECRET_VIN)] and not report.clean


def tmp_empty(repo_dir: Path) -> Path:
    empty = repo_dir.parent / "no-data"
    empty.mkdir(exist_ok=True)
    return empty
