"""Domain model: lookup tables plus SQL views over the ingested tables.

Views are recreated on every build, so they always reflect the current data and
the model's current ``config/models/<id>/codes`` files. Use ``python -m mazda_dash.model``."""

import argparse
from importlib import resources
from pathlib import Path

import duckdb
import yaml

from ..models import add_model_option, resolve
from .lookups import load_lookups
from .settings import load_settings
from .signal_values import load_signal_values


def model_data_source(codes_dir: Path) -> str:
    """The ``data_source`` of the ``model.yaml`` next to the codes folder (validated by ``models.py``; M80)."""
    path = codes_dir.parent / "model.yaml"
    data = yaml.safe_load(path.read_text()) if path.exists() else None
    value = data.get("data_source") if isinstance(data, dict) else None
    return value if value in ("mazda", "trip_logs") else "mazda"


def build_model(
    con: duckdb.DuckDBPyConnection, config_dir: Path, settings_path: Path | None = None
) -> None:
    """Lookups and settings first, then the views. The settings file is ``settings.yaml`` next to
    the ``codes`` folder unless given."""
    load_lookups(con, config_dir)
    settings_path = settings_path or config_dir.parent / "settings.yaml"
    settings = load_settings(con, settings_path)
    load_signal_values(con, config_dir, settings, settings_path)
    if (
        model_data_source(config_dir) == "trip_logs"
    ):  # M80: the views take this car's figures from its trip logs
        con.execute("INSERT INTO ref_settings VALUES ('data_source', 'trip_logs')")
    from ..ingest.schema import (
        init_later_tables,  # here: the ingest package imports this one
    )

    init_later_tables(con)  # views.sql reads tables an older database lacks (M74, M85)
    con.execute(resources.files(__package__).joinpath("views.sql").read_text())


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    add_model_option(ap)
    ap.add_argument("--db", type=Path, help="database (default: the model's)")
    ap.add_argument(
        "--config", type=Path, help="code descriptions (default: the model's)"
    )
    args = ap.parse_args()
    model = resolve(args.model, args.root)
    con = duckdb.connect(str(args.db or model.db_path))
    build_model(con, args.config or model.codes_dir)
    views = con.execute(
        "SELECT view_name FROM duckdb_views() WHERE NOT internal AND view_name LIKE 'v\\_%' ESCAPE '\\' "
        "ORDER BY 1"
    ).fetchall()
    print("views:", ", ".join(v[0] for v in views))
    con.close()
