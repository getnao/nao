import json
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import duckdb
import main
import nao_core
import pytest
import yaml
from api_models import EnforcedTableAccess
from fastapi.testclient import TestClient as FastApiTestClient
from main import app
from nao_core.semantic_layer import SYNCED_MANIFEST_RELATIVE_PATH
from pydantic import ValidationError

INTERNAL_SECRET = "test-internal-secret-at-least-20-characters"
INTERNAL_HEADERS = {"X-Nao-Internal-Secret": INTERNAL_SECRET}
UNENFORCED_TABLE_ACCESS = {"enforced": False}
UNENFORCED_COLUMN_SECURITY = {"enforced": False}
UNENFORCED_ROW_SECURITY = {"enforced": False}


class TestClient(FastApiTestClient):
    def request(self, method, url, **kwargs):
        request_json = kwargs.get("json")
        if url in {
            "/execute_sql",
            "/validate_sql",
            "/dbt_charts/render",
            "/table_totals",
        } and isinstance(request_json, dict):
            kwargs["json"] = {
                "column_security": UNENFORCED_COLUMN_SECURITY,
                "row_security": UNENFORCED_ROW_SECURITY,
                **request_json,
            }
        return super().request(method, url, **kwargs)


@pytest.fixture(autouse=True)
def internal_secret(monkeypatch):
    monkeypatch.setenv("BETTER_AUTH_SECRET", INTERNAL_SECRET)


def assert_sql_result(data: dict, *, row_count: int, columns: list[str], expected_data: list[dict]):
    """Assert that SQL response data matches expected values."""
    assert data["row_count"] == row_count
    assert data["columns"] == columns
    assert len(data["data"]) == row_count
    assert data["data"] == expected_data


@pytest.fixture
def duckdb_project_folder():
    """Create a temporary project folder with a DuckDB config."""
    with tempfile.TemporaryDirectory() as tmpdir:
        config = {
            "project_name": "test-project",
            "databases": [
                {
                    "name": "test-duckdb",
                    "type": "duckdb",
                    "path": ":memory:",
                }
            ],
        }
        config_path = Path(tmpdir) / "nao_config.yaml"
        with config_path.open("w") as f:
            yaml.dump(config, f)
        yield tmpdir


@pytest.fixture
def duckdb_project_with_excluded_columns():
    with tempfile.TemporaryDirectory() as tmpdir:
        database_path = Path(tmpdir) / "test.duckdb"
        conn = duckdb.connect(str(database_path))
        conn.execute("CREATE TABLE users (id INTEGER, name VARCHAR, email VARCHAR)")
        conn.execute("INSERT INTO users VALUES (1, 'Alice', 'alice@example.com')")
        conn.close()

        config = {
            "project_name": "test-project",
            "databases": [
                {
                    "name": "test-duckdb",
                    "type": "duckdb",
                    "path": str(database_path),
                    "exclude_columns": ["*.email"],
                }
            ],
        }
        config_path = Path(tmpdir) / "nao_config.yaml"
        with config_path.open("w") as f:
            yaml.dump(config, f)
        catalog_path = Path(tmpdir) / ".meta" / "databases" / "type=duckdb" / "database=test" / "columns.json"
        catalog_path.parent.mkdir(parents=True)
        catalog_path.write_text(
            json.dumps(
                {
                    "version": 1,
                    "schemas": {
                        "main": {
                            "users": [
                                {"name": "id", "type": "INTEGER"},
                                {"name": "name", "type": "VARCHAR"},
                                {"name": "email", "type": "VARCHAR"},
                            ]
                        }
                    },
                }
            )
        )
        yield tmpdir


@pytest.fixture
def duckdb_project_with_listed_tables_only():
    with tempfile.TemporaryDirectory() as tmpdir:
        project_path = Path(tmpdir)
        database_path = project_path / "test.duckdb"
        conn = duckdb.connect(str(database_path))
        conn.execute("CREATE TABLE orders (id INTEGER, total INTEGER)")
        conn.execute("INSERT INTO orders VALUES (1, 25)")
        conn.execute("CREATE TABLE users (id INTEGER, name VARCHAR)")
        conn.execute("INSERT INTO users VALUES (1, 'Alice')")
        conn.close()

        config = {
            "project_name": "test-project",
            "databases": [
                {
                    "name": "test-duckdb",
                    "type": "duckdb",
                    "path": str(database_path),
                    "allow_listed_only": True,
                }
            ],
        }
        config_path = project_path / "nao_config.yaml"
        with config_path.open("w") as f:
            yaml.dump(config, f)

        (project_path / "databases" / "type=duckdb" / "database=test" / "schema=main" / "table=orders").mkdir(
            parents=True
        )
        yield tmpdir


def test_health_does_not_require_internal_secret():
    response = TestClient(app).get("/health")

    assert response.status_code == 200, response.text


@pytest.mark.parametrize("headers", [{}, {"X-Nao-Internal-Secret": "wrong-secret"}])
def test_internal_routes_reject_missing_or_wrong_secret(headers):
    client = TestClient(app, headers=INTERNAL_HEADERS)
    client.headers.pop("X-Nao-Internal-Secret")

    response = client.post(
        "/execute_sql",
        headers=headers,
        json={
            "sql": "SELECT 1",
            "nao_project_folder": "/tmp",
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 401


def test_internal_routes_fail_closed_without_configured_secret(monkeypatch):
    monkeypatch.delenv("BETTER_AUTH_SECRET")

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": "SELECT 1",
            "nao_project_folder": "/tmp",
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 503


@pytest.mark.parametrize(
    "table_access",
    [
        "missing",
        None,
        {},
        {"enforced": 0},
        {"enforced": 1},
        {"enforced": "false"},
        {"enforced": "true", "tables": []},
        {"enforced": True},
        {"enforced": False, "tables": []},
        {
            "enforced": True,
            "tables": [
                {
                    "database_type": "duckdb",
                    "database": "test",
                    "schema": "main",
                }
            ],
        },
    ],
)
@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_sql_endpoint_rejects_missing_null_or_malformed_table_access(
    duckdb_project_folder,
    table_access,
    endpoint,
):
    request = {
        "sql": "SELECT 1",
        "nao_project_folder": duckdb_project_folder,
    }
    if table_access != "missing":
        request["table_access"] = table_access

    response = TestClient(app, headers=INTERNAL_HEADERS).post(endpoint, json=request)

    assert response.status_code == 422


@pytest.mark.parametrize(
    "row_security",
    [
        "missing",
        None,
        {},
        {"enforced": 0},
        {"enforced": "false"},
        {"enforced": True},
        {"enforced": False, "tables": []},
    ],
)
@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_sql_endpoint_rejects_missing_null_or_malformed_row_security(
    duckdb_project_folder,
    row_security,
    endpoint,
):
    request = {
        "sql": "SELECT 1",
        "nao_project_folder": duckdb_project_folder,
        "table_access": UNENFORCED_TABLE_ACCESS,
        "column_security": UNENFORCED_COLUMN_SECURITY,
    }
    if row_security != "missing":
        request["row_security"] = row_security

    response = FastApiTestClient(app, headers=INTERNAL_HEADERS).post(endpoint, json=request)

    assert response.status_code == 422


@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_sql_endpoint_rejects_missing_column_security(duckdb_project_folder, endpoint):
    response = FastApiTestClient(app, headers=INTERNAL_HEADERS).post(
        endpoint,
        json={
            "sql": "SELECT 1",
            "nao_project_folder": duckdb_project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "row_security": UNENFORCED_ROW_SECURITY,
        },
    )

    assert response.status_code == 422


@pytest.mark.parametrize(
    "table",
    [
        {
            "database_type": " ",
            "database": "test",
            "schema": "main",
            "table": "users",
            "constraint_columns": ["id"],
            "access": "none",
        },
        {
            "database_type": "duckdb",
            "database": "x" * 256,
            "schema": "main",
            "table": "users",
            "constraint_columns": ["id"],
            "access": "none",
        },
        {
            "database_type": "duckdb",
            "database": "test",
            "schema": "main",
            "table": "users",
            "constraint_columns": [" "],
            "access": "none",
        },
        {
            "database_type": "duckdb",
            "database": "test",
            "schema": "main",
            "table": "users",
            "constraint_columns": ["id", "id"],
            "access": "none",
        },
        {
            "database_type": "duckdb",
            "database": "test",
            "schema": "main",
            "table": "users",
            "constraint_columns": [f"column_{index}" for index in range(257)],
            "access": "none",
        },
        {
            "database_type": "duckdb",
            "database": "test",
            "schema": "main",
            "table": "users",
            "constraint_columns": ["id"],
            "access": "none",
            "unexpected": True,
        },
    ],
)
@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_sql_endpoint_rejects_malformed_row_security_tables(
    duckdb_project_folder,
    table,
    endpoint,
):
    response = FastApiTestClient(app, headers=INTERNAL_HEADERS).post(
        endpoint,
        json={
            "sql": "SELECT 1",
            "nao_project_folder": duckdb_project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "column_security": UNENFORCED_COLUMN_SECURITY,
            "row_security": {"enforced": True, "tables": [table]},
        },
    )

    assert response.status_code == 422


@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_sql_endpoint_allows_empty_enforced_row_security_tables(
    duckdb_project_folder,
    endpoint,
):
    response = FastApiTestClient(app, headers=INTERNAL_HEADERS).post(
        endpoint,
        json={
            "sql": "SELECT 1",
            "nao_project_folder": duckdb_project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "column_security": UNENFORCED_COLUMN_SECURITY,
            "row_security": {"enforced": True, "tables": []},
        },
    )

    assert response.status_code == 200


def test_row_security_request_model_accepts_project_table_limit():
    table = {
        "database_type": "duckdb",
        "database": "test",
        "schema": "main",
        "table": "users",
        "constraint_columns": ["id"],
        "access": "none",
    }

    main.EnforcedRowSecurity.model_validate({"enforced": True, "tables": [table] * 10_000})
    with pytest.raises(ValidationError):
        main.EnforcedRowSecurity.model_validate({"enforced": True, "tables": [table] * 10_001})


def test_table_access_request_model_accepts_project_table_limit():
    table = {
        "database_type": "duckdb",
        "database": "test",
        "schema": "main",
        "table": "users",
    }

    EnforcedTableAccess.model_validate({"enforced": True, "tables": [table] * 10_000})
    with pytest.raises(ValidationError):
        EnforcedTableAccess.model_validate(
            {"enforced": True, "tables": [table] * 10_001}
        )


def test_row_security_request_model_accepts_blocked_table():
    row_security = main.EnforcedRowSecurity.model_validate(
        {
            "enforced": True,
            "tables": [
                {
                    "database_type": "duckdb",
                    "database": "test",
                    "schema": "main",
                    "table": "users",
                    "constraint_columns": ["id"],
                    "access": "blocked",
                    "reason": "Enterprise license is inactive.",
                }
            ],
        }
    )
    table = row_security.tables[0]

    assert isinstance(table, main.BlockedRowAccessTable)
    assert table.access == "blocked"
    assert table.reason == "Enterprise license is inactive."


def test_row_security_request_model_accepts_bounded_aggregate_predicates():
    table = {
        "database_type": "duckdb",
        "database": "test",
        "schema": "main",
        "table": "users",
        "constraint_columns": ["id"],
        "access": "predicate",
    }

    main.PredicateRowAccessTable.model_validate({**table, "predicate": "x" * 1_000_000})
    with pytest.raises(ValidationError):
        main.PredicateRowAccessTable.model_validate({**table, "predicate": "x" * 1_000_001})
    with pytest.raises(ValidationError):
        main.ValidateRowPredicateRequest.model_validate(
            {
                "predicate": "x" * 10_001,
                "constraint_columns": ["id"],
                "database_type": "duckdb",
            }
        )


def test_validate_row_predicate_rejects_non_constraint_column():
    response = FastApiTestClient(app, headers=INTERNAL_HEADERS).post(
        "/validate_row_predicate",
        json={
            "predicate": "other_id = 1",
            "constraint_columns": ["tenant_id"],
            "database_type": "duckdb",
        },
    )

    assert response.status_code == 400
    assert "not a configured constraint column" in response.json()["detail"]


def test_execute_sql_rejects_extra_table_access_fields(duckdb_project_folder):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": "SELECT 1",
            "nao_project_folder": duckdb_project_folder,
            "table_access": {"enforced": False, "tables": []},
        },
    )

    assert response.status_code == 422


def database_config(
    name: str,
    *,
    database_name: str | None = None,
    database_type: str = "duckdb",
):
    return SimpleNamespace(
        name=name,
        type=database_type,
        get_database_name=lambda: database_name or name,
    )


def test_resolve_database_rejects_no_databases():
    with pytest.raises(main.HTTPException) as error:
        main._resolve_database(SimpleNamespace(databases=[]), None)

    assert error.value.status_code == 400
    assert error.value.detail == "No databases configured in nao_config.yaml"


def test_resolve_database_rejects_duplicate_connection_names():
    config = SimpleNamespace(
        databases=[
            database_config("duplicate", database_name="first"),
            database_config("duplicate", database_name="second"),
        ]
    )

    with pytest.raises(main.HTTPException) as error:
        main._resolve_database(config, None)

    assert error.value.status_code == 400
    assert error.value.detail == "Database connection names must be unique. Duplicate name(s): duplicate"


@pytest.mark.parametrize(
    ("database_id", "message"),
    [
        (None, "Multiple databases configured. Please specify database_id."),
        ("missing", "Database 'missing' not found"),
    ],
)
def test_resolve_database_requires_known_id_for_multiple_databases(
    database_id: str | None,
    message: str,
):
    config = SimpleNamespace(
        databases=[
            database_config("first"),
            database_config("second"),
        ]
    )

    with pytest.raises(main.HTTPException) as error:
        main._resolve_database(config, database_id)

    assert error.value.status_code == 400
    assert error.value.detail == {
        "message": message,
        "available_databases": ["first", "second"],
    }


@pytest.mark.parametrize(
    ("database_id", "expected_name", "expected_folder"),
    [
        (None, "only", "database=only"),
        ("second", "second", "database=second"),
    ],
)
def test_resolve_database_selects_database(
    database_id: str | None,
    expected_name: str,
    expected_folder: str,
):
    databases = [database_config("only")]
    if database_id is not None:
        databases = [database_config("first"), database_config("second")]

    selected, folder = main._resolve_database(SimpleNamespace(databases=databases), database_id)

    assert selected.name == expected_name
    assert folder == expected_folder


def test_resolve_database_uses_connection_name_for_shared_database_name():
    config = SimpleNamespace(
        databases=[
            database_config("shop_a_ro", database_name="retaildb", database_type="mssql"),
            database_config("shop_b_ro", database_name="retaildb", database_type="mssql"),
        ]
    )

    selected, folder = main._resolve_database(config, "shop_b_ro")

    assert selected.name == "shop_b_ro"
    assert folder == "database=shop_b_ro"


def test_resolve_database_rejects_ambiguous_authorization_identity():
    config = SimpleNamespace(
        databases=[
            database_config("first", database_name="shared"),
            database_config("second", database_name="shared"),
            database_config("third", database_name="first"),
        ]
    )

    with pytest.raises(main.HTTPException) as error:
        main._resolve_database(config, "first")

    assert error.value.status_code == 400
    assert error.value.detail == (
        "Database authorization identity is ambiguous for connection 'first' (duckdb, database=first)."
    )


@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_database_authorization_identity_collision_is_rejected(
    monkeypatch: pytest.MonkeyPatch,
    endpoint: str,
):
    class FakeDatabaseConfig:
        type = "duckdb"
        allow_listed_only = False
        exclude_columns = []

        def __init__(self, name: str, database_name: str):
            self.name = name
            self.database_name = database_name

        def get_database_name(self) -> str:
            return self.database_name

    config = SimpleNamespace(
        databases=[
            FakeDatabaseConfig("first", "shared"),
            FakeDatabaseConfig("second", "shared"),
            FakeDatabaseConfig("third", "first"),
        ]
    )
    monkeypatch.setattr(
        main.NaoConfig,
        "try_load",
        staticmethod(lambda *args, **kwargs: config),
    )

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        endpoint,
        json={
            "sql": "SELECT 1",
            "nao_project_folder": "/unused",
            "database_id": "first",
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 400
    assert "authorization identity is ambiguous" in response.json()["detail"]


@pytest.fixture
def shared_database_name_project(tmp_path: Path) -> Path:
    databases = []
    for shop, amount in [("shop_a", 10), ("shop_b", 99)]:
        database_path = tmp_path / shop / "retaildb.duckdb"
        database_path.parent.mkdir()
        conn = duckdb.connect(str(database_path))
        conn.execute(f"CREATE TABLE orders AS SELECT '{shop}' AS shop, {amount} AS amount")
        conn.close()
        databases.append({"name": f"{shop}_ro", "type": "duckdb", "path": str(database_path)})

    with (tmp_path / "nao_config.yaml").open("w") as f:
        yaml.dump({"project_name": "shared-database-name", "databases": databases}, f)
    return tmp_path


@pytest.mark.parametrize(("database_id", "expected_shop"), [("shop_a_ro", "shop_a"), ("shop_b_ro", "shop_b")])
def test_connections_sharing_database_name_query_their_own_database(
    shared_database_name_project: Path,
    database_id: str,
    expected_shop: str,
):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": "SELECT shop FROM orders",
            "nao_project_folder": str(shared_database_name_project),
            "database_id": database_id,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"] == [{"shop": expected_shop}]


def test_table_access_is_scoped_per_connection_sharing_database_name(shared_database_name_project: Path):
    client = TestClient(app, headers=INTERNAL_HEADERS)
    request = {
        "sql": "SELECT shop FROM orders",
        "nao_project_folder": str(shared_database_name_project),
        "table_access": {
            "enforced": True,
            "tables": [{"database_type": "duckdb", "database": "shop_a_ro", "schema": "main", "table": "orders"}],
        },
    }

    allowed = client.post("/execute_sql", json={**request, "database_id": "shop_a_ro"})
    denied = client.post("/execute_sql", json={**request, "database_id": "shop_b_ro"})

    assert allowed.status_code == 200, allowed.text
    assert denied.status_code == 403
    assert "Denied table(s): main.orders" in denied.json()["detail"]


def test_duplicate_database_connection_names_are_rejected(
    monkeypatch: pytest.MonkeyPatch,
):
    config = SimpleNamespace(
        databases=[
            SimpleNamespace(name="duplicate", type="duckdb"),
            SimpleNamespace(name="duplicate", type="postgres"),
        ]
    )
    monkeypatch.setattr(
        main.NaoConfig,
        "try_load",
        staticmethod(lambda *args, **kwargs: config),
    )

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": "SELECT 1",
            "nao_project_folder": "/unused",
            "database_id": "duplicate",
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 400
    assert "connection names must be unique" in response.json()["detail"]


def test_sanitized_clickhouse_authorization_collision_is_rejected(
    monkeypatch: pytest.MonkeyPatch,
):
    config = SimpleNamespace(
        databases=[
            SimpleNamespace(
                name="analytics prod",
                type="clickhouse",
                allow_listed_only=False,
                exclude_columns=[],
            ),
            SimpleNamespace(
                name="analytics/prod",
                type="clickhouse",
                allow_listed_only=False,
                exclude_columns=[],
            ),
        ]
    )
    monkeypatch.setattr(
        main.NaoConfig,
        "try_load",
        staticmethod(lambda *args, **kwargs: config),
    )

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/validate_sql",
        json={
            "sql": "SELECT 1",
            "nao_project_folder": "/unused",
            "database_id": "analytics prod",
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 400
    assert "authorization identity is ambiguous" in response.json()["detail"]


def test_enforced_empty_access_allows_tableless_query(
    duckdb_project_with_excluded_columns,
):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": "SELECT 1 AS value",
            "nao_project_folder": duckdb_project_with_excluded_columns,
            "table_access": {"enforced": True, "tables": []},
        },
    )

    assert response.status_code == 200, response.text


def test_table_access_is_filtered_to_active_database_folder(
    duckdb_project_with_excluded_columns,
):
    client = TestClient(app, headers=INTERNAL_HEADERS)
    request = {
        "sql": "SELECT name FROM users",
        "nao_project_folder": duckdb_project_with_excluded_columns,
        "table_access": {
            "enforced": True,
            "tables": [
                {
                    "database_type": "duckdb",
                    "database": "other",
                    "schema": "main",
                    "table": "users",
                }
            ],
        },
    }

    denied = client.post("/execute_sql", json=request)
    assert denied.status_code == 403
    assert "main.users" in denied.json()["detail"]

    request["table_access"]["tables"][0]["database"] = "test"
    allowed = client.post("/execute_sql", json=request)
    assert allowed.status_code == 200


@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_row_security_filters_active_database_for_execute_and_validate(
    duckdb_project_with_excluded_columns,
    endpoint,
):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        endpoint,
        json={
            "sql": "SELECT id, name FROM users",
            "nao_project_folder": duckdb_project_with_excluded_columns,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "row_security": {
                "enforced": True,
                "tables": [
                    {
                        "database_type": "duckdb",
                        "database": "test",
                        "schema": "main",
                        "table": "users",
                        "constraint_columns": ["id"],
                        "access": "predicate",
                        "predicate": "id = 1",
                    }
                ],
            },
        },
    )

    assert response.status_code == 200, response.text
    if endpoint == "/execute_sql":
        assert response.json()["data"] == [{"id": 1, "name": "Alice"}]


def test_validate_sql_reuses_guards_without_executing(
    duckdb_project_with_excluded_columns,
):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/validate_sql",
        json={
            "sql": "SELECT name FROM users",
            "nao_project_folder": duckdb_project_with_excluded_columns,
            "table_access": {
                "enforced": True,
                "tables": [
                    {
                        "database_type": "duckdb",
                        "database": "test",
                        "schema": "main",
                        "table": "users",
                    }
                ],
            },
        },
    )

    assert response.status_code == 200
    assert response.json() == {"valid": True, "dialect": "duckdb"}


@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_column_security_rejects_denied_column_for_execute_and_validate(
    duckdb_project_with_excluded_columns,
    endpoint,
):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        endpoint,
        json={
            "sql": "SELECT email FROM users",
            "nao_project_folder": duckdb_project_with_excluded_columns,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "column_security": {
                "enforced": True,
                "tables": [
                    {
                        "database_type": "duckdb",
                        "database": "test",
                        "schema": "main",
                        "table": "users",
                        "restricted_columns": ["email"],
                        "access": "restricted",
                        "denied_columns": ["email"],
                    }
                ],
            },
        },
    )

    assert response.status_code == 400
    assert "main.users.email" in response.json()["detail"]


@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_column_security_does_not_enable_static_exclusions(
    duckdb_project_with_excluded_columns,
    endpoint,
):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        endpoint,
        json={
            "sql": "SELECT email FROM users",
            "nao_project_folder": duckdb_project_with_excluded_columns,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "column_security": {
                "enforced": True,
                "tables": [
                    {
                        "database_type": "duckdb",
                        "database": "test",
                        "schema": "main",
                        "table": "users",
                        "restricted_columns": ["email"],
                        "access": "full",
                    }
                ],
            },
            "row_security": {"enforced": False},
            "enforce_excluded_columns": False,
        },
    )

    assert response.status_code == 200, response.text


def test_column_security_rejects_duplicate_active_table_policies(
    duckdb_project_with_excluded_columns,
):
    table = {
        "database_type": "duckdb",
        "database": "test",
        "schema": "main",
        "table": "users",
        "restricted_columns": ["email"],
    }
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/validate_sql",
        json={
            "sql": "SELECT id FROM users",
            "nao_project_folder": duckdb_project_with_excluded_columns,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "column_security": {
                "enforced": True,
                "tables": [
                    {**table, "access": "full"},
                    {**table, "access": "restricted", "denied_columns": ["email"]},
                ],
            },
        },
    )

    assert response.status_code == 400
    assert "Duplicate column security policy" in response.json()["detail"]


@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
def test_motherduck_excluded_columns_apply_to_execute_and_validate(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    endpoint: str,
):
    class MotherDuckDatabaseConfig:
        name = "motherduck"
        type = "motherduck"
        allow_listed_only = False
        exclude_columns = ["*.email"]

        def get_database_name(self) -> str:
            return "local"

        def column_matches_pattern(self, schema: str, table: str, column: str) -> bool:
            return column != "email"

        def requires_user_access_token(self) -> bool:
            return False

        def execute_sql(self, sql: str):
            assert sql == "SELECT 1 AS value"
            return main.pd.DataFrame([{"value": 1}])

    catalog_path = tmp_path / ".meta/databases/type=motherduck/database=local/columns.json"
    catalog_path.parent.mkdir(parents=True)
    catalog_path.write_text(
        json.dumps(
            {
                "version": 1,
                "schemas": {
                    "main": {
                        "users": [
                            {"name": "id", "type": "INTEGER"},
                            {"name": "email", "type": "VARCHAR"},
                        ]
                    }
                },
            }
        )
    )
    config = SimpleNamespace(databases=[MotherDuckDatabaseConfig()])
    monkeypatch.setattr(
        main.NaoConfig,
        "try_load",
        staticmethod(lambda *args, **kwargs: config),
    )
    client = TestClient(app, headers=INTERNAL_HEADERS)
    base_request = {
        "nao_project_folder": str(tmp_path),
        "table_access": UNENFORCED_TABLE_ACCESS,
        "enforce_excluded_columns": True,
    }

    tableless = client.post(
        endpoint,
        json={**base_request, "sql": "SELECT 1 AS value"},
    )
    assert tableless.status_code == 200, tableless.text

    guarded = client.post(
        endpoint,
        json={**base_request, "sql": "SELECT * FROM users"},
    )
    assert guarded.status_code == (403 if endpoint == "/execute_sql" else 400)
    assert "main.users.email" in guarded.json()["detail"]


@pytest.mark.parametrize(
    ("sql", "query_tag", "executed_sql"),
    [
        ("SELECT 1", None, "SELECT 1"),
        ("SELECT 1", {"comment": "nao user=ada"}, "/* nao user=ada */\nSELECT 1"),
        ("SELECT 1", {"comment": "nao user=ada", "position": "end"}, "SELECT 1\n/* nao user=ada */"),
        ("SELECT 1;\n", {"comment": "nao user=ada", "position": "end"}, "SELECT 1\n/* nao user=ada */;"),
        (
            "SELECT 1",
            {"comment": "nao */ DROP TABLE users; /* !50000 x"},
            "/* nao * / DROP TABLE users; / * !50000 x */\nSELECT 1",
        ),
    ],
)
def test_execute_sql_tags_the_query_sent_to_the_warehouse(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    sql: str,
    query_tag: dict | None,
    executed_sql: str,
):
    executed: list[str] = []

    class DatabaseConfig:
        name = "warehouse"
        type = "duckdb"
        allow_listed_only = False

        def get_database_name(self) -> str:
            return "warehouse"

        def requires_user_access_token(self) -> bool:
            return False

        def execute_sql(self, sql: str):
            executed.append(sql)
            return main.pd.DataFrame({"value": [1]})

    config = SimpleNamespace(databases=[DatabaseConfig()])
    monkeypatch.setattr(main.NaoConfig, "try_load", staticmethod(lambda *args, **kwargs: config))

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": sql,
            "nao_project_folder": str(tmp_path),
            "table_access": UNENFORCED_TABLE_ACCESS,
            **({"query_tag": query_tag} if query_tag else {}),
        },
    )

    assert response.status_code == 200, response.text
    assert executed == [executed_sql]


@pytest.mark.parametrize("execution_path", ["user_token", "guarded_connection"])
def test_execute_sql_tags_the_validated_query_on_every_execution_path(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    execution_path: str,
):
    executed: list[str] = []
    result = main.pd.DataFrame({"value": [1]})

    class DatabaseConfig:
        name = "warehouse"
        type = "duckdb"
        allow_listed_only = True

        def get_database_name(self) -> str:
            return "warehouse"

        def requires_user_access_token(self) -> bool:
            return execution_path == "user_token"

        def connect(self):
            return SimpleNamespace(disconnect=lambda: None)

        def execute_sql(self, sql: str, conn=None):
            executed.append(sql)
            return result

        def execute_sql_with_token(self, sql: str, access_token: str):
            executed.append(sql)
            return result

    config = SimpleNamespace(databases=[DatabaseConfig()])
    monkeypatch.setattr(main.NaoConfig, "try_load", staticmethod(lambda *args, **kwargs: config))
    monkeypatch.setattr(main, "_validate_sql", lambda *args, **kwargs: "SELECT 1 AS validated")

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": "SELECT 1",
            "nao_project_folder": str(tmp_path),
            "table_access": UNENFORCED_TABLE_ACCESS,
            "user_access_token": "token",
            "query_tag": {"comment": "nao"},
        },
    )

    assert response.status_code == 200, response.text
    assert executed == ["/* nao */\nSELECT 1 AS validated"]


def test_execute_sql_serializes_every_column_type(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    pd = main.pd
    result = pd.DataFrame(
        {
            "id": pd.array([1, None], dtype="Int64"),
            "amount": [1.5, float("nan")],
            "price": [main.Decimal("9.99"), main.Decimal("Infinity")],
            "day": [main.date(2024, 1, 2), None],
            "created_at": pd.to_datetime(["2024-01-02 03:04:05.123456", None]).tz_localize("UTC"),
            "precise_at": pd.to_datetime(["2024-01-02 03:04:05.000000001", None]),
            "active": [True, False],
            "payload": [b"raw", None],
            "duration": [pd.Timedelta(hours=1), pd.Timedelta(minutes=30)],
            "array": [main.np.array([1.25, float("inf")]), None],
            "nested": [{"value": [float("-inf")]}, None],
        }
    )

    class DatabaseConfig:
        name = "warehouse"
        type = "duckdb"
        allow_listed_only = False

        def get_database_name(self) -> str:
            return "warehouse"

        def requires_user_access_token(self) -> bool:
            return False

        def execute_sql(self, sql: str):
            return result

    config = SimpleNamespace(databases=[DatabaseConfig()])
    monkeypatch.setattr(main.NaoConfig, "try_load", staticmethod(lambda *args, **kwargs: config))

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={"sql": "SELECT 1", "nao_project_folder": str(tmp_path), "table_access": UNENFORCED_TABLE_ACCESS},
    )

    assert response.status_code == 200, response.text
    assert response.json()["approximate_column_sums"] == [["amount", "1.5"]]
    assert response.json()["non_finite_value_counts"] == [["price", 1]]
    assert response.json()["non_finite_row_indexes"] == [["price", [1]]]
    assert_sql_result(
        response.json(),
        row_count=2,
        columns=list(result.columns),
        expected_data=[
            {
                "id": 1,
                "amount": 1.5,
                "price": 9.99,
                "day": "2024-01-02",
                "created_at": "2024-01-02T03:04:05.123456+00:00",
                "precise_at": "2024-01-02T03:04:05.000000001",
                "active": True,
                "payload": "raw",
                "duration": "PT1H",
                "array": [1.25, None],
                "nested": {"value": [None]},
            },
            {
                "id": None,
                "amount": None,
                "price": None,
                "day": None,
                "created_at": None,
                "precise_at": None,
                "active": False,
                "payload": None,
                "duration": "PT30M",
                "array": None,
                "nested": None,
            },
        ],
    )


def test_execute_sql_simple_duckdb(duckdb_project_folder):
    """Test execute_sql endpoint with a DuckDB in-memory database."""
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/execute_sql",
        json={
            "sql": "SELECT 1 AS id, 'hello' AS message",
            "nao_project_folder": duckdb_project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 200
    assert_sql_result(
        response.json(),
        row_count=1,
        columns=["id", "message"],
        expected_data=[{"id": 1, "message": "hello"}],
    )
    assert response.json()["non_finite_value_counts"] == []


@pytest.mark.parametrize(("projection", "payload"), [("1::VARIANT", 1), ("[1::VARIANT]", [1])])
def test_execute_sql_preserves_decimals_with_duckdb_variant_columns(duckdb_project_folder, projection, payload):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": (
                f"SELECT amount, {projection} AS payload "
                "FROM (VALUES (123456789012345.67::DECIMAL(20, 2)), (0.01::DECIMAL(20, 2))) AS t(amount) "
                "ORDER BY amount"
            ),
            "nao_project_folder": duckdb_project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 200, response.text
    result = response.json()
    assert_sql_result(
        result,
        row_count=2,
        columns=["amount", "payload"],
        expected_data=[
            {"amount": 0.01, "payload": payload},
            {"amount": 123456789012345.67, "payload": payload},
        ],
    )
    assert dict(result["exact_column_sums"])["amount"] == "123456789012345.68"


def test_query_result_marks_nan_when_raw_rows_keep_it_distinct_from_null():
    result = main.TabularResult(columns=["amount"], rows=[(None,), (float("nan"),), (0,)])

    output = json.loads(main._query_result_response(result, "postgres").body)

    assert output["non_finite_value_counts"] == [["amount", 1]]
    assert output["non_finite_row_indexes"] == [["amount", [1]]]
    assert output["data"] == [{"amount": None}, {"amount": None}, {"amount": 0}]
    assert output["exact_column_sums"] == [["amount", "0"]]


def test_query_result_keeps_exact_and_approximate_sums_separate():
    result = main.TabularResult(
        columns=["count", "money", "approximate", "empty", "numeric_text"],
        rows=[
            (9007199254740991, main.Decimal("123456789012345678901234567890.67"), 1, None, "1.25"),
            (2, main.Decimal("0.01"), 0.2, None, "3.75"),
            (None, None, float("inf"), None, None),
        ],
    )

    output = json.loads(main._query_result_response(result, "postgres").body)

    assert dict(output["exact_column_sums"]) == {
        "count": "9007199254740993",
        "money": "123456789012345678901234567890.68",
    }
    assert dict(output["approximate_column_sums"]) == {"approximate": "1.2"}
    assert dict(output["non_finite_value_counts"]) == {"approximate": 1}


@pytest.mark.parametrize(
    ("amount_type", "extra_projection"),
    [
        ("DOUBLE", ""),
        ("FLOAT", ", 1.25::DECIMAL(20, 2) AS price"),
        ("DOUBLE", ", 1::VARIANT AS payload"),
        ("DOUBLE", ", union_value(number := 1) AS payload"),
    ],
)
def test_execute_sql_tracks_non_finite_numbers_beyond_the_preview(duckdb_project_folder, amount_type, extra_projection):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": (
                "SELECT (CASE WHEN i = 117 THEN NULL WHEN i = 118 THEN 'NaN'::DOUBLE "
                "WHEN i = 119 THEN 'Infinity'::DOUBLE ELSE 1.25 END)"
                f"::{amount_type} AS amount, "
                f"(CASE WHEN i = 117 THEN NULL ELSE 1.25 END)::{amount_type} AS nullable_amount"
                f"{extra_projection} FROM range(120) AS t(i) ORDER BY i"
            ),
            "nao_project_folder": duckdb_project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )
    assert response.status_code == 200, response.text
    output = response.json()
    assert output["non_finite_row_indexes"] == [["amount", [118, 119]]]
    assert output["non_finite_value_counts"] == [["amount", 2]]
    assert output["approximate_column_sums"] == [["amount", "146.25"], ["nullable_amount", "148.75"]]
    assert output["data"][99]["amount"] == 1.25
    assert [row["amount"] for row in output["data"][117:]] == [None] * 3


@pytest.fixture
def duckdb_project_with_orders(tmp_path: Path) -> Path:
    database_path = tmp_path / "test.duckdb"
    with duckdb.connect(str(database_path)) as connection:
        connection.execute("CREATE TABLE orders AS SELECT id, 1 AS amount, 0.5 AS rate FROM range(1, 126) AS ids(id)")
        connection.execute("CREATE TABLE order_lines AS SELECT id AS order_id FROM orders CROSS JOIN range(2)")
    (tmp_path / "nao_config.yaml").write_text(
        yaml.safe_dump(
            {
                "project_name": "test-project",
                "databases": [
                    {
                        "name": "test-duckdb",
                        "type": "duckdb",
                        "path": str(database_path),
                    },
                ],
            }
        )
    )
    return tmp_path


@pytest.mark.parametrize(
    ("database_id", "sql", "summable_columns", "can_total_all_matching_rows"),
    [
        ("test-duckdb", "SELECT COUNT(*) AS n FROM main.orders GROUP BY id LIMIT 100", ["n"], True),
        ("legacy-database-name", "SELECT COUNT(*) AS n FROM main.orders GROUP BY id LIMIT 100", ["n"], True),
        ("test-duckdb", "SELECT COUNT(*) AS n FROM main.orders GROUP BY id LIMIT 100 OFFSET 0", ["n"], False),
        ("test-duckdb", "SELECT id, amount, rate FROM main.orders LIMIT 100", [], False),
    ],
)
def test_table_totals_options_uses_saved_query_metadata_without_running_sql(
    duckdb_project_with_orders: Path,
    database_id: str,
    sql: str,
    summable_columns: list[str],
    can_total_all_matching_rows: bool,
):
    client = TestClient(app, headers=INTERNAL_HEADERS)
    query = {
        "sql": sql,
        "nao_project_folder": str(duckdb_project_with_orders),
        "database_id": database_id,
    }
    with patch.object(
        main,
        "plan_result_totals",
        side_effect=AssertionError("SQL must not check totals"),
    ):
        response = client.post("/execute_sql", json={**query, "table_access": UNENFORCED_TABLE_ACCESS})
    assert response.status_code == 200
    output = response.json()
    assert "summable_columns" not in output

    with patch.object(
        main.DuckDBConfig,
        "connect",
        side_effect=AssertionError("Totals must not connect"),
    ):
        response = client.post(
            "/table_totals_options",
            json={**query, "columns": output["columns"], "dialect": output["dialect"]},
        )
    assert response.status_code == 200
    assert response.json() == {
        "summable_columns": summable_columns,
        "can_total_all_matching_rows": can_total_all_matching_rows,
    }


@pytest.mark.parametrize("amount_type", ["DECIMAL(20, 2)", "DOUBLE"])
@pytest.mark.parametrize(
    ("sql", "extra_columns"),
    [
        (
            'SELECT id, amount AS "Net amount", rate FROM main.orders WHERE id <= 120 ORDER BY id LIMIT 100',
            [],
        ),
        (
            "SELECT id, amount AS \"Net amount\", rate, CASE WHEN id <= 60 THEN 'Paid' ELSE 'Unpaid' END AS status "
            "FROM main.orders WHERE id <= 120 ORDER BY id LIMIT 100",
            ["status"],
        ),
        (
            "WITH paid AS (SELECT id, amount AS net, rate FROM main.orders WHERE id <= 120) "
            'SELECT p.id, p.net AS "Net amount", p.rate FROM paid p ORDER BY id LIMIT 100',
            [],
        ),
        (
            'SELECT o.id, o.amount AS "Net amount", o.rate, lines.amount AS line_count FROM main.orders o '
            "LEFT JOIN (SELECT CAST(li.order_id AS BIGINT) AS k, COUNT(*) AS amount FROM main.order_lines li "
            "GROUP BY CAST(li.order_id AS BIGINT)) lines ON CAST(o.id AS BIGINT) = lines.k "
            "WHERE o.id <= 120 ORDER BY o.id LIMIT 100",
            ["line_count"],
        ),
    ],
)
def test_table_totals_reuses_synced_semantic_measures(
    duckdb_project_with_orders: Path,
    sql: str,
    extra_columns: list[str],
    amount_type: str,
):
    project = duckdb_project_with_orders
    approximate = amount_type == "DOUBLE"
    first_amount, last_amount = ("0.25", "0.125") if approximate else ("123456789012345.67", "0.01")
    with duckdb.connect(str(project / "test.duckdb")) as connection:
        connection.execute(f"ALTER TABLE orders ALTER COLUMN amount TYPE {amount_type}")
        connection.execute(
            f"UPDATE orders SET amount = CASE WHEN id = 1 THEN {first_amount} WHEN id = 120 THEN {last_amount} ELSE 0 END"
        )
    config_path = project / "nao_config.yaml"
    config = yaml.safe_load(config_path.read_text())
    config["semantic_layer"] = {"manifest_path": "unused.json", "database": "test-duckdb"}
    config_text = yaml.safe_dump(config)
    config_path.write_text(config_text)
    manifest_path = project / SYNCED_MANIFEST_RELATIVE_PATH
    manifest_path.parent.mkdir(parents=True)
    manifest_path.write_text(
        json.dumps(
            {
                "semantic_models": [
                    {
                        "node_relation": {"database": "test", "schema_name": "main", "alias": "orders"},
                        "measures": [
                            {"agg": "sum", "expr": "amount"},
                            {"agg": "sum", "expr": "rate", "non_additive_dimension": {"name": "day"}},
                            {"agg": "sum", "expr": "id * amount"},
                        ],
                    }
                ]
            }
        )
    )
    request = {
        "sql": sql,
        "columns": ["id", "Net amount", "rate", *extra_columns],
        "nao_project_folder": str(project),
        "database_id": "test-duckdb",
    }

    client = TestClient(app, headers=INTERNAL_HEADERS)
    detail = client.post(
        "/execute_sql",
        json={
            "sql": sql,
            "nao_project_folder": str(project),
            "database_id": "test-duckdb",
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )
    assert detail.status_code == 200, detail.text
    exact_sums = dict(detail.json()["exact_column_sums"])
    approximate_sums = dict(detail.json()["approximate_column_sums"])
    assert exact_sums.get("Net amount") == (None if approximate else first_amount)
    assert approximate_sums.get("Net amount") == (first_amount if approximate else None)
    options = client.post("/table_totals_options", json=request)
    assert options.status_code == 200, options.text
    assert options.json() == {"summable_columns": ["Net amount"], "can_total_all_matching_rows": True}
    summary = client.post("/table_totals", json={**request, "table_access": UNENFORCED_TABLE_ACCESS})
    assert summary.status_code == 200, summary.text
    assert summary.json() == {
        "count": "120",
        "sums": [["Net amount", "0.375" if approximate else "123456789012345.68"]],
        "approximate_columns": ["Net amount"] if approximate else [],
    }
    assert config_path.read_text() == config_text


@pytest.mark.parametrize(
    "sql",
    [
        'SELECT id, amount, rate, COUNT(*) AS "Order count" FROM main.orders '
        "WHERE id <= 122 GROUP BY id, amount, rate ORDER BY id LIMIT 100;",
        "WITH paid AS (SELECT * FROM main.orders WHERE id <= 122) "
        'SELECT id, amount, rate, COUNT(*) AS "Order count" FROM paid GROUP BY id, amount, rate ORDER BY id LIMIT 100;',
        "WITH lines AS (SELECT CAST(li.order_id AS BIGINT) AS k, COUNT(*) AS n FROM main.order_lines li "
        "GROUP BY CAST(li.order_id AS BIGINT)) "
        'SELECT o.id, o.amount, o.rate, COUNT(*) AS "Order count", COUNT(l.n) AS "Joined count" FROM main.orders o '
        "JOIN lines l ON l.k = CAST(o.id AS BIGINT) WHERE o.id <= 122 "
        "GROUP BY o.id, o.amount, o.rate ORDER BY o.id LIMIT 100;",
    ],
)
def test_table_totals_aggregates_one_summary_with_saved_filters_and_current_row_security(
    duckdb_project_with_orders: Path, sql: str
):
    client = TestClient(app, headers=INTERNAL_HEADERS)
    query = {
        "sql": sql,
        "nao_project_folder": str(duckdb_project_with_orders),
        "database_id": "test-duckdb",
        "table_access": UNENFORCED_TABLE_ACCESS,
        "row_security": {
            "enforced": True,
            "tables": [
                {
                    "database_type": "duckdb",
                    "database": "test",
                    "schema": "main",
                    "table": "orders",
                    "constraint_columns": ["id"],
                    "access": "predicate",
                    "predicate": "id > 2",
                }
            ],
        },
    }
    detail = client.post("/execute_sql", json=query)
    assert detail.status_code == 200, detail.text
    assert detail.json()["row_count"] == 100
    assert sum(row["Order count"] for row in detail.json()["data"]) == 100

    with patch.object(main, "_execute_on_connection", wraps=main._execute_on_connection) as execute:
        summary = client.post(
            "/table_totals",
            json={
                **query,
                "columns": detail.json()["columns"],
                "dialect": detail.json()["dialect"],
            },
        )
    assert summary.status_code == 200, summary.text
    assert summary.json() == {
        "count": "120",
        "sums": [["Order count", "120"]],
        "approximate_columns": [],
    }
    execute.assert_called_once()


@pytest.mark.parametrize(
    ("limit", "enforced", "status"),
    [("LIMIT 100 OFFSET 1", False, 400), ("LIMIT 100", True, 403)],
)
def test_table_totals_does_not_execute_unsupported_or_denied_sql(
    duckdb_project_with_orders: Path, limit: str, enforced: bool, status: int
):
    with patch.object(main, "_execute_on_connection") as execute:
        response = TestClient(app, headers=INTERNAL_HEADERS).post(
            "/table_totals",
            json={
                "sql": f"SELECT COUNT(*) AS n FROM main.orders GROUP BY id {limit}",
                "columns": ["n"],
                "nao_project_folder": str(duckdb_project_with_orders),
                "database_id": "test-duckdb",
                "table_access": {"enforced": True, "tables": []} if enforced else UNENFORCED_TABLE_ACCESS,
            },
        )
    assert response.status_code == status, response.text
    execute.assert_not_called()


def test_execute_sql_blocks_star_with_excluded_columns(
    duckdb_project_with_excluded_columns,
):
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/execute_sql",
        json={
            "sql": "SELECT * FROM users",
            "nao_project_folder": duckdb_project_with_excluded_columns,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "enforce_excluded_columns": True,
        },
    )

    assert response.status_code == 403
    assert response.json()["detail"] == (
        "Query blocked because SELECT * would include excluded column(s): main.users.email. "
        "Use SELECT * EXCLUDE (email) to exclude them."
    )


def test_execute_sql_blocks_explicit_excluded_column(
    duckdb_project_with_excluded_columns,
):
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/execute_sql",
        json={
            "sql": "SELECT email FROM users",
            "nao_project_folder": duckdb_project_with_excluded_columns,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "enforce_excluded_columns": True,
        },
    )

    assert response.status_code == 403
    assert "main.users.email" in response.json()["detail"]


@pytest.mark.parametrize("enforce_excluded_columns", [False, None], ids=["disabled", "omitted"])
def test_execute_sql_allows_excluded_column_without_enforcement(
    duckdb_project_with_excluded_columns,
    enforce_excluded_columns,
):
    client = TestClient(app, headers=INTERNAL_HEADERS)
    request = {
        "sql": "SELECT email FROM users",
        "nao_project_folder": duckdb_project_with_excluded_columns,
        "table_access": UNENFORCED_TABLE_ACCESS,
    }
    if enforce_excluded_columns is not None:
        request["enforce_excluded_columns"] = enforce_excluded_columns

    response = client.post("/execute_sql", json=request)

    assert response.status_code == 200
    assert_sql_result(
        response.json(),
        row_count=1,
        columns=["email"],
        expected_data=[{"email": "alice@example.com"}],
    )


def test_execute_sql_allows_table_present_in_synced_context(
    duckdb_project_with_listed_tables_only,
):
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/execute_sql",
        json={
            "sql": "SELECT * FROM orders",
            "nao_project_folder": duckdb_project_with_listed_tables_only,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 200
    assert_sql_result(
        response.json(),
        row_count=1,
        columns=["id", "total"],
        expected_data=[{"id": 1, "total": 25}],
    )


def test_execute_sql_blocks_table_missing_from_synced_context(
    duckdb_project_with_listed_tables_only,
):
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/execute_sql",
        json={
            "sql": "SELECT * FROM users",
            "nao_project_folder": duckdb_project_with_listed_tables_only,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 403
    detail = response.json()["detail"]
    assert "allow_listed_only is enabled" in detail
    assert "Unlisted table(s): main.users" in detail
    assert "Only synced context tables are allowed - list/read context to see them." in detail


class UserTokenDatabaseConfig:
    name = "test-warehouse"
    type = "snowflake"
    allow_listed_only = True
    exclude_columns = ["*.secret"]

    def get_database_name(self) -> str:
        return "analytics"

    def requires_user_access_token(self) -> bool:
        return True

    def has_sync_credentials(self) -> bool:
        return False

    def execute_sql(self, sql: str):
        raise AssertionError("queries must run with the user access token")

    def execute_sql_with_token(self, sql: str, access_token: str):
        assert sql == "SELECT 1 AS value"
        assert access_token == "token"
        return main.pd.DataFrame([{"value": 1}])


@pytest.fixture
def user_token_database(monkeypatch: pytest.MonkeyPatch):
    config = SimpleNamespace(databases=[UserTokenDatabaseConfig()])
    monkeypatch.setattr(
        main.NaoConfig,
        "try_load",
        staticmethod(lambda *args, **kwargs: config),
    )


def post_user_token_query(sql: str, **extra):
    return TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": sql,
            "nao_project_folder": "/unused",
            "table_access": UNENFORCED_TABLE_ACCESS,
            **extra,
        },
    )


def test_user_token_tableless_query_does_not_require_sync_credentials(user_token_database):
    response = post_user_token_query("SELECT 1 AS value", user_access_token="token")

    assert response.status_code == 200
    assert_sql_result(
        response.json(),
        row_count=1,
        columns=["value"],
        expected_data=[{"value": 1}],
    )


@pytest.mark.parametrize(
    ("sql", "extra", "expected_detail"),
    [
        ("SELECT 1 AS value", {}, "nao has no access token for them"),
        ("SELECT * FROM users", {"user_access_token": "token"}, "require sync credentials"),
    ],
)
def test_user_token_database_rejects_queries_it_cannot_run_safely(
    user_token_database, sql: str, extra: dict, expected_detail: str
):
    response = post_user_token_query(sql, **extra)

    assert response.status_code == 400
    assert expected_detail in response.json()["detail"]


def test_execute_sql_with_cte_duckdb(duckdb_project_folder):
    """Test execute_sql endpoint with a DuckDB in-memory database."""
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/execute_sql",
        json={
            "sql": "WITH test AS (SELECT 1 AS id, 'hello' AS message) SELECT * FROM test",
            "nao_project_folder": duckdb_project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 200
    assert_sql_result(
        response.json(),
        row_count=1,
        columns=["id", "message"],
        expected_data=[{"id": 1, "message": "hello"}],
    )


# BigQuery tests (requires SSO authentication)


@pytest.fixture
def bigquery_project_folder():
    """Create a temporary project folder with a BigQuery config using SSO."""
    with tempfile.TemporaryDirectory() as tmpdir:
        config = {
            "project_name": "test-project",
            "databases": [
                {
                    "name": "nao-bigquery",
                    "type": "bigquery",
                    "project_id": "nao-corp",
                    "sso": True,
                }
            ],
        }
        config_path = Path(tmpdir) / "nao_config.yaml"
        with config_path.open("w") as f:
            yaml.dump(config, f)
        yield tmpdir


@pytest.mark.parametrize("endpoint", ["/execute_sql", "/validate_sql"])
@pytest.mark.parametrize(
    "sql", ["SELECT SESSION_USER() AS identity", "SELECT * FROM customer.orders"]
)
def test_cloud_bigquery_sso_never_uses_server_credentials(
    bigquery_project_folder, monkeypatch, endpoint, sql
):
    monkeypatch.setenv("NAO_MODE", "cloud")
    client = TestClient(app, headers=INTERNAL_HEADERS)

    with patch("ibis.bigquery.connect") as connect:
        response = client.post(
            endpoint,
            json={
                "sql": sql,
                "nao_project_folder": bigquery_project_folder,
                "table_access": UNENFORCED_TABLE_ACCESS,
            },
        )

    assert response.status_code == 403, response.text
    assert "service account" in response.json()["detail"]
    connect.assert_not_called()


@pytest.fixture
def env_templated_project_folder():
    """Two databases, one named after an env reference, so an unknown database_id lists the rendered names."""
    with tempfile.TemporaryDirectory() as tmpdir:
        config = {
            "project_name": "test-project",
            "databases": [
                {
                    "name": "db-{{ env('BETTER_AUTH_SECRET') }}",
                    "type": "duckdb",
                    "path": ":memory:",
                },
                {"name": "other", "type": "duckdb", "path": ":memory:"},
            ],
        }
        with (Path(tmpdir) / "nao_config.yaml").open("w") as f:
            yaml.dump(config, f)
        yield tmpdir


def _available_databases(project_folder: str, env_vars: dict[str, str] | None = None):
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/execute_sql",
        json={
            "sql": "SELECT 1",
            "nao_project_folder": project_folder,
            "database_id": "missing",
            "table_access": UNENFORCED_TABLE_ACCESS,
            **({"env_vars": env_vars} if env_vars else {}),
        },
    )
    assert response.status_code == 400, response.text
    return response.json()["detail"]["available_databases"]


def test_cloud_project_config_never_reads_the_server_environment(
    env_templated_project_folder, monkeypatch
):
    monkeypatch.setenv("NAO_MODE", "cloud")

    assert _available_databases(env_templated_project_folder) == ["db-", "other"]


def test_cloud_project_config_reads_the_project_env_vars(
    env_templated_project_folder, monkeypatch
):
    monkeypatch.setenv("NAO_MODE", "cloud")

    databases = _available_databases(
        env_templated_project_folder, {"BETTER_AUTH_SECRET": "project-value"}
    )

    assert databases == ["db-project-value", "other"]


def test_self_hosted_project_config_reads_the_server_environment(
    env_templated_project_folder, monkeypatch
):
    monkeypatch.delenv("NAO_MODE", raising=False)

    assert _available_databases(env_templated_project_folder) == [
        f"db-{INTERNAL_SECRET}",
        "other",
    ]


def test_execute_sql_simple_bigquery(bigquery_project_folder):
    """Test execute_sql endpoint with BigQuery using SSO."""
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/execute_sql",
        json={
            "sql": "SELECT 1 AS id, 'hello' AS message",
            "nao_project_folder": bigquery_project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 200, response.text
    assert_sql_result(
        response.json(),
        row_count=1,
        columns=["id", "message"],
        expected_data=[{"id": 1, "message": "hello"}],
    )


def test_execute_sql_with_cte_bigquery(bigquery_project_folder):
    """Test execute_sql endpoint with a CTE query on BigQuery."""
    client = TestClient(app, headers=INTERNAL_HEADERS)

    cte_sql = """
    WITH users AS (
        SELECT 1 AS id, 'Alice' AS name
        UNION ALL SELECT 2, 'Bob'
        UNION ALL SELECT 3, 'Charlie'
    )
    SELECT * FROM users
    """

    response = client.post(
        "/execute_sql",
        json={
            "sql": cte_sql,
            "nao_project_folder": bigquery_project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert response.status_code == 200, response.text
    assert_sql_result(
        response.json(),
        row_count=3,
        columns=["id", "name"],
        expected_data=[
            {"id": 1, "name": "Alice"},
            {"id": 2, "name": "Bob"},
            {"id": 3, "name": "Charlie"},
        ],
    )


SEMANTIC_MANIFEST_FIXTURE = (
    Path(__file__).resolve().parent.parent.parent.parent
    / "cli"
    / "tests"
    / "nao_core"
    / "semantic_layer"
    / "semantic_manifest.json"
)


@pytest.fixture
def semantic_layer_project_folder():
    """A DuckDB project with a MetricFlow semantic layer synced under semantics/."""
    with tempfile.TemporaryDirectory() as tmpdir:
        project = Path(tmpdir)
        manifest = project / ".meta" / "semantic_layer" / "semantic_manifest.json"
        manifest.parent.mkdir(parents=True)
        manifest.write_text(SEMANTIC_MANIFEST_FIXTURE.read_text())
        config = {
            "project_name": "test-project",
            "databases": [
                {"name": "warehouse", "type": "duckdb", "path": ":memory:"},
                {"name": "other", "type": "duckdb", "path": ":memory:"},
            ],
            "semantic_layer": {
                "type": "metricflow",
                "manifest_path": "dbt/target/semantic_manifest.json",
                "database": "warehouse",
            },
        }
        with (project / "nao_config.yaml").open("w") as f:
            yaml.dump(config, f)
        yield tmpdir


def test_compile_semantic_query(semantic_layer_project_folder):
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/semantic_layer/compile",
        json={
            "nao_project_folder": semantic_layer_project_folder,
            "metrics": ["revenue"],
            "group_by": ["metric_time__month", "order__status"],
            "where": ["{{ Dimension('order__status') }} = 'completed'"],
            "order_by": ["-metric_time__month"],
            "limit": 6,
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["database_id"] == "warehouse"
    assert body["dialect"] == "duckdb"
    assert "SUM(revenue) AS revenue" in body["sql"]
    assert "FROM main.orders" in body["sql"]
    assert "order__status = 'completed'" in body["sql"]
    assert "LIMIT 6" in body["sql"]


def test_compile_semantic_query_reports_unknown_metric(semantic_layer_project_folder):
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/semantic_layer/compile",
        json={"nao_project_folder": semantic_layer_project_folder, "metrics": ["revenu"]},
    )

    assert response.status_code == 422
    assert "revenue" in response.json()["detail"]


def test_compile_semantic_query_without_semantic_layer(duckdb_project_folder):
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/semantic_layer/compile",
        json={"nao_project_folder": duckdb_project_folder, "metrics": ["revenue"]},
    )

    assert response.status_code == 400
    assert "semantic_layer" in response.json()["detail"]


def test_describe_semantic_layer(semantic_layer_project_folder):
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/semantic_layer/catalog",
        json={"nao_project_folder": semantic_layer_project_folder},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    metrics = {metric["name"]: metric for metric in body["metrics"]}
    dimensions = {dimension["name"]: dimension for dimension in body["dimensions"]}
    assert set(metrics) == {"average_order_value", "orders", "revenue"}
    assert metrics["revenue"]["label"] == "Revenue"
    assert "order__status" in metrics["revenue"]["dimensions"]
    assert dimensions["order__ordered_at"]["type"] == "time"
    assert dimensions["order__ordered_at"]["granularity"] == "day"
    assert dimensions["order__status"]["description"] == "Order status"


def test_describe_semantic_layer_without_semantic_layer(duckdb_project_folder):
    client = TestClient(app, headers=INTERNAL_HEADERS)

    response = client.post(
        "/semantic_layer/catalog",
        json={"nao_project_folder": duckdb_project_folder},
    )

    assert response.status_code == 400
    assert "semantic_layer" in response.json()["detail"]


USERS_BOARD = """
queries:
  users: SELECT {columns} FROM users
charts:
  users:
    type: table
    query: users
rows: [users]
"""


def render_users_board(project_folder: str, columns: str):
    pytest.importorskip("dbt_charts")
    return TestClient(app, headers=INTERNAL_HEADERS).post(
        "/dbt_charts/render",
        json={
            "board": USERS_BOARD.format(columns=columns),
            "format": "text",
            "nao_project_folder": project_folder,
            "table_access": UNENFORCED_TABLE_ACCESS,
            "enforce_excluded_columns": True,
        },
    )


def test_dbt_charts_board_runs_its_queries_on_the_project_database(duckdb_project_with_excluded_columns):
    response = render_users_board(duckdb_project_with_excluded_columns, "id, name")

    assert response.status_code == 200, response.text
    assert response.json()["errors"] == []
    assert "Alice" in response.json()["output"]


def test_dbt_charts_board_queries_go_through_the_sql_guards(duckdb_project_with_excluded_columns):
    response = render_users_board(duckdb_project_with_excluded_columns, "email")

    assert response.status_code == 200, response.text
    assert "excluded column(s): main.users.email" in " ".join(response.json()["errors"])
    assert "alice@example.com" not in response.json()["output"]


def test_dbt_charts_board_file_is_listed_and_renders_from_its_path(duckdb_project_with_excluded_columns):
    pytest.importorskip("dbt_charts")
    board_file = Path(duckdb_project_with_excluded_columns) / "repos" / "shop" / "charts" / "users.yml"
    board_file.parent.mkdir(parents=True)
    board_file.write_text("title: Users\n" + USERS_BOARD.format(columns="id, name"))
    client = TestClient(app, headers=INTERNAL_HEADERS)

    listed = client.post("/dbt_charts/boards", json={"nao_project_folder": duckdb_project_with_excluded_columns})
    rendered = client.post(
        "/dbt_charts/render",
        json={
            "path": "repos/shop/charts/users.yml",
            "format": "text",
            "nao_project_folder": duckdb_project_with_excluded_columns,
            "table_access": UNENFORCED_TABLE_ACCESS,
        },
    )

    assert listed.status_code == 200, listed.text
    assert [(board["path"], board["title"], board["chart_types"]) for board in listed.json()["boards"]] == [
        ("repos/shop/charts/users.yml", "Users", ["table"])
    ]
    assert rendered.status_code == 200, rendered.text
    assert rendered.json()["errors"] == []
    assert "Alice" in rendered.json()["output"]


def test_dbt_charts_board_query_carries_the_tag_of_its_database(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    pytest.importorskip("dbt_charts")
    executed: list[str] = []

    class DatabaseConfig:
        name = "warehouse"
        type = "duckdb"
        allow_listed_only = False

        def get_database_name(self) -> str:
            return "warehouse"

        def requires_user_access_token(self) -> bool:
            return False

        def execute_sql(self, sql: str):
            executed.append(sql)
            return main.pd.DataFrame({"id": [1]})

    config = SimpleNamespace(databases=[DatabaseConfig()])
    monkeypatch.setattr(main.NaoConfig, "try_load", staticmethod(lambda *args, **kwargs: config))

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/dbt_charts/render",
        json={
            "board": USERS_BOARD.format(columns="id"),
            "format": "text",
            "nao_project_folder": str(tmp_path),
            "table_access": UNENFORCED_TABLE_ACCESS,
            "query_tag": {"comment": "nao"},
            "query_tags": {"warehouse": {"comment": "nao warehouse"}, "lake": {"comment": "nao lake"}},
        },
    )

    assert response.status_code == 200, response.text
    assert [sql.splitlines()[0] for sql in executed] == ["/* nao warehouse */"]


def test_dbt_charts_routes_say_when_the_extra_is_not_installed(monkeypatch):
    monkeypatch.delattr(nao_core, "dbt_charts", raising=False)
    monkeypatch.setitem(sys.modules, "nao_core.dbt_charts", None)

    response = TestClient(app, headers=INTERNAL_HEADERS).get("/dbt_charts/skills/chart")

    assert response.status_code == 501
    assert "nao-core[dbt-charts]" in response.json()["detail"]


@pytest.mark.parametrize(("name", "status_code"), [("chart", 200), ("not-a-skill", 404)])
def test_dbt_charts_skill_is_read_from_the_installed_package(name: str, status_code: int):
    pytest.importorskip("dbt_charts")

    response = TestClient(app, headers=INTERNAL_HEADERS).get(f"/dbt_charts/skills/{name}")

    assert response.status_code == status_code


def test_execute_sql_pools_remote_connections_and_reconnects_once_on_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    from typing import Literal

    from nao_core.config.databases.base import DatabaseConfig, TabularResult

    connect_calls = 0
    disconnect_calls = 0
    fail_first_reused = True

    class FakeRemoteDb(DatabaseConfig):
        type: Literal["postgres"] = "postgres"
        host: str = "db.internal"

        @classmethod
        def promptConfig(cls):
            raise NotImplementedError

        def get_database_name(self) -> str:
            return "analytics"

        def connect(self):
            nonlocal connect_calls
            connect_calls += 1

            def _disconnect():
                nonlocal disconnect_calls
                disconnect_calls += 1

            return SimpleNamespace(id=connect_calls, disconnect=_disconnect)

        def execute_sql_tabular(self, sql: str, conn=None):
            nonlocal fail_first_reused
            if conn is not None and conn.id == 1 and fail_first_reused and "retry_me" in sql:
                fail_first_reused = False
                raise ConnectionError("server closed the connection unexpectedly")
            return TabularResult(columns=["conn_id"], rows=[(conn.id if conn else 0,)])

    config = SimpleNamespace(databases=[FakeRemoteDb(name="remote_pg")])
    (tmp_path / "nao_config.yaml").write_text("project_name: pool-test\n")
    monkeypatch.setattr(main.NaoConfig, "try_load", staticmethod(lambda *args, **kwargs: config))
    main.clear_runtime_caches()

    try:
        with TestClient(app, headers=INTERNAL_HEADERS) as client:
            r1 = client.post(
                "/execute_sql",
                json={
                    "sql": "SELECT 1",
                    "nao_project_folder": str(tmp_path),
                    "table_access": UNENFORCED_TABLE_ACCESS,
                },
            )
            r2 = client.post(
                "/execute_sql",
                json={
                    "sql": "SELECT 2",
                    "nao_project_folder": str(tmp_path),
                    "table_access": UNENFORCED_TABLE_ACCESS,
                },
            )
            r3 = client.post(
                "/execute_sql",
                json={
                    "sql": "SELECT 3 -- retry_me",
                    "nao_project_folder": str(tmp_path),
                    "table_access": UNENFORCED_TABLE_ACCESS,
                },
            )

        assert r1.status_code == 200 and r1.json()["data"] == [{"conn_id": 1}]
        assert r2.status_code == 200 and r2.json()["data"] == [{"conn_id": 1}]
        assert r3.status_code == 200 and r3.json()["data"] == [{"conn_id": 2}]
        assert connect_calls == 2
        assert disconnect_calls == 2
    finally:
        main.clear_runtime_caches()


def test_project_config_cache_reuses_and_invalidates_on_file_edit(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    cfg = tmp_path / "nao_config.yaml"
    cfg.write_text("project_name: v1\n")
    load_calls = 0
    original_try_load = main.NaoConfig.try_load

    def counting_try_load(*args, **kwargs):
        nonlocal load_calls
        load_calls += 1
        return original_try_load(*args, **kwargs)

    monkeypatch.setattr(main.NaoConfig, "try_load", staticmethod(counting_try_load))
    main.clear_runtime_caches()

    first = main._load_project_config(tmp_path, None)
    second = main._load_project_config(tmp_path, None)
    assert first is second
    assert first.project_name == "v1"
    assert load_calls == 1

    cfg.write_text("project_name: v2-updated\n")
    third = main._load_project_config(tmp_path, None)
    assert third is not first
    assert third.project_name == "v2-updated"
    assert load_calls == 2


def _pooled_fake_db(executed: list[tuple[int, str]], failures: set[int]):
    from typing import Literal

    from nao_core.config.databases.base import DatabaseConfig, TabularResult

    connections = iter(range(1, 100))

    class PooledFakeDb(DatabaseConfig):
        type: Literal["postgres"] = "postgres"
        host: str = "db.internal"

        @classmethod
        def promptConfig(cls):
            raise NotImplementedError

        def get_database_name(self) -> str:
            return "analytics"

        def connect(self):
            return SimpleNamespace(id=next(connections), disconnect=lambda: None)

        def execute_sql_tabular(self, sql: str, conn=None):
            executed.append((conn.id, sql))
            if conn.id in failures:
                failures.discard(conn.id)
                raise ConnectionError("server closed the connection unexpectedly")
            return TabularResult(columns=["conn_id"], rows=[(conn.id,)])

    return PooledFakeDb(name="remote_pg")


def _seed_pool(db_config) -> None:
    conn, _, created_at, pool_key = main._CONNECTION_POOL.checkout(db_config)
    main._CONNECTION_POOL.checkin(pool_key, conn, created_at=created_at, healthy=True)


@pytest.mark.parametrize(
    ("sql", "second_connection_id"),
    [
        ("SELECT 1", 1),
        ("SELECT set_config('search_path', 'other', false)", 2),
        ("SELECT nextval('event_ids')", 2),
        ("SELECT event_ids.nextval", 2),
        ("INSERT INTO events VALUES (1)", 2),
    ],
)
def test_pool_reuses_only_connections_that_ran_a_stateless_read(sql: str, second_connection_id: int):
    executed: list[tuple[int, str]] = []
    db_config = _pooled_fake_db(executed, failures=set())
    main.clear_runtime_caches()
    try:
        main._execute_sql_unguarded_pooled(db_config, sql, prefer_tabular=True)
        main._execute_sql_unguarded_pooled(db_config, "SELECT 2", prefer_tabular=True)
    finally:
        main.clear_runtime_caches()

    assert [connection_id for connection_id, _ in executed] == [1, second_connection_id]


@pytest.mark.parametrize(
    ("sql", "replayed"),
    [("SELECT 2", True), ("SELECT nextval('event_ids')", False), ("INSERT INTO events VALUES (1)", False)],
)
def test_pool_replays_only_stateless_reads_after_a_dead_connection(sql: str, replayed: bool):
    executed: list[tuple[int, str]] = []
    db_config = _pooled_fake_db(executed, failures={1})
    main.clear_runtime_caches()
    try:
        _seed_pool(db_config)
        if replayed:
            main._execute_sql_unguarded_pooled(db_config, sql, prefer_tabular=True)
        else:
            with pytest.raises(ConnectionError):
                main._execute_sql_unguarded_pooled(db_config, sql, prefer_tabular=True)
    finally:
        main.clear_runtime_caches()

    assert executed == ([(1, sql), (2, sql)] if replayed else [(1, sql)])


def test_pool_reconnects_when_a_guard_fails_on_a_dead_connection():
    from nao_core.config.databases.allow_listed_only_guard import AllowListedOnlyGuardError

    executed: list[tuple[int, str]] = []
    db_config = _pooled_fake_db(executed, failures=set())
    main.clear_runtime_caches()

    def validate_then_execute(conn):
        if conn.id == 1:
            raise AllowListedOnlyGuardError("live schemas could not be listed") from ConnectionError("closed")
        return db_config.execute_sql_tabular("INSERT INTO events VALUES (1)", conn=conn)

    try:
        _seed_pool(db_config)
        result = main._run_on_pooled_connection(db_config, "INSERT INTO events VALUES (1)", validate_then_execute)
    finally:
        main.clear_runtime_caches()

    assert result.rows == [(2,)]


@pytest.mark.parametrize(
    ("database_type", "sql"),
    [
        ("mssql", "SELECT * FROM t WITH (TABLOCKX, HOLDLOCK)"),
        ("postgres", "SELECT * FROM t FOR UPDATE"),
        ("mysql", "SELECT @v := secret_col FROM t"),
        ("mysql", "SELECT a FROM t /*! INTO @v */"),
        ("mysql", "SELECT 1 /*!, GET_LOCK('x', 0) */"),
        ("starrocks", "SELECT @v"),
        ("mysql", "SELECT @@session.sql_mode"),
    ],
)
def test_locks_and_session_variables_are_not_stateless_reads(database_type: str, sql: str):
    assert main._is_stateless_read("SELECT a FROM t", SimpleNamespace(type=database_type))
    assert not main._is_stateless_read(sql, SimpleNamespace(type=database_type))


@pytest.mark.parametrize(("autocommit", "rolled_back"), [(False, True), (True, False)])
def test_pool_rolls_back_the_open_transaction_of_a_returned_connection(autocommit: bool, rolled_back: bool):
    executed: list[tuple[int, str]] = []
    db_config = _pooled_fake_db(executed, failures=set())
    driver_connection = SimpleNamespace(autocommit=autocommit, rollback=Mock())
    main.clear_runtime_caches()
    try:
        _, _, created_at, pool_key = main._CONNECTION_POOL.checkout(db_config)
        conn = SimpleNamespace(con=driver_connection, disconnect=lambda: None)
        main._CONNECTION_POOL.checkin(pool_key, conn, created_at=created_at, healthy=True)
        reused, was_reused, _, _ = main._CONNECTION_POOL.checkout(db_config)
    finally:
        main.clear_runtime_caches()

    assert was_reused and reused is conn
    assert driver_connection.rollback.called == rolled_back


def test_pool_closes_a_connection_whose_transaction_cannot_be_rolled_back():
    executed: list[tuple[int, str]] = []
    db_config = _pooled_fake_db(executed, failures=set())
    disconnect = Mock()
    main.clear_runtime_caches()
    try:
        _, _, created_at, pool_key = main._CONNECTION_POOL.checkout(db_config)
        driver_connection = SimpleNamespace(autocommit=False, rollback=Mock(side_effect=RuntimeError("closed")))
        main._CONNECTION_POOL.checkin(
            pool_key, SimpleNamespace(con=driver_connection, disconnect=disconnect), created_at=created_at, healthy=True
        )
        _, was_reused, _, _ = main._CONNECTION_POOL.checkout(db_config)
    finally:
        main.clear_runtime_caches()

    assert not was_reused
    disconnect.assert_called_once()


def test_pool_sweep_closes_idle_connections(monkeypatch: pytest.MonkeyPatch):
    pool = main._WarehouseConnectionPool(idle_ttl_seconds=10.0)
    executed: list[tuple[int, str]] = []
    db_config = _pooled_fake_db(executed, failures=set())
    disconnect = Mock()
    now = time.monotonic()
    _, _, created_at, pool_key = pool.checkout(db_config)
    pool.checkin(pool_key, SimpleNamespace(disconnect=disconnect), created_at=created_at, healthy=True)

    pool.close_idle()
    disconnect.assert_not_called()

    monkeypatch.setattr(main.time, "monotonic", lambda: now + 11.0)
    pool.close_idle()

    disconnect.assert_called_once()


def test_token_validation_reconnects_when_a_guard_fails_on_a_dead_connection(monkeypatch: pytest.MonkeyPatch):
    from nao_core.config.databases.allow_listed_only_guard import AllowListedOnlyGuardError

    executed: list[tuple[int, str]] = []
    db_config = _pooled_fake_db(executed, failures=set())
    validated_on: list[int] = []

    def validate_sql(*_args, conn, **_kwargs):
        validated_on.append(conn.id)
        if conn.id == 1:
            raise AllowListedOnlyGuardError("live schemas could not be listed") from ConnectionError("closed")
        return "SELECT 1"

    monkeypatch.setattr(main, "_validate_sql", validate_sql)
    monkeypatch.setattr(main, "_assert_token_request_can_validate", lambda *_args: None)
    monkeypatch.setattr(main, "query_references_base_tables", lambda *_args: True)
    request = SimpleNamespace(sql="SELECT 1", enforce_excluded_columns=False)
    main.clear_runtime_caches()
    try:
        _seed_pool(db_config)
        main._validate_request(request, db_config, Path("."), {("public", "t")}, None, None, "db")
        main._validate_request(request, db_config, Path("."), {("public", "t")}, None, None, "db")
    finally:
        main.clear_runtime_caches()

    assert validated_on == [1, 2, 2]


@pytest.mark.parametrize(
    ("needs_allow_listed", "needs_row_security", "shares_one_lookup"),
    [(True, False, False), (True, True, True), (False, True, False)],
)
def test_guards_never_resolve_tables_from_metadata_cached_by_an_earlier_request(
    needs_allow_listed: bool, needs_row_security: bool, shares_one_lookup: bool
):
    first = main._request_schema_cache(needs_allow_listed, needs_row_security)
    second = main._request_schema_cache(needs_allow_listed, needs_row_security)

    assert (first is not None) == shares_one_lookup
    assert first is None or first is not second


def test_project_config_cache_skips_a_from_file_changed_during_the_load(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    (tmp_path / "nao_config.yaml").write_text("project_name: refs\n")
    tables = tmp_path / "tables.yml"
    tables.write_text("- orders\n")
    load_calls = 0

    def try_load(*_args, **_kwargs):
        nonlocal load_calls
        load_calls += 1
        config = main.NaoConfig(project_name="refs")
        config._file_references.files[("databases",)] = "tables.yml"
        return config

    monkeypatch.setattr(main.NaoConfig, "try_load", staticmethod(try_load))
    main.clear_runtime_caches()
    try:
        main._load_project_config(tmp_path, None)
        main._load_project_config(tmp_path, None)
        assert load_calls == 2

        monkeypatch.setattr(main, "_RACY_FILE_WINDOW_NS", 0)
        main._load_project_config(tmp_path, None)
        main._load_project_config(tmp_path, None)
    finally:
        main.clear_runtime_caches()

    assert load_calls == 3
