"""Unit tests for the sync cleanup functionality."""

from dataclasses import dataclass
from pathlib import Path
from typing import List

import pytest

from nao_core.commands.sync.cleanup import (
    DatabaseSyncState,
    cleanup_stale_databases,
    cleanup_stale_paths,
    cleanup_stale_repos,
    cleanup_stale_targets,
    find_misplaced_database_files,
    get_database_folder_names,
)
from nao_core.config.repos import RepoConfig, RepoTarget


@dataclass
class DBConfig:
    type: str
    name: str = "db"
    project_id: str | None = None
    path: str | None = None
    database: str | None = None

    def get_database_name(self) -> str:
        if self.path:
            return Path(self.path).stem
        if self.database:
            return self.database
        raise ValueError("DBConfig must have either path or database")


class TestDatabaseSyncState:
    """Tests for DatabaseSyncState dataclass."""

    def test_add_table(self, tmp_path: Path):
        """add_table records schema and table correctly."""
        state = DatabaseSyncState(db_path=tmp_path)

        state.add_table("public", "users")
        state.add_table("public", "orders")
        state.add_table("analytics", "events")

        assert state.synced_schemas == {"public", "analytics"}
        assert state.synced_tables == {
            "public": {"users", "orders"},
            "analytics": {"events"},
        }
        assert state.tables_synced == 3

    def test_add_schema(self, tmp_path: Path):
        """add_schema records schema and increments count."""
        state = DatabaseSyncState(db_path=tmp_path)

        state.add_schema("public")
        state.add_schema("analytics")

        assert state.synced_schemas == {"public", "analytics"}
        assert state.schemas_synced == 2


class TestCleanupStalePaths:
    """Tests for cleanup_stale_paths function."""

    @pytest.fixture
    def db_path(self, tmp_path: Path) -> Path:
        return tmp_path / "type=duckdb" / "database=test"

    def test_no_cleanup_when_db_path_does_not_exist(self, tmp_path: Path):
        """Returns 0 when database path doesn't exist."""
        state = DatabaseSyncState(db_path=tmp_path / "nonexistent")

        removed = cleanup_stale_paths(state)

        assert removed == 0

    def test_removes_stale_table_directory(self, db_path: Path):
        """Removes table directories not in synced state."""
        schema_path = db_path / "schema=public"
        (schema_path / "table=users").mkdir(parents=True)
        (schema_path / "table=stale_table").mkdir(parents=True)

        state = _public_schema_state(db_path, "users")

        removed = cleanup_stale_paths(state)

        assert removed == 1
        assert (schema_path / "table=users").exists()
        assert not (schema_path / "table=stale_table").exists()

    def test_removes_stale_schema_directory(self, db_path: Path):
        """Removes schema directories not in synced state."""
        (db_path / "schema=public" / "table=users").mkdir(parents=True)
        (db_path / "schema=stale_schema" / "table=old_table").mkdir(parents=True)

        state = _public_schema_state(db_path, "users")

        removed = cleanup_stale_paths(state)

        assert removed == 1
        assert (db_path / "schema=public").exists()
        assert not (db_path / "schema=stale_schema").exists()

    def test_removes_multiple_stale_tables(self, db_path: Path):
        """Removes multiple stale table directories."""
        schema_path = db_path / "schema=public"
        (schema_path / "table=users").mkdir(parents=True)
        (schema_path / "table=stale1").mkdir(parents=True)
        (schema_path / "table=stale2").mkdir(parents=True)
        (schema_path / "table=stale3").mkdir(parents=True)

        state = _public_schema_state(db_path, "users")

        removed = cleanup_stale_paths(state)

        assert removed == 3
        assert (schema_path / "table=users").exists()

    def test_ignores_non_schema_directories(self, db_path: Path):
        """Ignores directories that don't start with 'schema='."""
        (db_path / "schema=public" / "table=users").mkdir(parents=True)
        (db_path / "other_dir").mkdir(parents=True)  # Should be ignored

        state = _public_schema_state(db_path, "users")

        removed = cleanup_stale_paths(state)

        assert removed == 0
        assert (db_path / "other_dir").exists()

    def test_ignores_non_table_directories(self, db_path: Path):
        """Ignores directories that don't start with 'table='."""
        schema_path = db_path / "schema=public"
        (schema_path / "table=users").mkdir(parents=True)
        (schema_path / "metadata").mkdir(parents=True)  # Should be ignored

        state = _public_schema_state(db_path, "users")

        removed = cleanup_stale_paths(state)

        assert removed == 0
        assert (schema_path / "metadata").exists()

    def test_no_cleanup_when_everything_synced(self, db_path: Path):
        """Returns 0 when all existing paths are in sync state."""
        (db_path / "schema=public" / "table=users").mkdir(parents=True)
        (db_path / "schema=public" / "table=orders").mkdir(parents=True)

        state = _public_schema_state(db_path, "users", "orders")

        removed = cleanup_stale_paths(state)

        assert removed == 0

    def test_removes_table_with_files(self, db_path: Path):
        """Removes table directory including all files inside."""
        schema_path = db_path / "schema=public"
        table_path = schema_path / "table=stale"
        table_path.mkdir(parents=True)
        (table_path / "columns.md").write_text("# Columns")
        (table_path / "preview.md").write_text("# Preview")
        (schema_path / "table=users").mkdir()

        state = _public_schema_state(db_path, "users")

        removed = cleanup_stale_paths(state)

        assert removed == 1
        assert not table_path.exists()


SCHEMA_FOLDER = "type=duckdb/database=shop/schema=main"


class TestFindMisplacedDatabaseFiles:
    @pytest.mark.parametrize(
        "relative_path",
        [
            "context.md",
            "type=duckdb/context.md",
            "type=duckdb/database=shop/context.md",
            f"{SCHEMA_FOLDER}/context.md",
            f"{SCHEMA_FOLDER}/notes/context.md",
        ],
    )
    def test_finds_files_outside_table_folders(self, tmp_path: Path, relative_path: str):
        _write(tmp_path / f"{SCHEMA_FOLDER}/table=orders/columns.md")
        _write(tmp_path / relative_path)

        assert find_misplaced_database_files(tmp_path) == [tmp_path / relative_path]

    @pytest.mark.parametrize(
        "relative_path",
        [
            f"{SCHEMA_FOLDER}/table=orders/columns.md",
            f"{SCHEMA_FOLDER}/table=orders/annotations.md",
            f"{SCHEMA_FOLDER}/semantic_view=sales/definition.md",
            f"{SCHEMA_FOLDER}/.DS_Store",
        ],
    )
    def test_ignores_generated_and_hidden_files(self, tmp_path: Path, relative_path: str):
        _write(tmp_path / relative_path)

        assert find_misplaced_database_files(tmp_path) == []

    def test_returns_nothing_when_databases_folder_does_not_exist(self, tmp_path: Path):
        assert find_misplaced_database_files(tmp_path / "databases") == []


class TestCleanupStaleDatabases:
    """Tests for cleanup_stale_databases function."""

    def test_removes_stale_database_type(self, tmp_path: Path):
        """Removes database type directories not in active set."""
        (tmp_path / "type=duckdb" / "database=test").mkdir(parents=True)
        (tmp_path / "type=postgres" / "database=old").mkdir(parents=True)

        active_dbs = [
            DBConfig(type="duckdb", path="/tmp/test.duckdb"),
        ]

        cleanup_stale_databases(active_dbs, tmp_path)

        assert (tmp_path / "type=duckdb").exists()
        assert not (tmp_path / "type=postgres").exists()

    def test_removes_multiple_stale_types(self, tmp_path: Path):
        """Removes multiple stale database type directories."""
        (tmp_path / "type=duckdb").mkdir()
        (tmp_path / "type=postgres").mkdir()
        (tmp_path / "type=bigquery").mkdir()
        (tmp_path / "type=snowflake").mkdir()

        active_dbs = [
            DBConfig(type="duckdb", path="/tmp/test.duckdb"),
        ]

        cleanup_stale_databases(active_dbs, tmp_path)

        assert (tmp_path / "type=duckdb").exists()
        assert not (tmp_path / "type=postgres").exists()
        assert not (tmp_path / "type=bigquery").exists()
        assert not (tmp_path / "type=snowflake").exists()

    def test_removes_stale_database_folders_within_type(self, tmp_path: Path):
        """Removes stale database folders inside a valid type."""
        (tmp_path / "type=duckdb" / "database=valid").mkdir(parents=True)
        (tmp_path / "type=duckdb" / "database=old").mkdir(parents=True)

        active_dbs: List[DBConfig] = [
            DBConfig(type="duckdb", path="/tmp/valid.duckdb"),
        ]

        cleanup_stale_databases(active_dbs, tmp_path)

        assert (tmp_path / "type=duckdb" / "database=valid").exists()
        assert not (tmp_path / "type=duckdb" / "database=old").exists()

    def test_keeps_distinct_folders_for_duplicate_type_and_database(self, tmp_path: Path):
        """Duplicate (type, database) configs should map to different folders."""
        (tmp_path / "type=clickhouse" / "database=primary").mkdir(parents=True)
        (tmp_path / "type=clickhouse" / "database=secondary").mkdir(parents=True)
        (tmp_path / "type=clickhouse" / "database=default").mkdir(parents=True)  # stale legacy/colliding path

        active_dbs: List[DBConfig] = [
            DBConfig(type="clickhouse", name="primary", database="default"),
            DBConfig(type="clickhouse", name="secondary", database="default"),
        ]

        cleanup_stale_databases(active_dbs, tmp_path)

        assert (tmp_path / "type=clickhouse" / "database=primary").exists()
        assert (tmp_path / "type=clickhouse" / "database=secondary").exists()
        assert not (tmp_path / "type=clickhouse" / "database=default").exists()

    def test_database_folder_names_clickhouse_uses_config_name_only(self):
        active_dbs: List[DBConfig] = [
            DBConfig(type="clickhouse", name="last", database="default"),
            DBConfig(type="clickhouse", name="numia", database="default"),
            DBConfig(type="clickhouse", name="unique", database="analytics"),
            DBConfig(type="duckdb", name="analytics-local", path="/tmp/analytics.db"),
        ]

        folders = get_database_folder_names(active_dbs)

        assert folders == [
            "database=last",
            "database=numia",
            "database=unique",
            "database=analytics",
        ]

    def test_database_folder_names_use_config_name_for_shared_database_name(self):
        active_dbs: List[DBConfig] = [
            DBConfig(type="mssql", name="shop_a_ro", database="retaildb"),
            DBConfig(type="mssql", name="shop_b_ro", database="RetailDB"),
            DBConfig(type="mssql", name="warehouse", database="warehouse_db"),
            DBConfig(type="postgres", name="retail_pg", database="retaildb"),
            DBConfig(type="duckdb", name="copy/1", path="/tmp/one/analytics.duckdb"),
            DBConfig(type="duckdb", name="copy/2", path="/tmp/two/analytics.duckdb"),
        ]

        folders = get_database_folder_names(active_dbs)

        assert folders == [
            "database=shop_a_ro",
            "database=shop_b_ro",
            "database=warehouse_db",
            "database=retaildb",
            "database=copy_1",
            "database=copy_2",
        ]

    def test_removes_folder_shared_by_connections_with_same_database_name(self, tmp_path: Path):
        (tmp_path / "type=mssql" / "database=retaildb").mkdir(parents=True)

        active_dbs: List[DBConfig] = [
            DBConfig(type="mssql", name="shop_a_ro", database="retaildb"),
            DBConfig(type="mssql", name="shop_b_ro", database="retaildb"),
        ]

        cleanup_stale_databases(active_dbs, tmp_path)

        assert not (tmp_path / "type=mssql" / "database=retaildb").exists()

    def test_no_cleanup_when_base_path_does_not_exist(self, tmp_path: Path):
        missing = tmp_path / "databases"

        active_dbs = [
            DBConfig(type="duckdb", path="/tmp/test.duckdb"),
        ]

        cleanup_stale_databases(active_dbs, missing)

        assert not missing.exists()


class TestCleanupStaleRespositories:
    def test_remove_unused_repos(self, tmp_path: Path):
        base_path = tmp_path / "repos"
        base_path.mkdir()

        create_repo_dir(base_path, "repo1")
        create_repo_dir(base_path, "repo2")
        create_repo_dir(base_path, "old_repo")

        config_repos = [
            RepoConfig(name="repo1", url="https://example.com/repo1.git"),
            RepoConfig(name="repo2", url="https://example.com/repo2.git"),
        ]

        cleanup_stale_repos(config_repos, base_path)

        remaining = {p.name for p in base_path.iterdir() if p.is_dir()}
        assert remaining == {"repo1", "repo2"}
        assert not (base_path / "old_repo").exists()


class TestCleanupStaleTargets:
    def test_removes_targets_no_longer_configured_and_records_the_others(self, tmp_path: Path):
        repos = tmp_path / "repos"
        repos.mkdir()
        (repos / ".nao-targets").write_text("tests/analytics\ntests/finance\n")
        create_repo_dir(tmp_path / "tests", "analytics")
        create_repo_dir(tmp_path / "tests", "finance")
        create_repo_dir(tmp_path / "tests", "hand-written")

        cleanup_stale_targets([_repo_with_target("analytics", "tests/analytics")], repos)

        assert {path.name for path in (tmp_path / "tests").iterdir()} == {"analytics", "hand-written"}
        assert (repos / ".nao-targets").read_text() == "tests/analytics\n"

    def test_refuses_a_new_target_holding_files_it_did_not_write(self, tmp_path: Path):
        create_repo_dir(tmp_path / "tests", "analytics")

        with pytest.raises(ValueError, match="tests/analytics already holds files"):
            cleanup_stale_targets([_repo_with_target("analytics", "tests/analytics")], tmp_path / "repos")

        assert (tmp_path / "tests" / "analytics" / "README.md").exists()

    def test_keeps_a_recorded_target_with_spaces_in_its_path(self, tmp_path: Path):
        repos = tmp_path / "repos"
        repos.mkdir()
        (repos / ".nao-targets").write_text("tests/sales analytics\n")
        create_repo_dir(tmp_path / "tests", "sales analytics")

        cleanup_stale_targets([_repo_with_target("sales", "tests/sales analytics")], repos)

        assert (tmp_path / "tests" / "sales analytics" / "README.md").exists()

    def test_does_not_follow_a_link_out_of_the_project(self, tmp_path: Path):
        project = tmp_path / "project"
        outside = create_repo_dir(tmp_path, "outside")
        create_repo_dir(outside, "tests")
        (project / "repos").mkdir(parents=True)
        (project / "docs").symlink_to(outside, target_is_directory=True)
        (project / "repos" / ".nao-targets").write_text("docs/tests\n")

        cleanup_stale_targets([], project / "repos")

        assert (outside / "tests" / "README.md").exists()

    def test_ignores_a_recorded_path_that_is_not_a_valid_target(self, tmp_path: Path):
        repos = tmp_path / "repos"
        repos.mkdir()
        (repos / ".nao-targets").write_text("tests\n")
        create_repo_dir(tmp_path, "tests")

        cleanup_stale_targets([], repos)

        assert (tmp_path / "tests" / "README.md").exists()
        assert not (repos / ".nao-targets").exists()


def _repo_with_target(name: str, target: str) -> RepoConfig:
    return RepoConfig(
        name=name, url=f"https://example.com/{name}.git", targets=[RepoTarget(source="nao/tests", target=target)]
    )


def create_repo_dir(base: Path, name: str) -> Path:
    repo = base / name
    repo.mkdir(parents=True)
    (repo / "README.md").write_text("dummy")
    return repo


def _public_schema_state(db_path: Path, *tables: str) -> DatabaseSyncState:
    state = DatabaseSyncState(db_path=db_path)
    state.add_schema("public")
    for table in tables:
        state.add_table("public", table)
    return state


def _write(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("content")
