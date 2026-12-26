import json
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from nao_core.commands.sync.cleanup import DatabaseSyncState
from nao_core.commands.sync.providers.databases.provider import sync_database
from nao_core.config.databases.base import TableQueryAccessProbeError
from nao_core.config.databases.column_catalog import (
    column_catalog_path,
    load_column_catalog,
    merge_column_catalog,
    remove_column_catalog_tables,
    write_column_catalog,
)


def test_sync_writes_unfiltered_columns_and_partial_sync_preserves_other_tables(tmp_path: Path):
    project_path = tmp_path / "project"
    config = _database_config()

    config.connect.return_value.list_tables.return_value = ["users", "orders"]
    config.create_context.side_effect = [
        _context(
            [
                {"name": "id", "type": "INTEGER"},
                {"name": "email", "type": "VARCHAR"},
            ]
        ),
        _context([{"name": "id", "type": "INTEGER"}]),
    ]
    _sync(config, project_path)

    catalog_path = project_path / ".meta" / "databases" / "type=duckdb" / "database=analytics" / "columns.json"
    assert json.loads(catalog_path.read_text()) == {
        "version": 1,
        "schemas": {
            "main": {
                "users": [
                    {"name": "id", "type": "INTEGER"},
                    {"name": "email", "type": "VARCHAR"},
                ],
                "orders": [{"name": "id", "type": "INTEGER"}],
            }
        },
    }

    config.create_context.side_effect = [
        _context(
            [
                {"name": "id", "type": "BIGINT"},
                {"name": "email", "type": "VARCHAR"},
            ]
        )
    ]
    _sync(config, project_path, select=["main.users"])

    assert json.loads(catalog_path.read_text())["schemas"] == {
        "main": {
            "users": [
                {"name": "id", "type": "BIGINT"},
                {"name": "email", "type": "VARCHAR"},
            ],
            "orders": [{"name": "id", "type": "INTEGER"}],
        }
    }

    config.connect.return_value.list_tables.return_value = ["users"]
    config.create_context.side_effect = [
        _context(
            [
                {"name": "id", "type": "BIGINT"},
                {"name": "email", "type": "VARCHAR"},
            ]
        )
    ]
    _sync(config, project_path)

    assert json.loads(catalog_path.read_text())["schemas"] == {
        "main": {
            "users": [
                {"name": "id", "type": "BIGINT"},
                {"name": "email", "type": "VARCHAR"},
            ]
        }
    }


def test_full_sync_preserves_catalog_for_schema_that_failed_to_list(tmp_path: Path):
    project_path = tmp_path / "project"
    config = _database_config()
    config.get_schemas.return_value = ["main", "archive"]
    catalog_path = column_catalog_path(project_path, "duckdb", "database=analytics")
    write_column_catalog(
        catalog_path,
        {
            "main": {"users": [{"name": "id", "type": "INTEGER"}]},
            "archive": {"events": [{"name": "secret", "type": "VARCHAR"}]},
        },
    )

    config.connect.return_value.list_tables.side_effect = [["users"], RuntimeError("listing failed")]
    config.create_context.return_value = _context([{"name": "id", "type": "BIGINT"}])

    _sync(config, project_path)

    assert load_column_catalog(catalog_path) == {
        "main": {"users": [{"name": "id", "type": "BIGINT"}]},
        "archive": {"events": [{"name": "secret", "type": "VARCHAR"}]},
    }


def test_full_sync_preserves_failed_table_and_refreshes_other_column_results(tmp_path: Path):
    project_path = tmp_path / "project"
    config = _database_config()
    catalog_path = column_catalog_path(project_path, "duckdb", "database=analytics")
    write_column_catalog(
        catalog_path,
        {
            "main": {
                "failed": [{"name": "secret", "type": "VARCHAR"}],
                "empty": [{"name": "old", "type": "INTEGER"}],
                "refreshed": [{"name": "id", "type": "INTEGER"}],
                "removed": [{"name": "legacy", "type": "VARCHAR"}],
            }
        },
    )
    config.connect.return_value.list_tables.return_value = ["failed", "empty", "refreshed"]
    config.create_context.side_effect = [
        _context(None),
        _context([]),
        _context([{"name": "id", "type": "BIGINT"}]),
    ]

    _sync(config, project_path)

    assert load_column_catalog(catalog_path) == {
        "main": {
            "failed": [{"name": "secret", "type": "VARCHAR"}],
            "empty": [],
            "refreshed": [{"name": "id", "type": "BIGINT"}],
        }
    }


def test_sync_removes_context_and_catalog_for_query_denied_tables(tmp_path: Path):
    project_path = tmp_path / "project"
    config = _database_config()
    config.connect.return_value.list_tables.return_value = ["allowed", "denied"]
    config.get_table_query_access_errors.return_value = {("main", "denied"): "403 Access Denied"}
    config.create_context.return_value = _context([{"name": "id", "type": "INTEGER"}])
    denied_path = project_path / "databases" / "type=duckdb" / "database=analytics" / "schema=main" / "table=denied"
    denied_path.mkdir(parents=True)
    catalog_path = column_catalog_path(project_path, "duckdb", "database=analytics")
    write_column_catalog(
        catalog_path,
        {
            "main": {
                "allowed": [{"name": "old_id", "type": "INTEGER"}],
                "denied": [{"name": "secret", "type": "VARCHAR"}],
            }
        },
    )

    state = _sync(config, project_path)

    assert state.tables_synced == 1
    assert state.tables_access_denied == 1
    assert not denied_path.exists()
    assert load_column_catalog(catalog_path) == {
        "main": {"allowed": [{"name": "id", "type": "INTEGER"}]},
    }


def test_sync_cleans_all_denied_context_before_failing(tmp_path: Path):
    project_path = tmp_path / "project"
    config = _database_config()
    config.connect.return_value.list_tables.return_value = ["users", "orders"]
    config.get_table_query_access_errors.return_value = {
        ("main", "users"): "403 Access Denied",
        ("main", "orders"): "403 Access Denied",
    }
    db_path = project_path / "databases" / "type=duckdb" / "database=analytics"
    (db_path / "schema=main" / "table=users").mkdir(parents=True)
    (db_path / "schema=main" / "table=orders").mkdir(parents=True)
    catalog_path = column_catalog_path(project_path, "duckdb", "database=analytics")
    write_column_catalog(
        catalog_path,
        {
            "main": {
                "users": [{"name": "id", "type": "INTEGER"}],
                "orders": [{"name": "id", "type": "INTEGER"}],
            }
        },
    )

    with pytest.raises(RuntimeError, match="Query access denied for all 2 discovered tables"):
        _sync(config, project_path)

    assert not (db_path / "schema=main").exists()
    assert load_column_catalog(catalog_path) == {}


def test_sync_cleans_confirmed_denials_before_raising_an_unrelated_probe_failure(tmp_path: Path):
    project_path = tmp_path / "project"
    config = _database_config()
    config.connect.return_value.list_tables.return_value = ["denied", "temporarily_unavailable"]
    config.get_table_query_access_errors.side_effect = TableQueryAccessProbeError(
        {("main", "denied"): "403 Access Denied"},
        RuntimeError("network timeout"),
    )
    db_path = project_path / "databases" / "type=duckdb" / "database=analytics"
    denied_path = db_path / "schema=main" / "table=denied"
    unavailable_path = db_path / "schema=main" / "table=temporarily_unavailable"
    denied_path.mkdir(parents=True)
    unavailable_path.mkdir(parents=True)
    catalog_path = column_catalog_path(project_path, "duckdb", "database=analytics")
    write_column_catalog(
        catalog_path,
        {
            "main": {
                "denied": [{"name": "secret", "type": "VARCHAR"}],
                "temporarily_unavailable": [{"name": "id", "type": "INTEGER"}],
            }
        },
    )

    with pytest.raises(RuntimeError, match="network timeout"):
        _sync(config, project_path)

    assert not denied_path.exists()
    assert unavailable_path.exists()
    assert load_column_catalog(catalog_path) == {
        "main": {"temporarily_unavailable": [{"name": "id", "type": "INTEGER"}]},
    }


def test_merge_column_catalog_preserves_selected_schemas_on_full_sync():
    existing = {
        "synced": {"old": [{"name": "old_id", "type": "INTEGER"}]},
        "failed": {"events": [{"name": "secret", "type": "VARCHAR"}]},
        "removed": {"logs": [{"name": "message", "type": "VARCHAR"}]},
    }
    synced = {
        "synced": {"users": [{"name": "id", "type": "BIGINT"}]},
    }

    assert merge_column_catalog(existing, synced, partial=False, preserved_schemas={"failed"}) == {
        "synced": {"users": [{"name": "id", "type": "BIGINT"}]},
        "failed": {"events": [{"name": "secret", "type": "VARCHAR"}]},
    }


def test_merge_column_catalog_preserves_selected_tables_on_full_sync():
    existing = {
        "main": {
            "failed": [{"name": "secret", "type": "VARCHAR"}],
            "removed": [{"name": "legacy", "type": "INTEGER"}],
        },
        "archive": {"removed": [{"name": "event", "type": "VARCHAR"}]},
    }
    synced = {
        "main": {"users": [{"name": "id", "type": "BIGINT"}]},
    }

    assert merge_column_catalog(existing, synced, partial=False, preserved_tables={("main", "failed")}) == {
        "main": {
            "failed": [{"name": "secret", "type": "VARCHAR"}],
            "users": [{"name": "id", "type": "BIGINT"}],
        }
    }


def test_remove_column_catalog_tables_removes_denied_tables_and_empty_schemas(tmp_path: Path):
    catalog_path = tmp_path / "columns.json"
    write_column_catalog(
        catalog_path,
        {
            "main": {
                "allowed": [{"name": "id", "type": "INTEGER"}],
                "denied": [{"name": "secret", "type": "VARCHAR"}],
            },
            "private": {"denied": [{"name": "secret", "type": "VARCHAR"}]},
        },
    )

    removed = remove_column_catalog_tables(
        catalog_path,
        {("main", "denied"), ("private", "denied"), ("missing", "table")},
    )

    assert removed == 2
    assert load_column_catalog(catalog_path) == {
        "main": {"allowed": [{"name": "id", "type": "INTEGER"}]},
    }


def test_load_column_catalog_returns_empty_for_invalid_utf8(tmp_path: Path):
    catalog_path = tmp_path / "columns.json"
    catalog_path.write_bytes(b"\xff\xfe")

    assert load_column_catalog(catalog_path) == {}


@pytest.mark.parametrize("encoding", ["cp1252", "utf-8-sig"])
def test_load_column_catalog_reads_legacy_and_bom_encodings(tmp_path: Path, encoding: str):
    catalog_path = tmp_path / "columns.json"
    schemas = {"main": {"café": [{"name": "prix", "type": "DOUBLE"}]}}
    catalog_path.write_bytes(json.dumps({"version": 1, "schemas": schemas}, ensure_ascii=False).encode(encoding))

    with patch("nao_core.text_files.locale.getpreferredencoding", return_value="cp1252"):
        assert load_column_catalog(catalog_path) == schemas


def _database_config() -> MagicMock:
    config = MagicMock()
    config.name = "test-db"
    config.type = "duckdb"
    config.templates = []
    config.exclude_columns = ["*.email"]
    config.get_database_name.return_value = "analytics"
    config.get_schemas.return_value = ["main"]
    config.matches_pattern.return_value = True
    config.get_semantic_views.return_value = []
    config.get_table_query_access_errors.return_value = {}
    return config


def _context(columns: list[dict[str, str]] | None) -> MagicMock:
    context = MagicMock()
    context.all_columns.return_value = columns
    return context


def _sync(config: MagicMock, project_path: Path, select: list[str] | None = None) -> DatabaseSyncState:
    progress = MagicMock()
    progress.add_task.return_value = "task"
    engine = MagicMock()
    engine.list_templates.return_value = []
    with (
        patch(
            "nao_core.commands.sync.providers.databases.provider.get_template_engine",
            return_value=engine,
        ),
        patch("nao_core.commands.sync.providers.databases.provider.UI._console"),
    ):
        return sync_database(
            config,
            project_path / "databases",
            progress,
            project_path=project_path,
            select=select,
        )
