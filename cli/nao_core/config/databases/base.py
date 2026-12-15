from __future__ import annotations

import fnmatch
import re
import sys
import warnings
from abc import ABC, abstractmethod
from enum import Enum
from itertools import islice
from numbers import Integral
from typing import TYPE_CHECKING, Any, cast

import questionary
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from nao_core.config.databases.context import DEFAULT_PREVIEW_MAX_VALUE_LENGTH, MIN_PREVIEW_MAX_VALUE_LENGTH

if TYPE_CHECKING:
    from concurrent.futures import Executor

    import pandas as pd
    from ibis import BaseBackend


class DatabaseType(str, Enum):
    """Supported database types."""

    ATHENA = "athena"
    BIGQUERY = "bigquery"
    CLICKHOUSE = "clickhouse"
    DUCKDB = "duckdb"
    DUCKLAKE = "ducklake"
    MOTHERDUCK = "motherduck"
    DATABRICKS = "databricks"
    FABRIC = "fabric"
    SNOWFLAKE = "snowflake"
    MSSQL = "mssql"
    MYSQL = "mysql"
    ORACLE = "oracle"
    POSTGRES = "postgres"
    REDSHIFT = "redshift"
    STARBURST = "starburst"
    STARROCKS = "starrocks"
    TRINO = "trino"

    @classmethod
    def _label(cls, db_type: "DatabaseType") -> str:
        """Human-readable label for interactive prompts."""
        labels = {
            cls.BIGQUERY: "BigQuery",
            cls.DUCKDB: "DuckDB",
            cls.DUCKLAKE: "DuckLake",
            cls.MOTHERDUCK: "MotherDuck",
            cls.MSSQL: "MSSQL",
            cls.STARROCKS: "StarRocks",
        }
        return labels.get(db_type, db_type.value.capitalize())

    @classmethod
    def choices(cls) -> list[questionary.Choice]:
        """Get questionary choices for all database types."""
        return [questionary.Choice(cls._label(db), value=db.value) for db in cls]


class DatabaseTemplate(str, Enum):
    """Available default templates for database sync."""

    COLUMNS = "columns"
    PREVIEW = "preview"
    PROFILING = "profiling"
    AI_SUMMARY = "ai_summary"
    QUERY_HISTORY = "query_history"


DEFAULT_DATABASE_TEMPLATES = [
    DatabaseTemplate.COLUMNS,
    DatabaseTemplate.PREVIEW,
]


# Backward-compatible alias
DatabaseAccessor = DatabaseTemplate


class ProfilingRefreshPolicy(str, Enum):
    ALWAYS = "always"
    INTERVAL = "interval"
    ONCE = "once"


class RefreshConfig(BaseModel):
    """Configuration for template refresh policy."""

    refresh_policy: ProfilingRefreshPolicy = Field(
        default=ProfilingRefreshPolicy.ALWAYS,
        description="When to refresh the template: always, interval, or once",
    )
    interval_days: int = Field(
        default=7,
        ge=1,
        description="Number of days between refreshes (only used when refresh_policy=interval)",
    )


class ProfilingConfig(RefreshConfig):
    """Configuration for profiling refresh policy."""


SQL_RESULT_FETCH_BATCH_ROWS = 1_000


class QueryResultTooLargeError(ValueError):
    def __init__(self, max_result_size_bytes: int):
        self.max_result_size_bytes = max_result_size_bytes
        super().__init__(f"Query result exceeded its {max_result_size_bytes}-byte limit")


class DatabaseConfig(BaseModel, ABC):
    """Base configuration for all database backends."""

    model_config = ConfigDict(populate_by_name=True)

    type: str  # Narrowed to Literal in each subclass for discriminated union
    name: str = Field(description="A friendly name for this connection")

    include: list[str] = Field(
        default_factory=list,
        description="Glob patterns for schemas/tables to include (e.g., 'prod_*.*', 'analytics.dim_*'). Empty means include all.",
    )
    exclude: list[str] = Field(
        default_factory=list,
        description="Glob patterns for schemas/tables to exclude (e.g., 'temp_*.*', '*.backup_*')",
    )
    allow_listed_only: bool = Field(
        default=False,
        description="When enabled, SQL may only query tables present in synced context for this database.",
    )
    exclude_columns: list[str] = Field(
        default_factory=list,
        description=(
            "Glob patterns for columns to exclude. Patterns are matched against the "
            "fully-qualified 'schema.table.column' name (e.g., '*.version', '*._peerdb_*', "
            "'analytics.events.*_id'). Empty means no columns are excluded."
        ),
    )
    preview_max_value_length: int = Field(
        default=DEFAULT_PREVIEW_MAX_VALUE_LENGTH,
        ge=0,
        description=(
            "Maximum length of a single value in preview rows. Longer values are truncated "
            "in the middle so one large column (e.g. a GeoJSON polygon) cannot bloat the "
            "generated docs or the ai_summary prompt. 0 disables truncation, otherwise "
            f"the minimum is {MIN_PREVIEW_MAX_VALUE_LENGTH}."
        ),
    )
    templates: list[DatabaseTemplate] = Field(
        default_factory=lambda: list(DEFAULT_DATABASE_TEMPLATES),
        description=(
            "Which default templates to render per table "
            "(e.g., ['columns', 'preview', 'profiling', 'query_history', 'ai_summary']). "
            "Defaults to ['columns', 'preview']; an empty list uses this default."
        ),
    )
    query_history_days: int | None = Field(
        default=None,
        description="Number of days to look back for query history (used by query_history template).",
    )
    query_history_sql: str | None = Field(
        default=None,
        description=(
            "Custom SQL to fetch query history, overriding the built-in query for this database type. "
            "The query must return a `query_text` column. The placeholder `{days}` (if present) is "
            "replaced with the configured `query_history_days` value."
        ),
    )
    query_history_exclude_patterns: list[str] = Field(
        default_factory=list,
        description=(
            "Regex patterns (case-insensitive) used to drop noisy queries fetched from query history. "
            "Any query whose text matches at least one pattern is excluded from the query_history analysis. "
            "Useful to filter out warehouse system queries (e.g. 'SYSTEM\\$', 'CURRENT_SESSION\\(\\)')."
        ),
    )

    @field_validator("preview_max_value_length")
    @classmethod
    def _validate_preview_max_value_length(cls, value: int) -> int:
        """Reject caps too small to hold the truncation marker alongside part of the value."""
        if 0 < value < MIN_PREVIEW_MAX_VALUE_LENGTH:
            raise ValueError(f"must be 0 (no cap) or at least {MIN_PREVIEW_MAX_VALUE_LENGTH}, got {value}")
        return value

    @model_validator(mode="before")
    @classmethod
    def _migrate_accessors_to_templates(cls, data: dict) -> dict:
        """Accept legacy configuration names and map them to current equivalents."""
        if isinstance(data, dict) and "accessors" in data and "templates" not in data:
            warnings.warn(
                "The 'accessors' config key is deprecated and will be removed in a future version. "
                "Please rename it to 'templates' in your nao_config.yaml.",
                FutureWarning,
                stacklevel=2,
            )
            data["templates"] = data.pop("accessors")
        if isinstance(data, dict) and "templates" in data:
            templates = data["templates"]
            if "description" in templates:
                warnings.warn(
                    "The 'description' database template is deprecated and will be removed in a future version. "
                    "The table description now lives in 'columns.md'. Please remove 'description' from "
                    "'templates' in your nao_config.yaml.",
                    FutureWarning,
                    stacklevel=2,
                )
            if "how_to_use" in templates:
                warnings.warn(
                    "The 'how_to_use' database template is deprecated and will be removed in a future version. "
                    "Please rename it to 'query_history' in your nao_config.yaml.",
                    FutureWarning,
                    stacklevel=2,
                )
            migrated_templates = [
                "query_history" if template == "how_to_use" else template
                for template in templates
                if template != "description"
            ]
            data["templates"] = list(dict.fromkeys(migrated_templates))
            if not data["templates"]:
                data["templates"] = list(DEFAULT_DATABASE_TEMPLATES)
        return data

    profiling: ProfilingConfig = Field(
        default_factory=ProfilingConfig,
        description="Profiling refresh policy configuration",
    )
    ai_summary: RefreshConfig = Field(
        default_factory=RefreshConfig,
        description="AI summary refresh policy configuration",
    )

    @classmethod
    @abstractmethod
    def promptConfig(cls) -> DatabaseConfig:
        """Interactively prompt the user for database configuration."""
        ...

    @abstractmethod
    def connect(self) -> BaseBackend:
        """Create an Ibis connection for this database."""
        ...

    def execute_sql(
        self, sql: str, conn: BaseBackend | None = None, *, max_result_size_bytes: int | None = None
    ) -> pd.DataFrame:
        """Execute arbitrary SQL and return results as a DataFrame."""
        import pandas as pd  # noqa: F811

        owns_connection = conn is None
        if conn is None:
            conn = self.connect()
        try:
            cursor = conn.raw_sql(sql)  # type: ignore[union-attr]
            description = getattr(cursor, "description", None)

            if (
                max_result_size_bytes is not None
                and description is not None
                and callable(getattr(cursor, "fetchmany", None))
            ):
                columns = [desc[0] for desc in description]
                return _fetch_limited_dataframe(cursor, columns, max_result_size_bytes)

            if hasattr(cursor, "fetchdf"):
                return ensure_dataframe_within_limit(cursor.fetchdf(), max_result_size_bytes)
            if hasattr(cursor, "to_dataframe"):
                return ensure_dataframe_within_limit(cursor.to_dataframe(), max_result_size_bytes)
            if hasattr(cursor, "to_pandas"):
                return ensure_dataframe_within_limit(cursor.to_pandas(), max_result_size_bytes)

            # ClickHouse (clickhouse_connect) returns QueryResult with result_rows + column_names
            if hasattr(cursor, "result_rows") and hasattr(cursor, "column_names"):
                columns = list(cursor.column_names)
                dataframe = pd.DataFrame(cursor.result_rows, columns=columns)  # type: ignore[arg-type]
                return ensure_dataframe_within_limit(dataframe, max_result_size_bytes)

            if description is not None and hasattr(cursor, "fetchall"):
                columns = [desc[0] for desc in description]
                dataframe = pd.DataFrame.from_records(cursor.fetchall(), columns=columns)
                return ensure_dataframe_within_limit(dataframe, max_result_size_bytes)

            raise TypeError(
                f"Unsupported raw_sql result type: {type(cursor).__name__}. "
                "Expected cursor with fetchdf, to_dataframe, to_pandas, "
                "result_rows/column_names, or description/fetchall."
            )
        finally:
            if owns_connection:
                conn.disconnect()

    def requires_user_access_token(self) -> bool:
        """Whether runtime queries must run as the signed-in user, with the access token of their identity provider.

        The configured credentials then only serve nao sync and SQL validation.
        """
        return False

    def has_sync_credentials(self) -> bool:
        """Whether connect() has credentials to validate a query against the live schema."""
        return True

    def execute_sql_with_token(
        self,
        sql: str,
        access_token: str,
        *,
        max_result_size_bytes: int | None = None,
    ) -> pd.DataFrame:
        """Execute SQL as the end user identified by an identity provider access token."""
        raise NotImplementedError(f"{self.type} does not support running queries with a user access token")

    def matches_pattern(self, schema: str, table: str) -> bool:
        """Check if a schema.table matches the include/exclude patterns.

        Args:
            schema: The schema/dataset name
            table: The table name

        Returns:
            True if the table should be included, False if excluded
        """
        full_name = f"{schema}.{table}"

        # If include patterns exist, table must match at least one
        if self.include:
            included = any(fnmatch.fnmatch(full_name, pattern) for pattern in self.include)
            if not included:
                return False

        # If exclude patterns exist, table must not match any
        if self.exclude:
            excluded = any(fnmatch.fnmatch(full_name, pattern) for pattern in self.exclude)
            if excluded:
                return False

        return True

    def column_matches_pattern(self, schema: str, table: str, column: str) -> bool:
        """Check if a column should be included given the exclude_columns patterns.

        Patterns are matched against the fully-qualified ``schema.table.column``
        name using shell-style globs (``fnmatch``). Returns ``True`` when the
        column should be kept, ``False`` when it should be excluded.
        """
        if not self.exclude_columns:
            return True
        full_name = f"{schema}.{table}.{column}"
        return not any(fnmatch.fnmatch(full_name, pattern) for pattern in self.exclude_columns)

    @abstractmethod
    def get_database_name(self) -> str:
        """Get the database name for this database type."""
        ...

    def get_catalog_names(self) -> list[str]:
        return [self.get_database_name()]

    def get_default_schema(self) -> str | None:
        """Schema the session resolves unqualified table names in, when the connector controls it."""
        return None

    def get_schemas(self, conn: BaseBackend) -> list[str]:
        """Return the list of schemas to sync. Override in subclasses for custom behavior."""
        # Prefer schemas (dataset-like) when available.
        list_schemas = getattr(conn, "list_schemas", None)
        if callable(list_schemas):
            try:
                schemas = cast(list[object], list_schemas())
                return [str(schema) for schema in schemas]
            except TypeError:
                # Some backends require positional/keyword args. Fall back to other discovery.
                pass

        # Fall back to databases/catalogs if schemas aren't supported.
        list_databases = getattr(conn, "list_databases", None)
        if callable(list_databases):
            databases = cast(list[object], list_databases())
            return [str(database) for database in databases]

        return []

    def create_context(self, conn: BaseBackend, schema: str, table_name: str):
        """Create a DatabaseContext for this table. Override in subclasses for custom metadata."""
        from nao_core.config.databases.context import DatabaseContext

        return DatabaseContext(
            conn,
            schema,
            table_name,
            exclude_columns=self.exclude_columns,
            preview_max_value_length=self.preview_max_value_length,
        )

    def prepare_sync_metadata(
        self,
        conn: BaseBackend,
        schema_tables: dict[str, list[str]],
        pool: Executor | None = None,
    ) -> None:
        """Preload metadata needed by table contexts. Backends can override this with a bulk path."""

    def clear_sync_metadata(self) -> None:
        """Discard metadata preloaded for one sync."""

    def get_semantic_views(self, conn: "BaseBackend", schema: str) -> list[dict[str, str]]:
        """Fetch semantic views for a schema. Override in subclasses that support semantic views."""
        return []

    def get_query_history_sql(self, days: int) -> str | None:
        """Return SQL to fetch query history for the last N days.

        Honors a user-defined ``query_history_sql`` override (with ``{days}``
        substitution) when set; otherwise delegates to the database-specific
        default. The query must return rows with at least a ``query_text``
        column. Returns ``None`` when query history is not supported.
        """
        if self.query_history_sql:
            return self._format_custom_query_history_sql(self.query_history_sql, days)
        return self._default_query_history_sql(days)

    def _default_query_history_sql(self, days: int) -> str | None:
        """Built-in query history SQL for this database type.

        Override in subclasses that natively support query history introspection.
        """
        return None

    @staticmethod
    def _format_custom_query_history_sql(sql: str, days: int) -> str:
        """Substitute the ``{days}`` placeholder in a user-provided SQL string.

        Other braces in the SQL are preserved as-is so users can write JSON
        literals or window function calls without escaping every brace.
        """
        if "{days}" not in sql:
            return sql
        return sql.replace("{days}", str(days))

    def filter_query_history(self, queries: list[str]) -> list[str]:
        """Drop queries whose text matches any configured exclude pattern."""
        if not self.query_history_exclude_patterns:
            return queries
        compiled = [re.compile(pattern, re.IGNORECASE) for pattern in self.query_history_exclude_patterns]
        return [q for q in queries if not any(pattern.search(q) for pattern in compiled)]

    def _get_empty_credentials(self) -> list[str]:
        """Get list of empty credential fields that typically cause connection failures."""
        empty = []
        # Check common credential fields
        for field_name in ("password", "api_key", "access_key", "secret_key", "token", "api_token"):
            if hasattr(self, field_name):
                value = getattr(self, field_name)
                if value is None or (isinstance(value, str) and not value.strip()):
                    empty.append(field_name)
        return empty

    def check_connection(self) -> tuple[bool, str]:
        """Test connectivity to the database. Override in subclasses for custom behavior."""
        try:
            conn = self.connect()
            schemas = self.get_schemas(conn)
            if schemas:
                return True, f"Connected successfully ({len(schemas)} schemas found)"
            return True, "Connected successfully"
        except Exception as e:
            error_msg = str(e)
            empty_creds = self._get_empty_credentials()
            if empty_creds and any(
                keyword in error_msg.lower()
                for keyword in ("auth", "password", "credentials", "forbidden", "401", "403", "permission")
            ):
                creds_list = ", ".join(f"'{c}'" for c in empty_creds)
                return False, f"{error_msg} (check if environment variables for {creds_list} are set and non-empty)"
            return False, error_msg


def _fetch_limited_dataframe(
    cursor: Any,
    columns: list[str],
    max_result_size_bytes: int,
) -> pd.DataFrame:
    return _fetch_adaptive_limited_dataframe(
        cursor.fetchmany,
        columns,
        max_result_size_bytes,
    )


def _fetch_limited_iterable_dataframe(
    rows: Any,
    columns: list[str],
    max_result_size_bytes: int,
) -> pd.DataFrame:
    iterator = iter(rows)
    return _fetch_adaptive_limited_dataframe(
        lambda batch_rows: list(islice(iterator, batch_rows)),
        columns,
        max_result_size_bytes,
    )


def _fetch_adaptive_limited_dataframe(
    fetch_rows: Any,
    columns: list[str],
    max_result_size_bytes: int,
) -> pd.DataFrame:
    import pandas as pd

    accepted_chunks: list[pd.DataFrame] = []
    result_size_bytes = 0
    batch_rows = 1

    while rows := fetch_rows(batch_rows):
        chunk = _dataframe_from_records(rows, columns)
        chunk_size_bytes = _dataframe_size_bytes(chunk)
        result_size_bytes += chunk_size_bytes

        if result_size_bytes > max_result_size_bytes:
            raise QueryResultTooLargeError(max_result_size_bytes)

        accepted_chunks.append(chunk)
        remaining_size_bytes = max_result_size_bytes - result_size_bytes
        bytes_per_row = max(1, (chunk_size_bytes + len(rows) - 1) // len(rows))
        rows_within_budget = max(1, remaining_size_bytes // bytes_per_row)
        batch_rows = min(
            SQL_RESULT_FETCH_BATCH_ROWS,
            batch_rows * 2,
            rows_within_budget,
        )

    if not accepted_chunks:
        return pd.DataFrame(columns=pd.Index(columns))

    return _restore_nullable_integer_columns(pd.concat(accepted_chunks, ignore_index=True))


def _build_limited_dataframe(
    batches: Any,
    columns: list[str],
    max_result_size_bytes: int,
) -> pd.DataFrame:
    chunks = (_dataframe_from_records(rows, columns) for rows in batches)
    return _collect_limited_dataframe_chunks(chunks, max_result_size_bytes, columns)


def _collect_limited_dataframe_chunks(
    chunks: Any,
    max_result_size_bytes: int,
    columns: list[str] | None = None,
) -> pd.DataFrame:
    import pandas as pd

    accepted_chunks: list[pd.DataFrame] = []
    result_size_bytes = 0

    for chunk in chunks:
        result_size_bytes += _dataframe_size_bytes(chunk)

        if result_size_bytes > max_result_size_bytes:
            raise QueryResultTooLargeError(max_result_size_bytes)

        accepted_chunks.append(chunk)

    if not accepted_chunks:
        return pd.DataFrame(columns=pd.Index(columns or []))

    return _restore_nullable_integer_columns(pd.concat(accepted_chunks, ignore_index=True))


def ensure_dataframe_within_limit(
    dataframe: pd.DataFrame,
    max_result_size_bytes: int | None,
) -> pd.DataFrame:
    if max_result_size_bytes is None:
        return dataframe

    result_size_bytes = _dataframe_size_bytes(dataframe)
    if result_size_bytes > max_result_size_bytes:
        raise QueryResultTooLargeError(max_result_size_bytes)

    return dataframe


def _dataframe_size_bytes(dataframe: pd.DataFrame) -> int:
    size_bytes = int(dataframe.memory_usage(index=True, deep=True).sum())
    seen: set[int] = set()

    for index in range(len(dataframe.columns)):
        column = dataframe.iloc[:, index]
        if column.dtype == object:
            size_bytes += sum(_nested_contents_size_bytes(value, seen) for value in column.array)

    return size_bytes


def _nested_contents_size_bytes(value: Any, seen: set[int]) -> int:
    if not isinstance(value, (dict, list, tuple, set, frozenset)):
        return 0

    value_id = id(value)
    if value_id in seen:
        return 0
    seen.add(value_id)

    if isinstance(value, dict):
        return sum(_deep_size_bytes(key, seen) + _deep_size_bytes(item, seen) for key, item in value.items())
    return sum(_deep_size_bytes(item, seen) for item in value)


def _deep_size_bytes(value: Any, seen: set[int]) -> int:
    value_id = id(value)
    if value_id in seen:
        return 0
    seen.add(value_id)

    size_bytes = sys.getsizeof(value)
    if isinstance(value, dict):
        size_bytes += sum(_deep_size_bytes(key, seen) + _deep_size_bytes(item, seen) for key, item in value.items())
    elif isinstance(value, (list, tuple, set, frozenset)):
        size_bytes += sum(_deep_size_bytes(item, seen) for item in value)
    return size_bytes


def _dataframe_from_records(rows: list[Any], columns: list[str]) -> pd.DataFrame:
    import pandas as pd

    data: dict[int, Any] = {}
    for index in range(len(columns)):
        values = [row[index] for row in rows]
        non_null_values = [value for value in values if value is not None]
        if (
            len(non_null_values) < len(values)
            and non_null_values
            and all(isinstance(value, Integral) and not isinstance(value, bool) for value in non_null_values)
        ):
            try:
                data[index] = pd.array(values)
            except (OverflowError, TypeError):
                data[index] = pd.array(values, dtype=object)
        else:
            data[index] = values

    dataframe = pd.DataFrame(data)
    dataframe.columns = pd.Index(columns)
    return dataframe


def _restore_nullable_integer_columns(dataframe: pd.DataFrame) -> pd.DataFrame:
    import pandas as pd

    for index in range(len(dataframe.columns)):
        column = dataframe.iloc[:, index]
        if column.dtype != object:
            continue

        values = column.tolist()
        non_null_values = [value for value in values if value is not None]
        if (
            len(non_null_values) < len(values)
            and non_null_values
            and all(isinstance(value, Integral) and not isinstance(value, bool) for value in non_null_values)
        ):
            try:
                dataframe.isetitem(index, pd.array(values))
            except (OverflowError, TypeError):
                pass

    return dataframe
