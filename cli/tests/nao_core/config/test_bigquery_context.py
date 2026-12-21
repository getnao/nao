# ABOUTME: Unit tests for BigQueryDatabaseContext partition-aware preview and row_count.
# ABOUTME: Uses mocks to verify reactive partition-filter behaviour without live BigQuery credentials.

from typing import Any
from unittest.mock import MagicMock, patch

import pandas as pd
import pytest
from google.api_core.exceptions import BadRequest, Forbidden, PermissionDenied

from nao_core.config.databases.base import TableQueryAccessProbeError
from nao_core.config.databases.bigquery import (
    BigQueryConfig,
    BigQueryDatabaseContext,
    TablePartitionMetadata,
    _fetch_schema_partition_metadata,
)

PARTITION_ERROR = "Cannot query over table without a filter that can be used for partition elimination"
FETCH_METADATA_PATH = "nao_core.config.databases.bigquery._fetch_schema_partition_metadata"


def _make_context(
    partition_metadata: TablePartitionMetadata | None = None,
    custom_filter: str | None = None,
    schema_items: list[tuple[str, MagicMock]] | None = None,
) -> tuple[BigQueryDatabaseContext, MagicMock]:
    """Return a context with a mock connection and its mock table."""
    mock_conn = MagicMock()
    mock_table = MagicMock()
    mock_schema = MagicMock()
    if schema_items is None:
        schema_items = [
            ("id", _dtype("int64", nullable=False)),
            ("event_date", _dtype("date", nullable=False)),
            ("event_type", _dtype("string")),
        ]
    mock_schema.items.return_value = schema_items
    mock_schema.keys.return_value = [name for name, _ in schema_items]
    mock_table.schema.return_value = mock_schema
    mock_conn.table.return_value = mock_table

    ctx = BigQueryDatabaseContext(
        mock_conn,
        "my_dataset",
        "events",
        project_id="my-project",
        partition_metadata=partition_metadata,
        custom_partition_filter=custom_filter,
    )
    return ctx, mock_conn


def _date_meta(col_type: str = "DATE") -> TablePartitionMetadata:
    return _partition_meta(partition_column_type=col_type, last_partition_id="20260115", total_rows=2)


def _partition_meta(**overrides) -> TablePartitionMetadata:
    fields: dict[str, Any] = {
        "partition_column": "event_date",
        "partition_column_type": "DATE",
        "last_partition_id": "20260310",
        "total_rows": 100,
        **overrides,
    }
    return TablePartitionMetadata(**fields)


def _unpartitioned_meta(**overrides) -> TablePartitionMetadata:
    fields: dict[str, Any] = {
        "partition_column": None,
        "partition_column_type": None,
        "last_partition_id": None,
        "total_rows": None,
        **overrides,
    }
    return TablePartitionMetadata(**fields)


def _dtype(rendered: str, nullable: bool = True) -> MagicMock:
    return MagicMock(__str__=lambda _self, text=rendered: text, nullable=nullable)


def _column_row(
    table: str,
    name: str = "event_date",
    data_type: str = "DATE",
    nullable: str = "YES",
    description: str | None = None,
    partitioning: str = "YES",
    clustering_position: int | None = None,
    hidden: str = "NO",
    table_description: str | None = None,
    require_partition_filter: bool = False,
    nested_fields: list[dict[str, str]] | None = None,
):
    return (
        table,
        name,
        data_type,
        nullable,
        description,
        partitioning,
        clustering_position,
        hidden,
        table_description,
        require_partition_filter,
        nested_fields,
    )


def _metadata_conn(column_rows, partition_rows) -> MagicMock:
    mock_conn = MagicMock()
    mock_conn.raw_sql.side_effect = [column_rows, partition_rows]
    return mock_conn


def _events_metadata_conn(partition_ids=("20260310",), require_partition_filter=False) -> MagicMock:
    return _metadata_conn(
        column_rows=[_column_row("events_v1", require_partition_filter=require_partition_filter)],
        partition_rows=[("events_v1", list(partition_ids), 5000)],
    )


class TestPreviewTriesSuperFirst:
    def test_no_metadata_delegates_to_super(self):
        ctx, _ = _make_context(partition_metadata=None)
        df = pd.DataFrame({"id": [1], "event_date": ["2026-01-15"], "event_type": ["click"]})
        ctx.table.limit.return_value.execute.return_value = df

        rows = ctx.preview(limit=1)

        assert len(rows) == 1
        ctx.table.limit.assert_called_once_with(1)

    def test_partitioned_table_tries_super_first(self):
        ctx, mock_conn = _make_context(partition_metadata=_date_meta())
        df = pd.DataFrame({"id": [1], "event_date": ["2026-01-15"], "event_type": ["click"]})
        ctx.table.limit.return_value.execute.return_value = df

        rows = ctx.preview(limit=1)

        assert len(rows) == 1
        ctx.table.limit.assert_called_once_with(1)
        mock_conn.raw_sql.assert_not_called()


class TestPreviewRetriesOnPartitionError:
    def test_date_partition_retries_with_date_filter(self):
        ctx, mock_conn = _make_context(partition_metadata=_date_meta("DATE"))
        ctx.table.limit.return_value.execute.side_effect = Exception(PARTITION_ERROR)
        mock_conn.raw_sql.return_value = [
            (1, "2026-01-15", "click"),
            (2, "2026-01-15", "view"),
        ]

        rows = ctx.preview(limit=10)

        assert len(rows) == 2
        sql = mock_conn.raw_sql.call_args[0][0]
        assert "my-project.my_dataset.events" in sql
        assert "WHERE `event_date` = DATE('2026-01-15')" in sql
        assert "LIMIT 10" in sql

    @pytest.mark.parametrize("column_type", ["TIMESTAMP", "DATETIME"])
    def test_time_partition_uses_date_function(self, column_type):
        ctx, mock_conn = _make_context(partition_metadata=_date_meta(column_type))
        ctx.table.limit.return_value.execute.side_effect = Exception(PARTITION_ERROR)
        mock_conn.raw_sql.return_value = []

        ctx.preview(limit=5)

        sql = mock_conn.raw_sql.call_args[0][0]
        assert "WHERE DATE(`event_date`) = DATE('2026-01-15')" in sql

    def test_integer_partition_uses_is_not_null(self):
        meta = _partition_meta(partition_column="month_key", partition_column_type="INTEGER", last_partition_id=None)
        ctx, mock_conn = _make_context(partition_metadata=meta)
        ctx.table.limit.return_value.execute.side_effect = Exception(PARTITION_ERROR)
        mock_conn.raw_sql.return_value = []

        ctx.preview()

        sql = mock_conn.raw_sql.call_args[0][0]
        assert "WHERE `month_key` IS NOT NULL" in sql

    def test_non_partition_error_is_reraised(self):
        ctx, _ = _make_context(partition_metadata=_date_meta())
        ctx.table.limit.return_value.execute.side_effect = Exception("Some unrelated database error")

        with pytest.raises(Exception, match="Some unrelated database error"):
            ctx.preview()

    def test_partition_error_with_no_metadata_and_no_columns_returns_empty(self):
        """When metadata is None and on-demand fetch finds no partition column, return []."""
        ctx, mock_conn = _make_context(partition_metadata=None)
        ctx.table.limit.return_value.execute.side_effect = Exception(PARTITION_ERROR)
        # On-demand fetch: PARTITIONS returns empty → filter is None → return []
        mock_conn.raw_sql.return_value = []

        rows = ctx.preview()

        assert rows == []

    def test_partition_error_with_no_metadata_uses_on_demand_filter(self):
        """When metadata is None, on-demand fetch provides the partition filter for preview."""
        ctx, mock_conn = _make_context(partition_metadata=None)
        ctx.table.limit.return_value.execute.side_effect = Exception(PARTITION_ERROR)
        mock_conn.raw_sql.side_effect = [
            # _fetch_safe_partition_filter: PARTITIONS query
            [(["20260312", "20260311"],)],
            # _fetch_safe_partition_filter: COLUMNS query
            [("server_received_at", "TIMESTAMP")],
            # _run_filtered_preview: the actual SELECT * query
            [(1, "2026-01-15", "click")],
        ]

        rows = ctx.preview(limit=10)

        assert len(rows) == 1
        preview_sql = mock_conn.raw_sql.call_args_list[2][0][0]
        assert "DATE(`server_received_at`) = DATE('2026-03-11')" in preview_sql

    def test_returns_rows_with_correct_column_mapping(self):
        ctx, mock_conn = _make_context(partition_metadata=_date_meta())
        ctx.table.limit.return_value.execute.side_effect = Exception(PARTITION_ERROR)
        mock_conn.raw_sql.return_value = [
            (1, "2026-01-15", "click"),
        ]

        rows = ctx.preview()

        assert rows == [{"id": 1, "event_date": "2026-01-15", "event_type": "click"}]


class TestPreviewWithCustomFilter:
    def test_custom_filter_skips_super(self):
        custom = "event_date >= DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY)"
        ctx, mock_conn = _make_context(partition_metadata=_date_meta(), custom_filter=custom)
        mock_conn.raw_sql.return_value = []

        ctx.preview()

        ctx.table.limit.assert_not_called()
        sql = mock_conn.raw_sql.call_args[0][0]
        assert custom in sql

    def test_custom_filter_returns_mapped_rows(self):
        custom = "event_date = CURRENT_DATE()"
        ctx, mock_conn = _make_context(custom_filter=custom)
        mock_conn.raw_sql.return_value = [(1, "2026-01-15", "click")]

        rows = ctx.preview()

        assert rows == [{"id": 1, "event_date": "2026-01-15", "event_type": "click"}]

    def test_custom_filter_query_failure_returns_empty(self):
        ctx, mock_conn = _make_context(custom_filter="event_date = CURRENT_DATE()")
        mock_conn.raw_sql.side_effect = Exception("BigQuery error")

        rows = ctx.preview()

        assert rows == []


class TestPreviewGracefulDegradation:
    def test_retry_failure_returns_empty(self):
        ctx, mock_conn = _make_context(partition_metadata=_date_meta())
        ctx.table.limit.return_value.execute.side_effect = Exception(PARTITION_ERROR)
        mock_conn.raw_sql.side_effect = Exception("BigQuery error")

        rows = ctx.preview()

        assert rows == []

    def test_no_partition_column_returns_empty(self):
        meta = _unpartitioned_meta()
        ctx, mock_conn = _make_context(partition_metadata=meta)
        ctx.table.limit.return_value.execute.side_effect = Exception(PARTITION_ERROR)

        rows = ctx.preview()

        assert rows == []
        mock_conn.raw_sql.assert_not_called()


class TestRowCount:
    def test_prefetched_row_count_avoids_table_query(self):
        meta = TablePartitionMetadata(
            partition_column=None,
            partition_column_type=None,
            last_partition_id=None,
            total_rows=42,
            columns=[],
        )
        ctx, mock_conn = _make_context(partition_metadata=meta)

        assert ctx.row_count() == 42
        ctx.table.count.assert_not_called()
        mock_conn.raw_sql.assert_not_called()

    def test_no_metadata_delegates_to_super(self):
        ctx, _ = _make_context(partition_metadata=None)
        ctx.table.count.return_value.execute.return_value = 42

        assert ctx.row_count() == 42
        ctx.table.count.assert_called_once()

    def test_partitioned_table_with_none_sum_returns_zero(self):
        """When INFORMATION_SCHEMA returns NULL for SUM, row_count() returns 0."""
        meta = _partition_meta(total_rows=None)
        ctx, mock_conn = _make_context(partition_metadata=meta)
        mock_conn.raw_sql.return_value = [(None,)]
        assert ctx.row_count() == 0

    def test_super_failure_non_partition_error_reraises(self):
        ctx, _ = _make_context(partition_metadata=None)
        ctx.table.count.return_value.execute.side_effect = Exception("Some unrelated error")

        with pytest.raises(Exception, match="Some unrelated error"):
            ctx.row_count()

    def test_partitioned_table_sum_query_returns_zero_on_streaming(self):
        """When PARTITIONS shows 0 (streaming), row_count() honestly returns 0."""
        meta = _partition_meta(last_partition_id=None, total_rows=0)
        ctx, mock_conn = _make_context(partition_metadata=meta)
        mock_conn.raw_sql.return_value = [(0,)]

        result = ctx.row_count()

        assert result == 0
        ctx.table.count.assert_not_called()

    def test_partitioned_table_sum_query_failure_returns_zero(self):
        """If the INFORMATION_SCHEMA query fails, row_count() returns 0 gracefully."""
        meta = _partition_meta(total_rows=None)
        ctx, mock_conn = _make_context(partition_metadata=meta)
        mock_conn.raw_sql.side_effect = Exception("permission denied")

        result = ctx.row_count()

        assert result == 0
        ctx.table.count.assert_not_called()

    def test_no_metadata_partition_error_falls_back_to_information_schema(self):
        """When metadata is None and ibis COUNT(*) throws a partition error, fall back to INFORMATION_SCHEMA."""
        ctx, mock_conn = _make_context(partition_metadata=None)
        ctx.table.count.return_value.execute.side_effect = Exception(PARTITION_ERROR)
        mock_conn.raw_sql.return_value = [(123880,)]

        result = ctx.row_count()

        assert result == 123880
        sql = mock_conn.raw_sql.call_args[0][0]
        assert "SUM(total_rows)" in sql
        assert "INFORMATION_SCHEMA.PARTITIONS" in sql

    def test_no_metadata_non_partition_error_reraises(self):
        """When metadata is None and ibis COUNT(*) throws an unrelated error, reraise it."""
        ctx, _ = _make_context(partition_metadata=None)
        ctx.table.count.return_value.execute.side_effect = Exception("network timeout")

        with pytest.raises(Exception, match="network timeout"):
            ctx.row_count()


class TestMetadataBatchCaching:
    def test_prepare_sync_metadata_fetches_selected_tables_once_per_schema(self):
        config = BigQueryConfig(name="test", project_id="my-project")
        mock_conn = MagicMock()
        metadata = {"events": _date_meta()}

        with patch(
            "nao_core.config.databases.bigquery._fetch_schema_partition_metadata",
            return_value=metadata,
        ) as mock_fetch:
            config.prepare_sync_metadata(mock_conn, {"analytics": ["events", "users"]})
            context = config.create_context(mock_conn, "analytics", "events")

        mock_fetch.assert_called_once_with(mock_conn, "my-project", "analytics", ["events", "users"])
        assert context._partition_metadata is metadata["events"]

    def test_custom_partition_filter_passed_to_context(self):
        config = BigQueryConfig(
            name="test",
            project_id="my-project",
            partition_filters={"events": "event_date = CURRENT_DATE()"},
        )
        mock_conn = MagicMock()

        with patch(FETCH_METADATA_PATH, return_value={}):
            ctx = config.create_context(mock_conn, "ds", "events")

        assert ctx._custom_partition_filter == "event_date = CURRENT_DATE()"

    def test_no_custom_filter_when_table_not_in_partition_filters(self):
        config = BigQueryConfig(
            name="test",
            project_id="my-project",
            partition_filters={"other_table": "date = CURRENT_DATE()"},
        )
        mock_conn = MagicMock()

        with patch(FETCH_METADATA_PATH, return_value={}):
            ctx = config.create_context(mock_conn, "ds", "events")

        assert ctx._custom_partition_filter is None


class TestPartitionContextMethods:
    def test_is_partitioned_true_when_metadata_has_column(self):
        meta = _partition_meta()
        ctx, _ = _make_context(partition_metadata=meta)
        assert ctx.is_partitioned() is True

    def test_is_partitioned_false_when_no_metadata(self):
        ctx, _ = _make_context(partition_metadata=None)
        assert ctx.is_partitioned() is False

    def test_is_partitioned_false_when_metadata_has_no_column(self):
        meta = _unpartitioned_meta()
        ctx, _ = _make_context(partition_metadata=meta)
        assert ctx.is_partitioned() is False

    def test_active_partition_filter_returns_custom_when_set(self):
        custom = "event_date >= DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY)"
        ctx, _ = _make_context(partition_metadata=_date_meta(), custom_filter=custom)
        assert ctx.active_partition_filter() == custom

    def test_active_partition_filter_builds_from_metadata(self):
        ctx, _ = _make_context(partition_metadata=_date_meta("DATE"))
        assert ctx.active_partition_filter() == "`event_date` = DATE('2026-01-15')"

    def test_active_partition_filter_none_when_no_metadata_and_no_columns(self):
        ctx, mock_conn = _make_context(partition_metadata=None)
        # On-demand fetch finds no partition info
        mock_conn.raw_sql.return_value = []
        assert ctx.active_partition_filter() is None

    def test_query_access_filter_prefers_metadata_over_custom_filter(self):
        ctx, _ = _make_context(
            partition_metadata=_date_meta(),
            custom_filter="renamed_event_date = CURRENT_DATE()",
        )

        assert ctx.query_access_partition_filter() == ("`event_date` = DATE('2026-01-15')", False)

    def test_query_access_filter_marks_custom_filter_as_fallback_when_metadata_is_unavailable(self):
        custom_filter = "event_date = CURRENT_DATE()"
        ctx, mock_conn = _make_context(partition_metadata=None, custom_filter=custom_filter)
        mock_conn.raw_sql.return_value = []

        assert ctx.query_access_partition_filter() == (custom_filter, True)

    def test_query_access_filter_is_unfiltered_when_metadata_and_custom_filter_are_unavailable(self):
        ctx, mock_conn = _make_context(partition_metadata=None)
        mock_conn.raw_sql.return_value = []

        assert ctx.query_access_partition_filter() == (None, False)

    def test_partition_columns_uses_metadata_without_extra_queries(self):
        """partition_columns() must use metadata when available — no raw_sql calls."""
        meta = _partition_meta()
        ctx, mock_conn = _make_context(partition_metadata=meta)

        cols = ctx.partition_columns()

        assert "event_date" in cols
        mock_conn.raw_sql.assert_not_called()

    def test_requires_partition_filter_true_when_metadata_says_so(self):
        meta = _partition_meta(require_partition_filter=True)
        ctx, _ = _make_context(partition_metadata=meta)
        assert ctx.requires_partition_filter() is True

    def test_requires_partition_filter_false_by_default(self):
        ctx, _ = _make_context(partition_metadata=None)
        assert ctx.requires_partition_filter() is False


class TestProactivePreview:
    def test_require_filter_skips_super_entirely(self):
        """When require_partition_filter=True, must NOT call super().preview() at all."""
        meta = _partition_meta(total_rows=1000, require_partition_filter=True)
        ctx, mock_conn = _make_context(partition_metadata=meta)
        mock_conn.raw_sql.return_value = [(1, "2026-03-10", "click")]

        rows = ctx.preview(limit=5)

        ctx.table.limit.assert_not_called()
        assert len(rows) == 1
        sql = mock_conn.raw_sql.call_args[0][0]
        assert "WHERE `event_date` = DATE('2026-03-10')" in sql
        assert "LIMIT 5" in sql

    def test_require_filter_no_metadata_returns_empty(self):
        """If no metadata and partition error, return empty list gracefully."""
        ctx, mock_conn = _make_context(partition_metadata=None)
        ctx.table.limit.return_value.execute.side_effect = Exception(PARTITION_ERROR)

        rows = ctx.preview()

        assert rows == []


class TestBuildPartitionFilter:
    @pytest.mark.parametrize(
        ("column_type", "last_partition_id", "expected"),
        [
            pytest.param("DATE", "20260310", "`event_date` = DATE('2026-03-10')", id="date_with_last_partition_id"),
            pytest.param(
                "TIMESTAMP",
                "20260310",
                "DATE(`event_date`) = DATE('2026-03-10')",
                id="timestamp_with_last_partition_id",
            ),
            pytest.param("DATE", None, "`event_date` = CURRENT_DATE()", id="date_without_last_partition_id"),
            pytest.param(
                "TIMESTAMP", None, "DATE(`event_date`) = CURRENT_DATE()", id="timestamp_without_last_partition_id"
            ),
            pytest.param(
                "DATETIME", None, "DATE(`event_date`) = CURRENT_DATE()", id="datetime_without_last_partition_id"
            ),
            pytest.param("INTEGER", None, "`event_date` IS NOT NULL", id="integer_without_last_partition_id"),
            pytest.param(
                "DATE",
                "202603",
                "DATE_TRUNC(`event_date`, MONTH) = DATE('2026-03-01')",
                id="date_with_monthly_partition_id",
            ),
            pytest.param("DATE", "2026", "EXTRACT(YEAR FROM `event_date`) = 2026", id="date_with_yearly_partition_id"),
            pytest.param("DATE", "2026031014", "`event_date` = DATE('2026-03-10')", id="date_with_hourly_partition_id"),
            pytest.param(
                "TIMESTAMP",
                "202603",
                "DATE_TRUNC(DATE(`event_date`), MONTH) = DATE('2026-03-01')",
                id="timestamp_with_monthly_partition_id",
            ),
            pytest.param(
                "TIMESTAMP", "2026", "EXTRACT(YEAR FROM `event_date`) = 2026", id="timestamp_with_yearly_partition_id"
            ),
        ],
    )
    def test_builds_filter_for_partition_type(self, column_type, last_partition_id, expected):
        meta = _partition_meta(partition_column_type=column_type, last_partition_id=last_partition_id, total_rows=None)
        ctx, _ = _make_context(partition_metadata=meta)
        assert ctx._build_partition_filter(meta) == expected

    def test_no_partition_column_returns_none(self):
        meta = _unpartitioned_meta()
        ctx, _ = _make_context(partition_metadata=meta)
        assert ctx._build_partition_filter(meta) is None

    def test_integer_with_last_partition_id(self):
        meta = _partition_meta(
            partition_column="month_key", partition_column_type="INTEGER", last_partition_id="2000", total_rows=None
        )
        ctx, _ = _make_context(partition_metadata=meta)
        assert ctx._build_partition_filter(meta) == "`month_key` = 2000"


class TestFetchSchemaPartitionMetadata:
    def test_require_partition_filter_set_true_for_matching_table(self):
        conn = _events_metadata_conn(require_partition_filter=True)

        result = _fetch_schema_partition_metadata(conn, "my-project", "my_schema")

        assert result["events_v1"].require_partition_filter is True

    def test_require_partition_filter_false_when_not_in_results(self):
        conn = _events_metadata_conn()

        result = _fetch_schema_partition_metadata(conn, "my-project", "my_schema")

        assert result["events_v1"].require_partition_filter is False

    def test_require_partition_filter_uses_table_options_query(self):
        """The query for require_partition_filter must target TABLE_OPTIONS."""
        conn = _events_metadata_conn(require_partition_filter=True)

        _fetch_schema_partition_metadata(conn, "my-project", "my_schema")

        column_query = conn.raw_sql.call_args_list[0][0][0]
        assert "INFORMATION_SCHEMA.TABLE_OPTIONS" in column_query
        assert "option_name" in column_query
        assert "require_partition_filter" in column_query
        assert "INFORMATION_SCHEMA.TABLES" not in column_query

    def test_column_query_failure_does_not_crash(self):
        mock_conn = MagicMock()
        mock_conn.raw_sql.side_effect = [
            Exception("permission denied"),
            [],
        ]

        result = _fetch_schema_partition_metadata(mock_conn, "my-project", "my_schema")

        assert result == {}

    def test_uses_second_newest_partition_when_available(self):
        """last_partition_id should be the 2nd newest (closed), not the newest (may still be open)."""
        conn = _events_metadata_conn(partition_ids=["20260312", "20260311"])

        result = _fetch_schema_partition_metadata(conn, "my-project", "my_schema")

        assert result["events_v1"].last_partition_id == "20260311"

    def test_uses_only_partition_when_just_one_exists(self):
        """When only one partition exists (newest = only), use it."""
        conn = _events_metadata_conn()

        result = _fetch_schema_partition_metadata(conn, "my-project", "my_schema")

        assert result["events_v1"].last_partition_id == "20260310"

    def test_bulk_metadata_includes_columns_description_and_row_count(self):
        conn = _metadata_conn(
            column_rows=[
                _column_row(
                    "events_v1",
                    name="id",
                    data_type="INT64",
                    nullable="NO",
                    description="Primary key",
                    partitioning="NO",
                    table_description='"Event rows"',
                )
            ],
            partition_rows=[("events_v1", [], 123)],
        )

        result = _fetch_schema_partition_metadata(conn, "my-project", "my_schema", ["events_v1"])
        metadata = result["events_v1"]

        assert metadata.columns == [
            {"name": "id", "type": "INT64 NOT NULL", "nullable": False, "description": "Primary key"}
        ]
        assert metadata.description == "Event rows"
        assert metadata.total_rows == 123

    def test_bulk_metadata_matches_ibis_array_nullability(self):
        conn = _metadata_conn(
            column_rows=[
                _column_row(
                    "events_v1",
                    name="tags",
                    data_type="ARRAY<STRING>",
                    nullable="NO",
                    partitioning="NO",
                )
            ],
            partition_rows=[("events_v1", [], 123)],
        )

        result = _fetch_schema_partition_metadata(conn, "my-project", "my_schema", ["events_v1"])

        assert result["events_v1"].columns == [
            {"name": "tags", "type": "ARRAY<STRING>", "nullable": True, "description": None}
        ]

    def test_bulk_metadata_lists_documented_nested_fields(self):
        conn = _metadata_conn(
            column_rows=[
                _column_row(
                    "orders",
                    name="items",
                    data_type="ARRAY<STRUCT<amount NUMERIC, converted_amount FLOAT64>>",
                    description="Order lines",
                    partitioning="NO",
                    nested_fields=[
                        {"field_path": "items.amount", "data_type": "NUMERIC", "description": "Original currency"},
                        {
                            "field_path": "items.converted_amount",
                            "data_type": "FLOAT64",
                            "description": "Converted to EUR",
                        },
                    ],
                )
            ],
            partition_rows=[],
        )

        result = _fetch_schema_partition_metadata(conn, "my-project", "my_schema", ["orders"])

        assert (result["orders"].columns or [])[0]["fields"] == [
            {"path": "items.amount", "type": "NUMERIC", "description": "Original currency"},
            {"path": "items.converted_amount", "type": "FLOAT64", "description": "Converted to EUR"},
        ]
        column_query = conn.raw_sql.call_args_list[0][0][0]
        assert "field_path != column_name" in column_query

    def test_selected_unpartitioned_table_is_known_without_fallback_queries(self):
        conn = _metadata_conn(
            column_rows=[_column_row("plain_table", name="id", data_type="INT64", partitioning="NO")],
            partition_rows=[],
        )

        result = _fetch_schema_partition_metadata(conn, "my-project", "my_schema", ["plain_table"])
        ctx, context_conn = _make_context(partition_metadata=result["plain_table"])

        assert ctx.active_partition_filter() is None
        context_conn.raw_sql.assert_not_called()

    def test_failed_bulk_column_query_preserves_partition_fallback(self):
        conn = MagicMock()
        conn.raw_sql.side_effect = Exception("permission denied")

        result = _fetch_schema_partition_metadata(conn, "my-project", "my_schema", ["events"])
        ctx, context_conn = _make_context(partition_metadata=result.get("events"))
        context_conn.raw_sql.side_effect = [
            [(["20260312", "20260311"],)],
            [("server_received_at", "TIMESTAMP")],
        ]

        assert ctx.active_partition_filter() == "DATE(`server_received_at`) = DATE('2026-03-11')"

    def test_selected_tables_limit_all_bulk_queries(self):
        conn = _metadata_conn(column_rows=[], partition_rows=[])

        _fetch_schema_partition_metadata(conn, "my-project", "my_schema", ["events", "users"])

        for call in conn.raw_sql.call_args_list:
            sql = call.args[0]
            assert "'events'" in sql
            assert "'users'" in sql

    def test_partition_query_splits_more_than_one_thousand_selected_tables(self):
        conn = MagicMock()
        conn.raw_sql.side_effect = [[], [], []]
        tables = [f"table_{index:04d}" for index in range(1001)]

        _fetch_schema_partition_metadata(conn, "my-project", "my_schema", tables)

        first_partition_sql = conn.raw_sql.call_args_list[1].args[0]
        second_partition_sql = conn.raw_sql.call_args_list[2].args[0]
        assert "INFORMATION_SCHEMA.PARTITIONS" in first_partition_sql
        assert "INFORMATION_SCHEMA.PARTITIONS" in second_partition_sql
        assert "'table_0000'" in first_partition_sql
        assert "'table_1000'" not in first_partition_sql
        assert "'table_0000'" not in second_partition_sql
        assert "'table_1000'" in second_partition_sql

    def test_hidden_ingestion_partition_is_not_a_displayed_column(self):
        conn = _metadata_conn(
            column_rows=[
                _column_row("events", name="id", data_type="INT64", partitioning="NO"),
                _column_row(
                    "events",
                    name="_PARTITIONTIME",
                    data_type="TIMESTAMP",
                    hidden="YES",
                    require_partition_filter=True,
                ),
            ],
            partition_rows=[("events", ["20260310"], 10)],
        )

        metadata = _fetch_schema_partition_metadata(conn, "my-project", "my_schema")["events"]
        ctx, _ = _make_context(partition_metadata=metadata)

        assert [column["name"] for column in metadata.columns or []] == ["id"]
        assert metadata.partition_column == "_PARTITIONTIME"
        assert ctx.active_partition_filter() == "DATE(`_PARTITIONTIME`) = DATE('2026-03-10')"

    def test_partial_column_result_is_discarded(self):
        def partial_rows():
            yield _column_row("events", name="id", data_type="INT64")
            raise RuntimeError("page failed")

        conn = _metadata_conn(column_rows=partial_rows(), partition_rows=[])

        result = _fetch_schema_partition_metadata(
            conn,
            "my-project",
            "my_schema",
            ["events"],
        )

        assert result == {}


class TestActivePartitionFilter:
    def test_no_metadata_on_demand_fetch_returns_filter(self):
        """When metadata is None, on-demand fetch builds a filter from INFORMATION_SCHEMA."""
        ctx, mock_conn = _make_context(partition_metadata=None)
        mock_conn.raw_sql.side_effect = [
            [(["20260312", "20260311"],)],
            [("server_received_at", "TIMESTAMP")],
        ]

        result = ctx.active_partition_filter()

        assert result == "DATE(`server_received_at`) = DATE('2026-03-11')"


class TestPartitionFilter:
    """_partition_filter() must generate type-appropriate SQL for DATE, TIMESTAMP, and DATETIME."""

    @pytest.mark.parametrize(
        ("column", "column_type", "expected"),
        [
            pytest.param("event_date", "DATE", "`event_date` >= DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY)", id="date"),
            pytest.param(
                "event_time",
                "TIMESTAMP",
                "`event_time` >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY)",
                id="timestamp",
            ),
            pytest.param(
                "created_at",
                "DATETIME",
                "`created_at` >= DATETIME_SUB(CURRENT_DATETIME(), INTERVAL 30 DAY)",
                id="datetime",
            ),
        ],
    )
    def test_partition_type_uses_matching_sub_function(self, column, column_type, expected):
        ctx, _ = _make_context(
            partition_metadata=_partition_meta(partition_column=column, partition_column_type=column_type)
        )
        assert ctx._partition_filter() == expected

    def test_no_partition_returns_empty_string(self):
        meta = _unpartitioned_meta()
        ctx, _ = _make_context(partition_metadata=meta)
        assert ctx._partition_filter() == ""

    def test_unknown_type_defaults_to_date(self):
        meta = _partition_meta(partition_column_type=None, last_partition_id=None, total_rows=None)
        ctx, mock_conn = _make_context(partition_metadata=meta)
        mock_conn.raw_sql.return_value = []
        assert "DATE_SUB(CURRENT_DATE()" in ctx._partition_filter()

    def test_fallback_queries_information_schema_for_type(self):
        meta = _partition_meta(
            partition_column="event_time", partition_column_type=None, last_partition_id=None, total_rows=None
        )
        ctx, mock_conn = _make_context(partition_metadata=meta)
        mock_conn.raw_sql.side_effect = [[("TIMESTAMP",)]]
        assert "TIMESTAMP_SUB(CURRENT_TIMESTAMP()" in ctx._partition_filter()


class TestClusteringColumns:
    def test_clustering_columns_fetched_in_batch(self):
        mock_conn = _metadata_conn(
            column_rows=[
                _column_row("events_v1"),
                _column_row(
                    "events_v1", name="event_type", data_type="STRING", partitioning="NO", clustering_position=2
                ),
                _column_row("events_v1", name="user_id", data_type="STRING", partitioning="NO", clustering_position=1),
            ],
            partition_rows=[("events_v1", ["20260310"], 5000)],
        )

        result = _fetch_schema_partition_metadata(mock_conn, "my-project", "my_schema")

        assert result["events_v1"].clustering_columns == ["user_id", "event_type"]

    def test_clustering_columns_empty_when_none_exist(self):
        mock_conn = _events_metadata_conn()

        result = _fetch_schema_partition_metadata(mock_conn, "my-project", "my_schema")

        assert result["events_v1"].clustering_columns == []

    def test_column_query_failure_does_not_crash(self):
        mock_conn = MagicMock()
        mock_conn.raw_sql.side_effect = Exception("permission denied")

        result = _fetch_schema_partition_metadata(mock_conn, "my-project", "my_schema")

        assert result == {}

    def test_table_with_only_clustering_no_partition(self):
        mock_conn = _metadata_conn(
            column_rows=[
                _column_row("logs", name="timestamp", data_type="TIMESTAMP", partitioning="NO", clustering_position=2),
                _column_row("logs", name="user_id", data_type="STRING", partitioning="NO", clustering_position=1),
            ],
            partition_rows=[],
        )

        result = _fetch_schema_partition_metadata(mock_conn, "my-project", "my_schema")

        assert "logs" in result
        assert result["logs"].partition_column is None
        assert result["logs"].clustering_columns == ["user_id", "timestamp"]

    def test_context_clustering_columns_from_metadata(self):
        meta = _partition_meta(clustering_columns=["user_id", "event_type"])
        ctx, _ = _make_context(partition_metadata=meta)

        assert ctx.clustering_columns() == ["user_id", "event_type"]

    def test_context_clustering_columns_empty_when_no_metadata(self):
        ctx, mock_conn = _make_context(partition_metadata=None)
        mock_conn.raw_sql.return_value = []

        assert ctx.clustering_columns() == []


class TestColumnsNativeTypes:
    """columns() must overlay native BigQuery types from INFORMATION_SCHEMA over ibis types."""

    def test_native_types_replace_ibis_normalized_types(self):
        """BQ DATETIME and TIMESTAMP are both rendered as timestamp variants by ibis."""
        ctx, mock_conn = _make_context(
            schema_items=[
                ("created_at", _dtype("timestamp")),
                ("server_received_at", _dtype("timestamp('UTC')")),
            ]
        )
        mock_conn.raw_sql.return_value = [
            ("created_at", "created_at", "DATETIME", None),
            ("server_received_at", "server_received_at", "TIMESTAMP", None),
        ]

        cols = {col["name"]: col for col in ctx.columns()}

        assert cols["created_at"]["type"] == "DATETIME"
        assert cols["server_received_at"]["type"] == "TIMESTAMP"

    def test_prefetched_columns_avoid_ibis_and_information_schema(self):
        metadata = TablePartitionMetadata(
            partition_column=None,
            partition_column_type=None,
            last_partition_id=None,
            total_rows=10,
            columns=[
                {
                    "name": "created_at",
                    "type": "DATETIME NOT NULL",
                    "nullable": False,
                    "description": "Creation time",
                }
            ],
        )
        ctx, mock_conn = _make_context(partition_metadata=metadata)

        assert ctx.columns() == metadata.columns
        mock_conn.table.assert_not_called()
        mock_conn.raw_sql.assert_not_called()

    def test_prefetched_empty_description_avoids_table_options_query(self):
        metadata = TablePartitionMetadata(
            partition_column=None,
            partition_column_type=None,
            last_partition_id=None,
            total_rows=10,
            description=None,
            columns=[],
        )
        ctx, mock_conn = _make_context(partition_metadata=metadata)

        assert ctx.description() is None
        mock_conn.raw_sql.assert_not_called()

    def test_not_null_suffix_is_preserved(self):
        ctx, mock_conn = _make_context(schema_items=[("id", _dtype("!int64", nullable=False))])
        mock_conn.raw_sql.return_value = [("id", "id", "INT64", None)]

        cols = ctx.columns()

        assert cols[0]["type"] == "INT64 NOT NULL"

    def test_descriptions_applied_with_a_single_query(self):
        ctx, mock_conn = _make_context(schema_items=[("created_at", _dtype("timestamp"))])
        mock_conn.raw_sql.return_value = [("created_at", "created_at", "DATETIME", "Creation time")]

        cols = ctx.columns()

        assert cols[0]["type"] == "DATETIME"
        assert cols[0]["description"] == "Creation time"
        mock_conn.raw_sql.assert_called_once()

    def test_information_schema_failure_keeps_ibis_types(self):
        ctx, mock_conn = _make_context(
            schema_items=[
                ("id", _dtype("!int64", nullable=False)),
                ("server_received_at", _dtype("timestamp('UTC')")),
            ]
        )
        mock_conn.raw_sql.side_effect = Exception("permission denied")

        cols = {col["name"]: col for col in ctx.columns()}

        assert cols["id"]["type"] == "int64 NOT NULL"
        assert cols["server_received_at"]["type"] == "timestamp('UTC')"

    def test_excluded_columns_are_still_filtered(self):
        ctx, mock_conn = _make_context(
            schema_items=[
                ("id", _dtype("!int64", nullable=False)),
                ("secret_token", _dtype("string")),
            ]
        )
        mock_conn.raw_sql.return_value = [
            ("id", "id", "INT64", None),
            ("secret_token", "secret_token", "STRING", None),
        ]
        ctx.set_exclude_columns(["my_dataset.events.secret_*"])

        names = [col["name"] for col in ctx.columns()]

        assert names == ["id"]

    def test_nested_field_descriptions_are_listed_under_their_column(self):
        ctx, mock_conn = _make_context(schema_items=[("payload", _dtype("struct<name: string>"))])
        mock_conn.raw_sql.return_value = [
            ("payload", "payload", "STRUCT<name STRING>", None),
            ("payload", "payload.name", "STRING", "Nested name"),
        ]

        cols = ctx.columns()

        assert cols[0]["type"] == "STRUCT<name STRING>"
        assert cols[0]["description"] is None
        assert cols[0]["fields"] == [{"path": "payload.name", "type": "STRING", "description": "Nested name"}]

    def test_struct_column_keeps_its_own_description(self):
        ctx, mock_conn = _make_context(schema_items=[("payload", _dtype("struct<name: string>"))])
        mock_conn.raw_sql.return_value = [
            ("payload", "payload", "STRUCT<name STRING>", "Event payload"),
            ("payload", "payload.name", "STRING", "Nested name"),
        ]

        cols = ctx.columns()

        assert cols[0]["description"] == "Event payload"


class TestClusteredOnlyTable:
    """Regression tests for tables that are clustered but not partitioned."""

    def test_partition_columns_empty_for_clustered_only_table(self):
        meta = _unpartitioned_meta(clustering_columns=["user_id", "event_type"])
        ctx, mock_conn = _make_context(partition_metadata=meta)
        mock_conn.raw_sql.return_value = []

        cols = ctx.partition_columns()

        assert cols == []
        sql = mock_conn.raw_sql.call_args[0][0]
        assert "is_partitioning_column" in sql
        assert "clustering_ordinal_position" not in sql

    def test_partition_columns_fallback_recovers_partition_on_partial_metadata(self):
        meta = _unpartitioned_meta(clustering_columns=["user_id"])
        ctx, mock_conn = _make_context(partition_metadata=meta)
        mock_conn.raw_sql.return_value = [("event_date",)]

        cols = ctx.partition_columns()

        assert cols == ["event_date"]
        sql = mock_conn.raw_sql.call_args[0][0]
        assert "is_partitioning_column" in sql

    def test_partition_filter_empty_for_clustered_only_table(self):
        meta = _unpartitioned_meta(clustering_columns=["user_id"])
        ctx, mock_conn = _make_context(partition_metadata=meta)
        mock_conn.raw_sql.return_value = []

        assert ctx._partition_filter() == ""

    def test_clustering_columns_from_metadata_on_clustered_only_table(self):
        meta = _unpartitioned_meta(clustering_columns=["user_id", "event_type"])
        ctx, mock_conn = _make_context(partition_metadata=meta)

        cols = ctx.clustering_columns()

        assert cols == ["user_id", "event_type"]
        mock_conn.raw_sql.assert_not_called()

    def test_clustering_columns_fallback_query_when_no_metadata(self):
        ctx, mock_conn = _make_context(partition_metadata=None)
        mock_conn.raw_sql.return_value = [("user_id",), ("created_at",)]

        cols = ctx.clustering_columns()

        assert cols == ["user_id", "created_at"]
        sql = mock_conn.raw_sql.call_args[0][0]
        assert "clustering_ordinal_position" in sql
        assert "IS NOT NULL" in sql


class TestLocation:
    def test_connect_forwards_location_to_ibis(self):
        config = BigQueryConfig(name="test", project_id="my-project", location="us-central1")

        with patch("ibis.bigquery.connect") as mock_connect:
            config.connect()

        assert mock_connect.call_args.kwargs["location"] == "us-central1"

    def test_connect_omits_location_when_unset(self):
        config = BigQueryConfig(name="test", project_id="my-project")

        with patch("ibis.bigquery.connect") as mock_connect:
            config.connect()

        assert "location" not in mock_connect.call_args.kwargs

    def test_dry_run_uses_configured_location(self):
        config = BigQueryConfig(name="test", project_id="my-project", location="us-central1")
        mock_conn = MagicMock()
        mock_conn.client.query.return_value.total_bytes_processed = 42

        assert config._dry_run_bytes("SELECT 1", mock_conn) == 42
        assert mock_conn.client.query.call_args.kwargs["location"] == "us-central1"


class TestQueryAccess:
    def test_project_dry_run_denial_marks_every_table_inaccessible(self):
        config = BigQueryConfig(name="test", project_id="my-project")
        conn = MagicMock()

        error = Forbidden("missing jobs.create", errors=[{"reason": "accessDenied"}])
        with patch.object(config, "_dry_run_bytes", side_effect=error) as dry_run:
            errors = config.get_table_query_access_errors(
                conn,
                {"analytics": ["events", "users"]},
            )

        assert set(errors) == {("analytics", "events"), ("analytics", "users")}
        assert set(errors.values()) == {"Access denied; check bigquery.jobs.create on the query project"}
        dry_run.assert_called_once_with("SELECT 1", conn)

    def test_table_dry_runs_ignore_custom_filters_and_report_only_denied_tables(self):
        config = BigQueryConfig(
            name="test",
            project_id="my-project",
            partition_filters={"events": "renamed_event_date = CURRENT_DATE()"},
        )
        config._schema_metadata = {
            "analytics": {
                "events": _date_meta(),
                "users": _unpartitioned_meta(),
            }
        }
        conn = MagicMock()
        queries: list[str] = []

        def dry_run(sql: str, _conn: MagicMock) -> int:
            queries.append(sql)
            if ".users`" in sql:
                raise Forbidden("missing tables.getData", errors=[{"reason": "accessDenied"}])
            return 0

        with patch.object(config, "_dry_run_bytes", side_effect=dry_run):
            errors = config.get_table_query_access_errors(
                conn,
                {"analytics": ["events", "users"]},
            )

        assert set(errors) == {("analytics", "users")}
        assert errors[("analytics", "users")] == "Access denied; check bigquery.tables.getData for this table"
        assert queries == [
            "SELECT 1",
            "SELECT 1 FROM `my-project.analytics.events` WHERE `event_date` = DATE('2026-01-15') LIMIT 1",
            "SELECT 1 FROM `my-project.analytics.users` LIMIT 1",
        ]

    def test_non_permission_query_errors_are_not_classified_as_denied_access(self):
        config = BigQueryConfig(name="test", project_id="my-project")
        conn = MagicMock()

        with (
            patch.object(config, "_dry_run_bytes", side_effect=RuntimeError("network timeout")),
            pytest.raises(RuntimeError, match="network timeout"),
        ):
            config.get_table_query_access_errors(conn, {"analytics": ["events"]})

    def test_invalid_custom_filter_does_not_stop_access_checks(self):
        config = BigQueryConfig(
            name="test",
            project_id="my-project",
            partition_filters={"events": "renamed_event_date = CURRENT_DATE()"},
        )
        config._schema_metadata = {"analytics": {}}
        conn = MagicMock()
        queries: list[str] = []

        def dry_run(sql: str, _conn: MagicMock) -> int:
            queries.append(sql)
            if "renamed_event_date" in sql:
                raise BadRequest("Unrecognized name: renamed_event_date")
            return 0

        with patch.object(config, "_dry_run_bytes", side_effect=dry_run):
            errors = config.get_table_query_access_errors(conn, {"analytics": ["events"]})

        assert errors == {}
        assert queries == [
            "SELECT 1",
            "SELECT 1 FROM `my-project.analytics.events` WHERE renamed_event_date = CURRENT_DATE() LIMIT 1",
            "SELECT 1 FROM `my-project.analytics.events` LIMIT 1",
        ]

    def test_valid_custom_filter_is_used_when_metadata_is_unavailable(self):
        config = BigQueryConfig(
            name="test",
            project_id="my-project",
            partition_filters={"events": "event_date = CURRENT_DATE()"},
        )
        config._schema_metadata = {"analytics": {}}
        conn = MagicMock()

        with patch.object(config, "_dry_run_bytes", return_value=0) as dry_run:
            errors = config.get_table_query_access_errors(conn, {"analytics": ["events"]})

        assert errors == {}
        assert dry_run.call_args_list[-1].args[0] == (
            "SELECT 1 FROM `my-project.analytics.events` WHERE event_date = CURRENT_DATE() LIMIT 1"
        )

    @pytest.mark.parametrize(
        "partition_filters",
        [
            {},
            {"events": "renamed_event_date = CURRENT_DATE()"},
        ],
        ids=["no-custom-filter", "stale-custom-filter"],
    )
    def test_partition_filter_requirement_does_not_stop_sync(
        self,
        partition_filters: dict[str, str],
    ):
        config = BigQueryConfig(
            name="test",
            project_id="my-project",
            partition_filters=partition_filters,
        )
        config._schema_metadata = {"analytics": {}}
        conn = MagicMock()

        def dry_run(sql: str, _conn: MagicMock) -> int:
            if "renamed_event_date" in sql:
                raise BadRequest("Unrecognized name: renamed_event_date")
            if sql != "SELECT 1":
                raise BadRequest("Partition filter required")
            return 0

        with patch.object(config, "_dry_run_bytes", side_effect=dry_run):
            errors = config.get_table_query_access_errors(conn, {"analytics": ["events"]})

        assert errors == {}

    def test_unfiltered_retry_can_report_denied_access(self):
        config = BigQueryConfig(
            name="test",
            project_id="my-project",
            partition_filters={"events": "renamed_event_date = CURRENT_DATE()"},
        )
        config._schema_metadata = {"analytics": {}}
        conn = MagicMock()

        def dry_run(sql: str, _conn: MagicMock) -> int:
            if "renamed_event_date" in sql:
                raise BadRequest("Unrecognized name: renamed_event_date")
            if sql != "SELECT 1":
                raise Forbidden("missing tables.getData", errors=[{"reason": "accessDenied"}])
            return 0

        with patch.object(config, "_dry_run_bytes", side_effect=dry_run):
            errors = config.get_table_query_access_errors(conn, {"analytics": ["events"]})

        assert errors == {("analytics", "events"): "Access denied; check bigquery.tables.getData for this table"}

    def test_unrelated_error_from_unfiltered_retry_is_raised(self):
        config = BigQueryConfig(
            name="test",
            project_id="my-project",
            partition_filters={"events": "renamed_event_date = CURRENT_DATE()"},
        )
        config._schema_metadata = {"analytics": {}}
        conn = MagicMock()
        table_probes = 0

        def dry_run(sql: str, _conn: MagicMock) -> int:
            nonlocal table_probes
            if sql == "SELECT 1":
                return 0
            table_probes += 1
            raise BadRequest("Unrecognized name")

        with (
            patch.object(config, "_dry_run_bytes", side_effect=dry_run),
            pytest.raises(TableQueryAccessProbeError) as raised,
        ):
            config.get_table_query_access_errors(conn, {"analytics": ["events"]})

        assert table_probes == 2
        assert isinstance(raised.value.cause, BadRequest)
        assert "Unrecognized name" in str(raised.value.cause)

    def test_non_access_denied_forbidden_errors_are_not_classified_as_denied_access(self):
        config = BigQueryConfig(name="test", project_id="my-project")
        conn = MagicMock()
        error = Forbidden("quota exceeded", errors=[{"reason": "quotaExceeded"}])

        with (
            patch.object(config, "_dry_run_bytes", side_effect=error),
            pytest.raises(Forbidden, match="quota exceeded"),
        ):
            config.get_table_query_access_errors(conn, {"analytics": ["events"]})

    def test_pooled_access_checks_drain_every_future_before_raising(self):
        config = BigQueryConfig(name="test", project_id="my-project")
        conn = MagicMock()
        pool = MagicMock()
        denied = MagicMock()
        failed = MagicMock()
        remaining = MagicMock()
        denied.result.return_value = "403 Access Denied"
        failed.result.side_effect = RuntimeError("network timeout")
        remaining.result.return_value = None
        pool.submit.side_effect = [denied, failed, remaining]

        with (
            patch.object(config, "_dry_run_access_error", return_value=None),
            pytest.raises(TableQueryAccessProbeError) as raised,
        ):
            config.get_table_query_access_errors(
                conn,
                {"analytics": ["events", "orders", "users"]},
                pool,
            )

        assert raised.value.access_errors == {("analytics", "events"): "403 Access Denied"}
        assert str(raised.value.cause) == "network timeout"
        remaining.result.assert_called_once_with()


class TestExecuteSql:
    @pytest.mark.parametrize(
        ("dataset_id", "expected_default_dataset"),
        [("my_dataset", "my-project.my_dataset"), (None, None)],
        ids=["with dataset_id", "without dataset_id"],
    )
    def test_applies_dataset_id_as_default_dataset(self, dataset_id, expected_default_dataset):
        config = BigQueryConfig(name="test", project_id="my-project", dataset_id=dataset_id)
        mock_conn = MagicMock()

        config.execute_sql("SELECT * FROM dim_accounts", conn=mock_conn)

        job_config = mock_conn.raw_sql.call_args.kwargs["query_job_config"]
        default_dataset = str(job_config.default_dataset) if job_config else None
        assert default_dataset == expected_default_dataset

    def test_storage_read_refusal_rereads_the_job_results_without_rerunning_the_query(self, caplog):
        config = BigQueryConfig(name="test", project_id="my-project")
        started_rows = MagicMock(job_id="job-1", project="my-project", location="EU")
        started_rows.to_dataframe.side_effect = [
            PermissionDenied("BigQuery Storage API has not been used in project my-project or it is disabled"),
            ValueError("Iterator has already started"),
        ]
        fresh_rows = MagicMock()
        expected = pd.DataFrame({"id": [1]})
        fresh_rows.to_dataframe.return_value = expected
        mock_conn = MagicMock()
        mock_conn.raw_sql.return_value = started_rows
        mock_conn.client.get_job.return_value.result.return_value = fresh_rows

        with patch("nao_core.config.databases.bigquery._HAS_BQSTORAGE", True), caplog.at_level("WARNING"):
            result = config.execute_sql("INSERT INTO t VALUES (1); SELECT * FROM t", conn=mock_conn)

        assert result is expected
        mock_conn.raw_sql.assert_called_once()
        mock_conn.client.get_job.assert_called_once_with("job-1", project="my-project", location="EU")
        fresh_rows.to_dataframe.assert_called_once_with(create_bqstorage_client=False)
        assert "BigQuery Storage API has not been used" in caplog.text

    def test_non_storage_error_is_raised_without_reading_the_results_again(self):
        config = BigQueryConfig(name="test", project_id="my-project")
        mock_conn = MagicMock()
        mock_conn.raw_sql.return_value.to_dataframe.side_effect = ValueError("cannot convert column")

        with (
            patch("nao_core.config.databases.bigquery._HAS_BQSTORAGE", True),
            pytest.raises(ValueError, match="cannot convert column"),
        ):
            config.execute_sql("SELECT 1", conn=mock_conn)

        mock_conn.raw_sql.assert_called_once()
        mock_conn.client.get_job.assert_not_called()
