"""Cleanup utilities for removing stale sync files."""

import re
import shutil
from collections import Counter, defaultdict
from collections.abc import Collection
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List

from pydantic import ValidationError
from rich.console import Console

from nao_core.config.repos import RepoTarget
from nao_core.text_files import read_text

console = Console()

REPO_TARGETS_MANIFEST = ".nao-targets"


@dataclass
class DatabaseSyncState:
    """Tracks the state of a database sync operation.

    Used to track which paths were synced so stale paths can be cleaned up.
    """

    db_path: Path
    """The root path for this database (e.g., databases/type=duckdb/database=mydb)"""

    synced_schemas: set[str] = field(default_factory=set)
    """Set of schema names that were synced"""

    synced_tables: dict[str, set[str]] = field(default_factory=dict)
    """Dict mapping schema names to sets of table names that were synced"""

    synced_columns: dict[str, dict[str, list[dict[str, Any]]]] = field(default_factory=dict)
    """Column metadata keyed by schema and table"""

    schemas_synced: int = 0
    """Count of schemas synced"""

    tables_synced: int = 0
    """Count of tables synced"""

    render_errors: int = 0
    """Count of context files whose template failed to render"""

    tables_access_denied: int = 0
    """Count of discovered tables skipped because query access was denied"""

    def add_table(self, schema: str, table: str, columns: list[dict[str, Any]] | None = None) -> None:
        """Record that a table was synced.

        Args:
            schema: The schema/dataset name
            table: The table name
        """
        self.synced_schemas.add(schema)
        if schema not in self.synced_tables:
            self.synced_tables[schema] = set()
        self.synced_tables[schema].add(table)
        if columns is not None:
            self.synced_columns.setdefault(schema, {})[table] = columns
        self.tables_synced += 1

    def add_schema(self, schema: str) -> None:
        """Record that a schema was synced (even if empty).

        Args:
            schema: The schema/dataset name
        """
        self.synced_schemas.add(schema)
        self.schemas_synced += 1


def _sanitize_folder_part(value: str) -> str:
    """Sanitize arbitrary text for stable folder naming."""
    sanitized = re.sub(r"[^A-Za-z0-9._-]+", "_", value.strip())
    return sanitized.strip("_") or "connection"


def get_database_folder_names(active_databases: List) -> list[str]:
    """Return deterministic database folder names for configured databases.

    Default folder is `database=<db_name>`.
    Use the config name (`database=<config_name>`) for ClickHouse, whose connections
    often share the same logical database (`default`), and for any connections that
    share the same type and database name (e.g. one MSSQL `retaildb` per host).
    Pass every configured database, not a subset, so those collisions are detected.
    """
    database_names = [None if db.type == "clickhouse" else db.get_database_name() for db in active_databases]
    identity_counts = Counter(
        (db.type, database_name.casefold())
        for db, database_name in zip(active_databases, database_names, strict=True)
        if database_name is not None
    )

    folders: list[str] = []
    for db, database_name in zip(active_databases, database_names, strict=True):
        if database_name is None or identity_counts[(db.type, database_name.casefold())] > 1:
            config_name = _sanitize_folder_part(str(getattr(db, "name", "connection")))
            folders.append(f"database={config_name}")
            continue

        folders.append(f"database={database_name}")

    return folders


def cleanup_stale_paths(state: DatabaseSyncState, verbose: bool = False) -> int:
    """Remove directories that exist on disk but weren't synced.

    This function cleans up:
    - Table directories that no longer exist in the source
    - Schema directories that no longer exist or have no tables

    Args:
        state: The sync state tracking what was synced
        verbose: Whether to print cleanup messages

    Returns:
        Number of stale paths removed
    """
    removed_count = 0

    if not state.db_path.exists():
        return 0

    # Find all existing schema directories
    existing_schemas = {
        d.name.replace("schema=", ""): d for d in state.db_path.iterdir() if d.is_dir() and d.name.startswith("schema=")
    }

    # Remove schemas that weren't synced
    for schema_name, schema_path in existing_schemas.items():
        if schema_name not in state.synced_schemas:
            if verbose:
                console.print(f"  [dim red]removing stale schema:[/dim red] {schema_name}")
            shutil.rmtree(schema_path)
            removed_count += 1
            continue

        # Find existing tables in this schema
        existing_tables = {
            d.name.replace("table=", ""): d for d in schema_path.iterdir() if d.is_dir() and d.name.startswith("table=")
        }

        synced_tables_for_schema = state.synced_tables.get(schema_name, set())

        # Remove tables that weren't synced
        for table_name, table_path in existing_tables.items():
            if table_name not in synced_tables_for_schema:
                if verbose:
                    console.print(f"  [dim red]removing stale table:[/dim red] {schema_name}.{table_name}")
                shutil.rmtree(table_path)
                removed_count += 1

    return removed_count


def cleanup_inaccessible_tables(
    db_path: Path,
    tables: Collection[tuple[str, str]],
    verbose: bool = False,
) -> int:
    """Remove context paths for tables the configured identity can no longer query."""
    removed_count = 0
    for schema, table in sorted(tables):
        schema_path = db_path / f"schema={schema}"
        table_path = schema_path / f"table={table}"
        if not table_path.is_dir():
            continue
        if verbose:
            console.print(f"  [dim red]removing inaccessible table:[/dim red] {schema}.{table}")
        shutil.rmtree(table_path)
        removed_count += 1
        if schema_path.is_dir() and not any(schema_path.iterdir()):
            schema_path.rmdir()
    return removed_count


def cleanup_stale_databases(active_databases: List, base_path: Path, verbose: bool = False):
    """Remove databases that are not present in the config file."""
    if not base_path.exists():
        return

    valid_db_folders_by_type: Dict[str, set] = defaultdict(set)
    db_folders = get_database_folder_names(active_databases)
    for db, db_folder in zip(active_databases, db_folders, strict=False):
        type_folder = f"type={db.type}"
        valid_db_folders_by_type[type_folder].add(db_folder)

    for type_dir in base_path.iterdir():
        if not type_dir.is_dir():
            continue

        type_folder_name = type_dir.name

        # Remove entire type directory if it doesn't exist in nao_config
        if type_folder_name not in valid_db_folders_by_type:
            shutil.rmtree(type_dir)
            if verbose:
                console.print(f"\n[yellow] Removed unused database type:[/yellow] {type_dir}")
            continue

        valid_db_folders = valid_db_folders_by_type[type_folder_name]

        # Remove unused database folders if it doesn't exist in nao_config
        for db_dir in type_dir.iterdir():
            if not db_dir.is_dir():
                continue

            if db_dir.name not in valid_db_folders:
                shutil.rmtree(db_dir)
                if verbose:
                    console.print(f"\n[yellow] Removed unused database:[/yellow] {type_folder_name}/{db_dir.name}")


def cleanup_stale_repos(config_repos: list, base_path: Path, verbose: bool = False) -> None:
    """Remove repositories that are not present in the config file."""

    if not base_path.exists():
        return

    repo_names = {repo.name for repo in config_repos}
    for repo_dir in base_path.iterdir():
        if repo_dir.is_dir() and repo_dir.name not in repo_names:
            shutil.rmtree(repo_dir)
            if verbose:
                console.print(f"\n[yellow] Removed unused repo:[/yellow] {repo_dir.name}")


def cleanup_stale_targets(config_repos: list, base_path: Path, verbose: bool = False) -> None:
    """Remove the target folders of earlier syncs that are no longer configured, then record the configured ones.

    The record lives in `repos/.nao-targets`. A configured target that is not recorded yet must be empty, as every
    sync replaces it whole: files put there by hand would be lost.
    """
    project_path = base_path.parent
    manifest = base_path / REPO_TARGETS_MANIFEST
    configured = {target.target for repo in config_repos for target in repo.targets}
    recorded = {line for line in read_text(manifest).splitlines() if line} if manifest.is_file() else set()

    unclaimed = [target for target in sorted(configured - recorded) if _holds_files(project_path / target)]
    if unclaimed:
        raise ValueError(
            f"Repo target {', '.join(unclaimed)} already holds files nao sync did not write. "
            "Move them out, as each sync replaces the target folder."
        )

    for stale in sorted(recorded - configured):
        folder = project_path / stale
        if _is_valid_target(stale) and folder.is_dir() and _has_no_link_on_the_way(project_path, stale):
            shutil.rmtree(folder)
            if verbose:
                console.print(f"\n[yellow] Removed unused repo target:[/yellow] {stale}")

    if configured:
        base_path.mkdir(parents=True, exist_ok=True)
        manifest.write_text("".join(f"{target}\n" for target in sorted(configured)), encoding="utf-8")
    elif manifest.exists():
        manifest.unlink()


def _has_no_link_on_the_way(project_path: Path, target: str) -> bool:
    """A link anywhere on the way could lead the removal out of the project."""
    return (project_path / target).resolve() == project_path.resolve() / target


def _holds_files(folder: Path) -> bool:
    return folder.is_dir() and any(path.is_file() for path in folder.rglob("*"))


def _is_valid_target(target: str) -> bool:
    try:
        RepoTarget(source="unused", target=target)
    except ValidationError:
        return False
    return True
