from __future__ import annotations

import fnmatch
import importlib.util
import re
import warnings
from abc import ABC, abstractmethod
from collections.abc import Sequence
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import TYPE_CHECKING, Any, cast

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, field_validator, model_validator

from nao_core.config.databases.context import DEFAULT_PREVIEW_MAX_VALUE_LENGTH, MIN_PREVIEW_MAX_VALUE_LENGTH

if TYPE_CHECKING:
    from concurrent.futures import Executor

    import pandas as pd
    import questionary
    from ibis import BaseBackend

    from nao_core.config.databases.ssh_tunnel import SSHTunnelConfig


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
        import questionary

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


@dataclass(slots=True)
class TabularResult:
    """Raw column names and row sequences returned directly from DB-API / ClickHouse cursors."""

    columns: list[str]
    rows: Sequence[Sequence[Any]]


class DatabaseConfig(BaseModel, ABC):
    """Base configuration for all database backends."""

    model_config = ConfigDict(populate_by_name=True)

    _project_path: Path | None = PrivateAttr(default=None)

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

    def _resolve_project_relative_path(self, raw_path: str) -> str:
        """Resolve a relative file path against the project directory without relying on process cwd."""
        path = Path(raw_path)
        if path.is_absolute() or self._project_path is None:
            return raw_path
        return str((self._project_path / path).resolve())

    def _project_ssh_tunnel(self, tunnel: SSHTunnelConfig | None) -> SSHTunnelConfig | None:
        """The tunnel with its key file resolved against the project, as `ssh_private_key_path` may be relative."""
        if tunnel is None or not tunnel.ssh_private_key_path:
            return tunnel
        key_path = self._resolve_project_relative_path(str(Path(tunnel.ssh_private_key_path).expanduser()))
        if key_path == tunnel.ssh_private_key_path:
            return tunnel
        return tunnel.model_copy(update={"ssh_private_key_path": key_path})

    def execute_sql(self, sql: str, conn: BaseBackend | None = None) -> pd.DataFrame:
        """Execute arbitrary SQL and return results as a DataFrame."""
        import pandas as pd  # noqa: F811

        result = DatabaseConfig.execute_sql_tabular(self, sql, conn=conn)
        if isinstance(result, TabularResult):
            return pd.DataFrame([tuple(row) for row in result.rows], columns=result.columns)  # type: ignore[arg-type]
        return result

    def execute_sql_tabular(self, sql: str, conn: BaseBackend | None = None) -> TabularResult | pd.DataFrame:
        """Execute SQL, returning a direct TabularResult for DB-API/ClickHouse cursors to avoid DataFrame overhead."""
        owns_connection = conn is None
        if conn is None:
            conn = self.connect()
        try:
            cursor = conn.raw_sql(sql)  # type: ignore[union-attr]

            if hasattr(cursor, "fetchdf"):
                description = getattr(cursor, "description", None) or ()
                columns = [column[0] for column in description]
                column_types = [str(column[1]) for column in description]
                has_float = any(kind in ("FLOAT", "DOUBLE") for kind in column_types)
                has_uhugeint = any("UHUGEINT" in kind for kind in column_types)
                has_exact_number = any(kind.startswith("DECIMAL(") or kind == "HUGEINT" for kind in column_types)
                if (
                    hasattr(cursor, "to_arrow_table")
                    and len(set(columns)) == len(columns)
                    and (has_float or (has_exact_number and not has_uhugeint))
                ):
                    if has_uhugeint or any(
                        re.search(r"\b(VARIANT|UNION|MAP|INTERVAL)\b", kind) for kind in column_types
                    ):
                        return TabularResult(columns=columns, rows=cursor.fetchall())
                    import pandas as pd  # noqa: F811
                    from pyarrow.types import is_floating

                    return cursor.to_arrow_table().to_pandas(
                        date_as_object=has_exact_number,
                        integer_object_nulls=True,
                        types_mapper=lambda dtype: pd.ArrowDtype(dtype) if is_floating(dtype) else None,
                    )
                return cursor.fetchdf()
            if hasattr(cursor, "to_dataframe"):
                return cursor.to_dataframe()
            if hasattr(cursor, "to_pandas"):
                return cursor.to_pandas()

            if hasattr(cursor, "result_rows") and hasattr(cursor, "column_names"):
                return TabularResult(columns=list(cursor.column_names), rows=cursor.result_rows)

            native_frame = self._fetch_native_dataframe(cursor)
            if native_frame is not None:
                return native_frame

            if hasattr(cursor, "description") and cursor.description is not None and hasattr(cursor, "fetchall"):
                columns = [desc[0] for desc in cursor.description]
                return TabularResult(columns=columns, rows=cursor.fetchall())

            raise TypeError(
                f"Unsupported raw_sql result type: {type(cursor).__name__}. "
                "Expected cursor with fetchdf, to_dataframe, to_pandas, result_rows/column_names, or description/fetchall."
            )
        finally:
            if owns_connection:
                conn.disconnect()

    def _fetch_native_dataframe(self, cursor: Any) -> pd.DataFrame | None:
        """Fetch through the driver's Arrow path when it can serve this result; fetch errors propagate.

        Only capability errors the drivers raise before reading any row fall back to the DB-API path.
        """
        if self.type == "snowflake" and callable(getattr(cursor, "fetch_pandas_all", None)):
            from snowflake.connector.errors import NotSupportedError, ProgrammingError

            try:
                return cursor.fetch_pandas_all()
            except (NotSupportedError, ProgrammingError):
                return None
        if (
            self.type == "databricks"
            and getattr(cursor, "description", None) is not None
            and callable(getattr(cursor, "fetchall_arrow", None))
            and importlib.util.find_spec("pyarrow") is not None
        ):
            return cursor.fetchall_arrow().to_pandas()
        return None

    def requires_user_access_token(self) -> bool:
        """Whether runtime queries must run as the signed-in user, with the access token of their identity provider.

        The configured credentials then only serve nao sync and SQL validation.
        """
        return False

    def has_sync_credentials(self) -> bool:
        """Whether connect() has credentials to validate a query against the live schema."""
        return True

    def execute_sql_with_token(self, sql: str, access_token: str) -> pd.DataFrame:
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

    def signs_in_interactively(self) -> bool:
        """Whether each new connection prompts the user (browser sign-in, MFA push)."""
        return False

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
