from __future__ import annotations

import logging
import os
import re
from typing import TYPE_CHECKING, Any, Literal

from pydantic import Field, PrivateAttr

from nao_core.ui import ask_text

if TYPE_CHECKING:
    from concurrent.futures import Executor

    from ibis import BaseBackend

from .base import DatabaseConfig
from .context import (
    METADATA_IN_CLAUSE_BATCH_SIZE,
    DatabaseContext,
    TableSyncMetadata,
    chunked,
    format_ibis_type,
    preload_schema_metadata,
    sql_string_literal,
)

logger = logging.getLogger(__name__)


class DatabricksDatabaseContext(DatabaseContext):
    """Databricks context with partition, description discovery, and bulk metadata support."""

    def __init__(
        self,
        conn: BaseBackend,
        schema: str,
        table_name: str,
        metadata: TableSyncMetadata | None = None,
    ):
        super().__init__(conn, schema, table_name)
        self._metadata = metadata

    def _quote_ident(self, name: object) -> str:
        return _quote_ident(name)

    def _fetch_partition_columns(self) -> list[str]:
        if self._metadata is not None and self._metadata.partition_columns is not None:
            return list(self._metadata.partition_columns)
        try:
            return _get_databricks_partition_columns(self._conn, self._schema, self._table_name)
        except Exception:
            logger.debug("Failed to fetch partition columns for %s.%s", self._schema, self._table_name)
            return []

    def _fetch_clustering_columns(self) -> list[str]:
        if self._metadata is not None and self._metadata.clustering_columns is not None:
            return list(self._metadata.clustering_columns)
        try:
            return _get_databricks_liquid_clustering_columns(self._conn, self._schema, self._table_name)
        except Exception:
            logger.debug("Failed to fetch liquid clustering columns for %s.%s", self._schema, self._table_name)
            return []

    def _fetch_description(self) -> str | None:
        if self._metadata is not None:
            return self._metadata.description
        try:
            query = f"""
                SELECT COMMENT FROM INFORMATION_SCHEMA.TABLES
                WHERE TABLE_SCHEMA = {sql_string_literal(self._schema, escape_backslashes=True)}
                  AND TABLE_NAME = {sql_string_literal(self._table_name, escape_backslashes=True)}
            """
            row = self._conn.raw_sql(query).fetchone()  # type: ignore[union-attr]
            if row and row[0]:
                return str(row[0]).strip() or None
        except Exception:
            pass
        return None

    def _load_columns(self) -> list[dict[str, Any]]:
        if self._metadata is not None and self._metadata.columns is not None:
            return [dict(col) for col in self._metadata.columns]
        cols = self._load_base_columns()
        try:
            col_descs = self._fetch_column_descriptions()
            for col in cols:
                if desc := col_descs.get(col["name"]):
                    col["description"] = desc
        except Exception:
            pass
        return cols

    def _fetch_column_descriptions(self) -> dict[str, str]:
        query = f"""
            SELECT COLUMN_NAME, COMMENT FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = {sql_string_literal(self._schema, escape_backslashes=True)}
              AND TABLE_NAME = {sql_string_literal(self._table_name, escape_backslashes=True)}
              AND COMMENT IS NOT NULL AND COMMENT != ''
        """
        rows = self._conn.raw_sql(query).fetchall()  # type: ignore[union-attr]
        return {row[0]: str(row[1]) for row in rows if row[1]}

    def _quote(self, name: str) -> str:
        return _quote_ident(name)

    def _cast_float(self, expr: str) -> str:
        return f"CAST({expr} AS DOUBLE)"

    def _partition_filter(self) -> str:
        cols = self.partition_columns()
        if cols:
            return f"`{cols[0]}` >= DATE_SUB(CURRENT_DATE(), INTERVAL 30 DAY)"
        return ""

    def _array_unnest_join(self, table_sql: str, col_sql: str, alias: str) -> str:
        return f"{table_sql} LATERAL VIEW EXPLODE({col_sql}) _tmp AS {alias}"

    def _cast_complex_to_string(self, col_sql: str) -> str:
        return f"CAST({col_sql} AS STRING)"


def _fetch_databricks_schema_metadata(
    conn: BaseBackend,
    schema: str,
    table_names: list[str],
) -> dict[str, TableSyncMetadata]:
    """Fetch table comments, column metadata, and partition columns per Databricks schema."""
    schema_lit = sql_string_literal(schema, escape_backslashes=True)
    descriptions: dict[str, str | None] = {}
    columns_map: dict[str, list[dict[str, Any]]] = {}
    partitions_map: dict[str, list[str]] = {}
    has_partition_info = True

    for batch in chunked(sorted(table_names), METADATA_IN_CLAUSE_BATCH_SIZE):
        values = ", ".join(sql_string_literal(t, escape_backslashes=True) for t in batch)
        try:
            table_query = f"""
                SELECT TABLE_NAME, COMMENT
                FROM INFORMATION_SCHEMA.TABLES
                WHERE TABLE_SCHEMA = {schema_lit}
                  AND TABLE_NAME IN ({values})
            """
            for row in conn.raw_sql(table_query).fetchall():  # type: ignore[union-attr]
                table_name = str(row[0])
                descriptions[table_name] = str(row[1]).strip() or None if row[1] else None
        except Exception:
            logger.debug("Failed to bulk-fetch Databricks table metadata for schema %s", schema)
            return {}

        try:
            col_query = f"""
                SELECT TABLE_NAME, COLUMN_NAME, FULL_DATA_TYPE, DATA_TYPE, IS_NULLABLE, COMMENT, IS_PARTITION_COLUMN
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = {schema_lit}
                  AND TABLE_NAME IN ({values})
                ORDER BY TABLE_NAME, ORDINAL_POSITION
            """
            rows = conn.raw_sql(col_query).fetchall()  # type: ignore[union-attr]
        except Exception:
            has_partition_info = False
            try:
                fallback_col_query = f"""
                    SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, DATA_TYPE, IS_NULLABLE, COMMENT, NULL
                    FROM INFORMATION_SCHEMA.COLUMNS
                    WHERE TABLE_SCHEMA = {schema_lit}
                      AND TABLE_NAME IN ({values})
                    ORDER BY TABLE_NAME, ORDINAL_POSITION
                """
                rows = conn.raw_sql(fallback_col_query).fetchall()  # type: ignore[union-attr]
            except Exception:
                logger.debug("Failed to bulk-fetch Databricks column metadata for schema %s", schema)
                return {}

        for row in rows:
            table_name = str(row[0])
            col_name = str(row[1])
            raw_type = str(row[2] or row[3])
            nullable = str(row[4]).upper() == "YES"
            col_desc = str(row[5]).strip() or None if row[5] else None
            columns_map.setdefault(table_name, []).append(
                {
                    "name": col_name,
                    "type": format_ibis_type("DatabricksType", raw_type, nullable=nullable),
                    "nullable": nullable,
                    "description": col_desc,
                }
            )
            if has_partition_info and str(row[6] or "").upper() == "YES":
                partitions_map.setdefault(table_name, []).append(col_name)

    result: dict[str, TableSyncMetadata] = {}
    for table_name in table_names:
        if table_name in columns_map:
            result[table_name] = TableSyncMetadata(
                columns=columns_map[table_name],
                description=descriptions.get(table_name),
                partition_columns=partitions_map.get(table_name, []) if has_partition_info else None,
            )
    return result


def _get_databricks_partition_columns(conn: BaseBackend, schema: str, table: str) -> list[str]:
    query = f"""
        SELECT column_name
        FROM information_schema.columns
        WHERE table_schema = '{schema}' AND table_name = '{table}' AND is_partition_column = 'YES'
    """
    result = conn.raw_sql(query).fetchall()  # type: ignore[union-attr]
    return [row[0] for row in result]


def _quote_ident(name: object) -> str:
    """Escape and backtick-quote an identifier for safe use in Databricks SQL."""
    escaped = str(name).replace("`", "``")
    return f"`{escaped}`"


def _get_databricks_liquid_clustering_columns(conn: BaseBackend, schema: str, table: str) -> list[str]:
    """Return liquid clustering columns from DESCRIBE DETAIL, if any."""
    query = f"DESCRIBE DETAIL {_quote_ident(schema)}.{_quote_ident(table)}"
    cursor = conn.raw_sql(query)  # type: ignore[union-attr]
    try:
        idx = next(
            (i for i, d in enumerate(cursor.description) if d[0].lower() == "clusteringcolumns"),
            None,
        )
    except Exception:
        idx = None
    if idx is None:
        return []
    row = cursor.fetchone()
    if not row:
        return []
    value = row[idx]
    if not value:
        return []
    if isinstance(value, list):
        return [str(c) for c in value]
    return []


def _ensure_ssl_cert_env() -> None:
    """Ensure Python uses certifi's CA bundle for SSL verification."""
    try:
        import certifi

        os.environ.setdefault("SSL_CERT_FILE", certifi.where())
        os.environ.setdefault("REQUESTS_CA_BUNDLE", certifi.where())
    except ImportError:
        pass


class DatabricksConfig(DatabaseConfig):
    """Databricks-specific configuration."""

    type: Literal["databricks"] = "databricks"
    server_hostname: str = Field(description="Databricks server hostname (e.g., 'adb-xxxx.azuredatabricks.net')")
    http_path: str = Field(description="HTTP path to the SQL warehouse or cluster")
    access_token: str = Field(description="Databricks personal access token")
    catalog: str | None = Field(default=None, description="Unity Catalog name (optional)")
    schema_name: str | None = Field(
        default=None,
        description="Default schema (optional)",
    )
    temp_schema: str | None = Field(
        default=None,
        description="A schema you have write access to, used for temporary storage during queries (optional)",
    )

    _schema_metadata: dict[str, dict[str, TableSyncMetadata]] = PrivateAttr(default_factory=dict)

    @classmethod
    def promptConfig(cls) -> "DatabricksConfig":
        """Interactively prompt the user for Databricks configuration."""
        name = ask_text("Connection name:", default="databricks-prod") or "databricks-prod"
        server_hostname = ask_text("Server hostname (e.g., adb-xxxx.azuredatabricks.net):", required_field=True)
        http_path = ask_text("HTTP path (e.g., /sql/1.0/warehouses/xxxx):", required_field=True)
        access_token = ask_text("Access token:", password=True, required_field=True)
        catalog = ask_text("Unity Catalog name (optional):")
        schema = ask_text("Default schema (optional):")
        temp_schema = ask_text(
            "Schema with write access for temporary storage (optional, needed if your default schema is read-only):"
        )

        return DatabricksConfig(
            name=name,
            server_hostname=server_hostname,  # type: ignore
            http_path=http_path,  # type: ignore
            access_token=access_token,  # type: ignore
            catalog=catalog,
            schema_name=schema,
            temp_schema=temp_schema,
        )

    def connect(self) -> BaseBackend:
        """Create an Ibis Databricks connection."""
        from nao_core.deps import require_database_backend

        require_database_backend("databricks")
        _ensure_ssl_cert_env()
        import ibis

        kwargs: dict = {
            "server_hostname": self.server_hostname,
            "http_path": self.http_path,
            "access_token": self.access_token,
        }

        if self.catalog:
            kwargs["catalog"] = self.catalog

        if self.temp_schema:
            kwargs["schema"] = self.temp_schema
        elif self.schema_name:
            kwargs["schema"] = self.schema_name

        # Ibis names its temporary UC memtable volume after the OS username, which
        # breaks when the username contains dots (interpreted as UC path separators).
        # Use the connection name instead — already user-controlled and safe.
        kwargs["memtable_volume"] = f"{re.sub(r'[^a-zA-Z0-9_-]', '_', self.name)}-{os.getpid()}"

        return ibis.databricks.connect(**kwargs)

    def get_database_name(self) -> str:
        """Get the database name for Databricks."""
        return self.catalog or "main"

    def get_schemas(self, conn: BaseBackend) -> list[str]:
        if self.schema_name:
            return [self.schema_name]
        list_databases = getattr(conn, "list_databases", None)
        return list_databases() if list_databases else []

    def prepare_sync_metadata(
        self,
        conn: BaseBackend,
        schema_tables: dict[str, list[str]],
        pool: Executor | None = None,
    ) -> None:
        self._schema_metadata = preload_schema_metadata(
            schema_tables,
            None,
            lambda schema, tables: _fetch_databricks_schema_metadata(conn, schema, tables),
        )

    def clear_sync_metadata(self) -> None:
        self._schema_metadata = {}

    def create_context(self, conn: BaseBackend, schema: str, table_name: str) -> DatabricksDatabaseContext:
        metadata = self._schema_metadata.get(schema, {}).get(table_name)
        return DatabricksDatabaseContext(conn, schema, table_name, metadata=metadata)

    def _default_query_history_sql(self, days: int) -> str | None:
        return (
            f"SELECT statement AS query_text "
            f"FROM system.query.history "
            f"WHERE start_time >= DATEADD(day, -{days}, CURRENT_TIMESTAMP()) "
            f"AND status = 'FINISHED' "
            f"AND statement_type = 'SELECT' "
            f"ORDER BY start_time DESC "
            f"LIMIT 10000"
        )

    def check_connection(self) -> tuple[bool, str]:
        """Test connectivity to Databricks."""
        conn = None
        try:
            conn = self.connect()
            if self.schema_name:
                tables = conn.list_tables(database=self.schema_name)
                return True, f"Connected successfully ({len(tables)} tables found)"
            if list_databases := getattr(conn, "list_databases", None):
                schemas = list_databases()
                return True, f"Connected successfully ({len(schemas)} schemas found)"
            return True, "Connected successfully"
        except Exception as e:
            return False, str(e)
        finally:
            if conn is not None:
                conn.disconnect()
