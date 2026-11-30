import json
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from pydantic import ValidationError

from nao_core.config.base import NaoConfig
from nao_core.config.databases import DatabaseType, OracleConfig, parse_database_config
from nao_core.deps import get_required_extras


class FakeConnection:
    def list_tables(self, database: str) -> list[str]:
        assert database == "APP"
        return ["ORDERS", "Orders"]

    def table(self, name: str, database: str) -> Any:
        assert database == "APP"
        assert name in ("ORDERS", "Orders")
        return SimpleNamespace(schema=lambda: {"ID": None, "SECRET": None})

    def disconnect(self) -> None:
        pass


def config(**kwargs: Any) -> OracleConfig:
    return OracleConfig(name="sales", host="localhost", service_name="service", user="app", password="", **kwargs)


def test_registry_and_config_union():
    data = {
        "type": "oracle",
        "name": "sales",
        "host": "localhost",
        "service_name": "service",
        "user": "app",
        "password": "",
    }
    assert isinstance(parse_database_config(data), OracleConfig)
    project = NaoConfig.model_validate({"project_name": "test", "databases": [data]})
    assert isinstance(project.databases[0], OracleConfig)
    assert get_required_extras(project) == ["oracle"]
    assert any(choice.value == DatabaseType.ORACLE.value for choice in DatabaseType.choices())


def test_standard_json_configuration_supports_all_schemas_and_literal_secret():
    import yaml

    from nao_core.config.secrets import process_secrets

    password = "fake{{ env('UNEXPECTED') }}"
    config_data = {
        "project_name": "test",
        "databases": [
            {
                "type": "oracle",
                "name": "TEST",
                "dsn": "localhost/test",
                "user": "TEST",
                "password": password,
                "all_schemas": True,
                "include": ["*.BI_*", "*.bi_*"],
                "allow_listed_only": True,
            }
        ],
        "llm": {
            "annotation_model": "model",
            "providers": [{"provider": "openai", "api_key": "fake", "models": [{"id": "model", "default": True}]}],
        },
    }
    content = "# generated config\n" + json.dumps(config_data).replace("{{", r"\u007b\u007b")
    resolved, missing = process_secrets(content, extra_env={}, process_env=False)
    project = NaoConfig.model_validate(yaml.safe_load(resolved))
    assert not missing
    assert cast(OracleConfig, project.databases[0]).all_schemas
    assert project.databases[0].matches_pattern("APP", "BI_ACTIVITY")
    assert project.databases[0].matches_pattern("APP", "bi_activity")
    assert not project.databases[0].matches_pattern("APP", "OTHER")
    assert project.databases[0].allow_listed_only
    assert cast(OracleConfig, project.databases[0]).password == password


def test_load_oracle_config_with_environment_secret(tmp_path: Path):
    content = (
        "project_name: test\ndatabases:\n  - type: oracle\n    name: sales\n"
        "    dsn: localhost/service\n    user: app\n    password: ${{ env('ORACLE_PASSWORD') }}\n"
    )
    (tmp_path / "nao_config.yaml").write_text(content, encoding="utf-8")
    password = "fake-password"
    project = NaoConfig.load(tmp_path, extra_env={"ORACLE_PASSWORD": password}, process_env=False)
    assert cast(OracleConfig, project.databases[0]).password == password


@pytest.mark.parametrize("fields", [{}, {"host": "h"}, {"dsn": "x", "host": "h"}, {"port": 0, "dsn": "x"}])
def test_invalid_connection(fields: dict[str, Any]):
    with pytest.raises(ValidationError):
        OracleConfig.model_validate({"name": "test", "user": "u", "password": "", **fields})


@pytest.mark.parametrize("dsn", [None, "my_tns_alias"])
def test_connect_forwards_only_selected_connection_mode(monkeypatch: pytest.MonkeyPatch, dsn: str | None):
    calls: list[dict] = []
    monkeypatch.setattr("nao_core.deps.require_database_backend", lambda name: None)
    monkeypatch.setitem(
        sys.modules, "ibis", SimpleNamespace(oracle=SimpleNamespace(connect=lambda **kw: calls.append(kw)))
    )
    db = config() if dsn is None else OracleConfig(name="sales", dsn=dsn, user="app", password="")
    db.connect()
    expected: dict[str, Any] = {"user": "app", "password": ""}
    expected.update({"host": "localhost", "port": 1521, "service_name": "service"} if dsn is None else {"dsn": dsn})
    assert calls == [expected]


class SessionConnection:
    def __init__(self, fail: bool = False):
        self.fail = fail
        self.executed: list[str] = []
        self.disconnected = False

    def raw_sql(self, sql: str) -> Any:
        self.executed.append(sql)
        if self.fail:
            raise RuntimeError("ORA-01435: user does not exist")
        return SimpleNamespace(close=lambda: None)

    def disconnect(self) -> None:
        self.disconnected = True


@pytest.mark.parametrize(
    ("fields", "default_schema", "session_sql"),
    [
        ({}, "APP", []),
        ({"schema_name": "OTHER"}, "OTHER", ['ALTER SESSION SET CURRENT_SCHEMA = "OTHER"']),
        ({"all_schemas": True}, "APP", []),
    ],
)
def test_session_resolves_unqualified_names_in_the_default_schema(
    monkeypatch: pytest.MonkeyPatch, fields: dict[str, Any], default_schema: str, session_sql: list[str]
):
    conn = SessionConnection()
    monkeypatch.setattr(OracleConfig, "_open_connection", lambda _: conn)
    db = config(**fields)
    db.connect()
    assert conn.executed == session_sql
    assert db.get_default_schema() == default_schema


def test_connect_closes_the_connection_when_the_schema_cannot_be_used(monkeypatch: pytest.MonkeyPatch):
    conn = SessionConnection(fail=True)
    monkeypatch.setattr(OracleConfig, "_open_connection", lambda _: conn)
    with pytest.raises(RuntimeError, match="ORA-01435"):
        config(schema_name="MISSING").connect()
    assert conn.disconnected


def test_context_uses_schema_and_filters_columns_and_preview():
    db = config(schema_name="APP", exclude_columns=["APP.ORDERS.SECRET"])
    conn = FakeConnection()
    assert db.get_schemas(cast(Any, conn)) == ["APP"]
    context = db.create_context(cast(Any, conn), "APP", "ORDERS")
    assert [column["name"] for column in context.columns()] == ["ID"]
    assert context._prepare_preview_row({"ID": 1, "SECRET": "private"}) == {"ID": 1}
    assert '"APP"."ORDERS"' in context._build_top_values_query({"name": "ID"})
    assert "FETCH FIRST 10 ROWS ONLY" in context._build_top_values_query({"name": "ID"})
    assert context._quote('a"b') == '"a""b"'
    assert "BINARY_DOUBLE" in context._build_profiling_query({"name": "ID", "type": "int64"})


def test_all_schemas_discovery_uses_only_accessible_objects():
    calls = []

    class Cursor:
        def fetchall(self):
            return [("APP",), ("OTHER",)]

        def close(self):
            calls.append("closed")

    def raw_sql(sql):
        calls.append(sql)
        return Cursor()

    db = config(all_schemas=True)
    assert db.get_schemas(cast(Any, SimpleNamespace(raw_sql=raw_sql))) == ["APP", "OTHER"]
    assert "all_tables" in calls[0]
    assert "all_views" in calls[0]
    assert calls[1] == "closed"


def test_all_schemas_cannot_be_combined_with_specific_schema():
    with pytest.raises(ValidationError):
        config(all_schemas=True, schema_name="APP")


def test_all_schemas_connection_check_accepts_empty_catalog(monkeypatch: pytest.MonkeyPatch):
    class Cursor:
        def fetchall(self):
            return []

        def close(self):
            pass

    class Connection:
        def raw_sql(self, sql):
            return Cursor()

        def disconnect(self):
            pass

    monkeypatch.setattr(OracleConfig, "connect", lambda _: Connection())
    success, _ = config(all_schemas=True).check_connection()
    assert success


def test_all_schemas_uses_parameterized_oracle_metadata():
    from ibis.backends.oracle import Backend

    calls = []

    class Cursor:
        def fetchall(self):
            return [("ID", "NUMBER", 10, 0, "N")]

        def close(self):
            calls.append("closed")

    class Connection:
        compiler = Backend.compiler

        def raw_sql(self, sql, **params):
            calls.append((sql, params))
            return Cursor()

    context = config(all_schemas=True).create_context(cast(Any, Connection()), "OTHER", "ORDERS")
    assert [column["name"] for column in context.columns()] == ["ID"]
    assert calls[0][1] == {"table_name": "ORDERS", "owner": "OTHER"}
    assert calls[1] == "closed"


def test_all_schemas_compiles_filtered_metadata_without_network(monkeypatch: pytest.MonkeyPatch):
    import oracledb

    calls = []

    class Cursor:
        def execute(self, query: str, **kwargs: Any) -> None:
            calls.append((query, kwargs))

        def fetchall(self) -> list[tuple]:
            return [("ID", "NUMBER", 10, 0, "N"), ("SECRET", "VARCHAR2", None, None, "Y")]

        def close(self) -> None:
            pass

    class Connection:
        username = "app"

        def cursor(self) -> Cursor:
            return Cursor()

        def commit(self) -> None:
            pass

        def close(self) -> None:
            pass

    monkeypatch.setattr(oracledb, "connect", lambda *args, **kwargs: Connection())
    db = config(all_schemas=True, exclude_columns=["APP.ORDERS.SECRET"])
    conn = db.connect()
    try:
        context = db.create_context(conn, "APP", "ORDERS")
        assert [column["name"] for column in context.columns()] == ["ID"]
        assert context.columns()[0]["nullable"] is False
        assert [column["name"] for column in context.all_columns() or []] == ["ID", "SECRET"]
        compiled = conn.compile(context.table.select("ID").limit(10))
        assert '"APP"."ORDERS"' in compiled
        assert '"SECRET"' not in compiled
        assert len(calls) == 1
        query, params = calls[0]
        assert "nullable = 'Y'" not in query
        assert "FROM all_tab_columns" in query
        assert params == {"table_name": "ORDERS", "owner": "APP"}
    finally:
        conn.disconnect()


def test_preview_selects_only_permitted_columns():
    class Table:
        def schema(self) -> dict:
            return {"ID": None, "SECRET": None}

        def select(self, *names: str) -> Any:
            assert names == ("ID",)
            return self

        def limit(self, limit: int) -> Any:
            assert limit == 10
            return self

        def execute(self) -> Any:
            return SimpleNamespace(iterrows=lambda: [(0, SimpleNamespace(to_dict=lambda: {"ID": 1}))])

    conn = SimpleNamespace(table=lambda *args, **kwargs: Table())
    context = config(exclude_columns=["APP.ORDERS.SECRET"]).create_context(cast(Any, conn), "APP", "ORDERS")
    assert context.preview() == [{"ID": 1}]


def test_preview_skips_query_if_all_columns_are_excluded():
    context = config(exclude_columns=["APP.ORDERS.*"]).create_context(cast(Any, FakeConnection()), "APP", "ORDERS")
    assert context.preview() == []


@pytest.mark.parametrize("failure", ["connect", "list", "disconnect"])
def test_check_connection_does_not_expose_driver_errors(monkeypatch: pytest.MonkeyPatch, failure: str):
    secret = "FAKE_ORACLE_PASSWORD"

    class Connection(FakeConnection):
        def list_tables(self, database: str) -> list[str]:
            if failure == "list":
                raise RuntimeError(secret)
            return super().list_tables(database)

        def disconnect(self) -> None:
            if failure == "disconnect":
                raise RuntimeError(secret)

    def connect(_: OracleConfig) -> Any:
        if failure == "connect":
            raise RuntimeError(secret)
        return Connection()

    monkeypatch.setattr(OracleConfig, "connect", connect)
    success, message = config().check_connection()
    assert not success
    assert secret not in message


def test_real_ibis_backend_discovers_and_compiles_without_network(monkeypatch: pytest.MonkeyPatch):
    import oracledb

    queries: list[str] = []

    class Cursor:
        def execute(self, query: str, **kwargs: Any) -> None:
            queries.append(query)

        def fetchall(self) -> list[tuple]:
            if "all_tab_columns" in queries[-1].lower():
                return [("ID", "NUMBER", 10, 0, True), ("SECRET", "VARCHAR2", None, None, True)]
            return [("ORDERS",)]

        def close(self) -> None:
            pass

    class Connection:
        username = "app"

        def cursor(self) -> Cursor:
            return Cursor()

        def commit(self) -> None:
            pass

        def close(self) -> None:
            pass

    monkeypatch.setattr(oracledb, "connect", lambda *args, **kwargs: Connection())
    db = config(exclude_columns=["APP.ORDERS.SECRET"])
    conn = db.connect()
    try:
        assert conn.list_tables(database="APP") == ["ORDERS"]
        context = db.create_context(conn, "APP", "ORDERS")
        assert [column["name"] for column in context.columns()] == ["ID"]
        compiled = conn.compile(context.table.select(*(col["name"] for col in context.columns())).limit(10))
        assert '"APP"."ORDERS"' in compiled
        assert '"SECRET"' not in compiled
        assert "FETCH FIRST 10 ROWS ONLY" in compiled.upper()
    finally:
        conn.disconnect()
