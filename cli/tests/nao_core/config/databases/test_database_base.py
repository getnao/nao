from typing import cast

import pandas as pd
import pytest
from ibis import BaseBackend

from nao_core.config.databases.base import QueryResultTooLargeError
from nao_core.config.databases.duckdb import DuckDBConfig


def test_execute_sql_stops_batched_fetch_when_result_exceeds_limit():
    cursor = FakeCursor([[("x" * 1_000,)], [("unreachable",)]], columns=["payload"])
    connection = cast(BaseBackend, FakeConnection(cursor))

    with pytest.raises(QueryResultTooLargeError):
        DuckDBConfig(name="test", path=":memory:").execute_sql(
            "SELECT payload FROM huge_results",
            conn=connection,
            max_result_size_bytes=1,
        )

    assert cursor.fetchmany_calls == 1
    assert cursor.fetchmany_sizes == [1]
    assert cursor.fetchall_calls == 0
    assert cursor.fetchdf_calls == 0


def test_execute_sql_builds_dataframe_from_batches():
    cursor = FakeCursor(
        [[(1, "one"), (2, "two")], [(3, "three")], []],
        columns=["id", "name"],
    )
    connection = cast(BaseBackend, FakeConnection(cursor))

    result = DuckDBConfig(name="test", path=":memory:").execute_sql(
        "SELECT id, name FROM small_results",
        conn=connection,
        max_result_size_bytes=1024 * 1024,
    )

    pd.testing.assert_frame_equal(
        result,
        pd.DataFrame({"id": [1, 2, 3], "name": ["one", "two", "three"]}),
    )
    assert cursor.fetchmany_calls == 3
    assert cursor.fetchall_calls == 0
    assert cursor.fetchdf_calls == 0


def test_execute_sql_preserves_large_nullable_integers():
    result = DuckDBConfig(name="test", path=":memory:").execute_sql(
        "SELECT value FROM (VALUES (9007199254740993::BIGINT), (NULL::BIGINT)) AS result(value)",
        max_result_size_bytes=1024 * 1024,
    )

    assert result["value"].dtype == pd.Int64Dtype()
    assert result.iloc[0, 0] == 9_007_199_254_740_993
    assert pd.isna(result.iloc[1, 0])


class FakeConnection:
    def __init__(self, cursor):
        self.cursor = cursor

    def raw_sql(self, sql):
        return self.cursor


class FakeCursor:
    def __init__(self, batches, columns):
        self.batches = iter(batches)
        self.description = [(column,) for column in columns]
        self.fetchmany_calls = 0
        self.fetchmany_sizes = []
        self.fetchall_calls = 0
        self.fetchdf_calls = 0

    def fetchmany(self, size):
        self.fetchmany_calls += 1
        self.fetchmany_sizes.append(size)
        return next(self.batches)

    def fetchall(self):
        self.fetchall_calls += 1
        raise AssertionError("fetchall must not materialize a limited result")

    def fetchdf(self):
        self.fetchdf_calls += 1
        raise AssertionError("fetchdf must not materialize a limited result")
