from typing import Any
from unittest.mock import MagicMock

import pandas as pd
import pytest

from nao_core.config.databases.snowflake import SnowflakeAuthMode, SnowflakeConfig


@pytest.mark.parametrize(
    ("auth_mode", "expected"),
    [(SnowflakeAuthMode.CREDENTIALS, False), (SnowflakeAuthMode.EXTERNAL_OAUTH, True)],
)
def test_requires_user_access_token_only_in_external_oauth_mode(auth_mode: SnowflakeAuthMode, expected: bool):
    assert _snowflake_config(auth_mode=auth_mode).requires_user_access_token() is expected


def test_external_oauth_refuses_queries_with_the_configured_account():
    config = _snowflake_config(auth_mode=SnowflakeAuthMode.EXTERNAL_OAUTH)

    with pytest.raises(RuntimeError, match="external_oauth"):
        config.execute_sql("SELECT 1")


def test_execute_sql_with_token_connects_as_the_token_user(monkeypatch: pytest.MonkeyPatch):
    connect = _mock_snowflake_connect(monkeypatch, pd.DataFrame([{"value": 1}]))
    config = _snowflake_config(auth_mode=SnowflakeAuthMode.EXTERNAL_OAUTH, warehouse="COMPUTE_WH")

    result = config.execute_sql_with_token("SELECT 1 AS value", "user-token")

    assert result.to_dict(orient="records") == [{"value": 1}]
    connect.assert_called_once_with(
        account="xy12345.us-east-1",
        database="ANALYTICS",
        warehouse="COMPUTE_WH",
        authenticator="oauth",
        token="user-token",
        create_object_udfs=False,
    )
    connect.return_value.raw_sql.assert_called_once_with("SELECT 1 AS value")
    connect.return_value.disconnect.assert_called_once()


@pytest.mark.parametrize(
    ("session_timeout", "expected_statements"),
    [
        ("0", ["ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 60"]),
        ("172800", ["ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 60"]),
        ("30", []),
    ],
    ids=["no limit", "looser limit", "stricter limit is kept"],
)
def test_limit_query_time_only_tightens_the_session_timeout(session_timeout: str, expected_statements: list[str]):
    conn = MagicMock()
    conn.raw_sql.return_value.fetchone.return_value = ("STATEMENT_TIMEOUT_IN_SECONDS", session_timeout)

    _snowflake_config().limit_query_time(conn, 60.9)

    statements = [call.args[0] for call in conn.raw_sql.call_args_list[1:]]
    assert statements == expected_statements


@pytest.mark.parametrize(
    ("errno", "msg", "expected"),
    [
        (630, "Statement reached its statement or warehouse timeout of 299 second(s) and was canceled.", True),
        (604, "SQL execution canceled", False),
    ],
    ids=["statement timeout", "manual cancellation"],
)
def test_is_query_timeout_recognizes_only_statement_timeouts(errno: int, msg: str, expected: bool):
    from snowflake.connector.errors import ProgrammingError

    error = ProgrammingError(msg=msg, errno=errno, sqlstate="57014")

    assert _snowflake_config().is_query_timeout(error) is expected


def _mock_snowflake_connect(monkeypatch: pytest.MonkeyPatch, result: pd.DataFrame) -> MagicMock:
    import ibis

    monkeypatch.setattr("nao_core.deps.require_database_backend", lambda *args, **kwargs: None)
    connect = MagicMock()
    connect.return_value.raw_sql.return_value.fetchdf.return_value = result
    monkeypatch.setattr(ibis.snowflake, "connect", connect, raising=False)
    return connect


def _snowflake_config(**overrides: Any) -> SnowflakeConfig:
    fields: dict[str, Any] = {
        "name": "sf",
        "username": "NAO_SYNC",
        "account_id": "xy12345.us-east-1",
        "database": "ANALYTICS",
        "private_key": "unused",
        **overrides,
    }
    return SnowflakeConfig(**fields)
