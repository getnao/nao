from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any, Literal

from pydantic import Field, PrivateAttr

from nao_core.config.exceptions import InitError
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
from .ssh_tunnel import SSHTunnelConfig, connect_through_ssh_tunnel

logger = logging.getLogger(__name__)


class PostgresDatabaseContext(DatabaseContext):
    """Postgres context with pg_catalog description discovery and bulk metadata support."""

    def __init__(
        self,
        conn: BaseBackend,
        schema: str,
        table_name: str,
        metadata: TableSyncMetadata | None = None,
    ):
        super().__init__(conn, schema, table_name)
        self._metadata = metadata

    def _fetch_description(self) -> str | None:
        if self._metadata is not None:
            return self._metadata.description
        try:
            query = f"""
                SELECT d.description
                FROM pg_catalog.pg_description d
                JOIN pg_catalog.pg_class c ON c.oid = d.objoid
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = {sql_string_literal(self._schema)}
                  AND c.relname = {sql_string_literal(self._table_name)}
                  AND d.objsubid = 0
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

    def row_count(self) -> int:
        if self._row_count_cache is None and self._metadata is not None and self._metadata.row_count is not None:
            self._row_count_cache = self._metadata.row_count
        return super().row_count()

    def _fetch_column_descriptions(self) -> dict[str, str]:
        query = f"""
            SELECT a.attname, d.description
            FROM pg_catalog.pg_description d
            JOIN pg_catalog.pg_class c ON c.oid = d.objoid
            JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.objsubid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = {sql_string_literal(self._schema)}
              AND c.relname = {sql_string_literal(self._table_name)}
              AND d.objsubid > 0
        """
        rows = self._conn.raw_sql(query).fetchall()  # type: ignore[union-attr]
        return {row[0]: str(row[1]) for row in rows if row[1]}

    def _cast_float(self, expr: str) -> str:
        return f"CAST({expr} AS DOUBLE PRECISION)"

    def _cast_complex_to_string(self, col_sql: str) -> str:
        return f"{col_sql}::TEXT"


def _fetch_postgres_schema_metadata(
    conn: BaseBackend,
    schema: str,
    table_names: list[str],
) -> dict[str, TableSyncMetadata]:
    """Fetch columns, comments, and approximate row counts for a Postgres schema in bulk."""
    schema_lit = sql_string_literal(schema)
    descriptions: dict[str, str | None] = {}
    row_counts: dict[str, int | None] = {}
    columns_map: dict[str, list[dict[str, Any]]] = {}

    for batch in chunked(sorted(table_names), METADATA_IN_CLAUSE_BATCH_SIZE):
        values = ", ".join(sql_string_literal(t) for t in batch)
        try:
            table_query = f"""
                SELECT
                    c.relname,
                    d.description,
                    CASE WHEN c.reltuples > 0 THEN c.reltuples::bigint ELSE NULL END AS approx_rows
                FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                LEFT JOIN pg_catalog.pg_description d ON d.objoid = c.oid AND d.objsubid = 0
                WHERE n.nspname = {schema_lit}
                  AND c.relname IN ({values})
            """
            for row in conn.raw_sql(table_query).fetchall():  # type: ignore[union-attr]
                table_name = str(row[0])
                descriptions[table_name] = str(row[1]).strip() or None if row[1] else None
                row_counts[table_name] = int(row[2]) if row[2] is not None else None
        except Exception:
            logger.debug("Failed to bulk-fetch Postgres table metadata for schema %s", schema)
            return {}

        try:
            col_query = f"""
                SELECT
                    c.relname,
                    a.attname,
                    pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
                    a.attnotnull,
                    d.description
                FROM pg_catalog.pg_attribute a
                JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                LEFT JOIN pg_catalog.pg_description d ON d.objoid = c.oid AND d.objsubid = a.attnum
                WHERE n.nspname = {schema_lit}
                  AND c.relname IN ({values})
                  AND a.attnum > 0
                  AND NOT a.attisdropped
                ORDER BY c.relname, a.attnum
            """
            for row in conn.raw_sql(col_query).fetchall():  # type: ignore[union-attr]
                table_name = str(row[0])
                col_name = str(row[1])
                raw_type = str(row[2])
                nullable = not bool(row[3])
                col_desc = str(row[4]).strip() or None if row[4] else None
                columns_map.setdefault(table_name, []).append(
                    {
                        "name": col_name,
                        "type": format_ibis_type("PostgresType", raw_type, nullable=nullable),
                        "nullable": nullable,
                        "description": col_desc,
                    }
                )
        except Exception:
            logger.debug("Failed to bulk-fetch Postgres column metadata for schema %s", schema)
            return {}

    result: dict[str, TableSyncMetadata] = {}
    for table_name in table_names:
        if table_name in columns_map:
            result[table_name] = TableSyncMetadata(
                columns=columns_map[table_name],
                description=descriptions.get(table_name),
                row_count=row_counts.get(table_name),
            )
    return result


class PostgresConfig(DatabaseConfig):
    """PostgreSQL-specific configuration."""

    type: Literal["postgres"] = "postgres"
    host: str = Field(description="PostgreSQL host")
    port: int = Field(default=5432, description="PostgreSQL port")
    database: str = Field(description="Database name")
    user: str = Field(description="Username")
    password: str = Field(description="Password")
    schema_name: str | None = Field(default=None, description="Default schema (optional, uses 'public' if not set)")
    ssh_tunnel: SSHTunnelConfig | None = Field(default=None, description="SSH tunnel configuration (optional)")

    _schema_metadata: dict[str, dict[str, TableSyncMetadata]] = PrivateAttr(default_factory=dict)

    @classmethod
    def promptConfig(cls) -> "PostgresConfig":
        """Interactively prompt the user for PostgreSQL configuration."""
        name = ask_text("Connection name:", default="postgres-prod") or "postgres-prod"
        host = ask_text("Host:", default="localhost") or "localhost"
        port_str = ask_text("Port:", default="5432") or "5432"

        if not port_str.isdigit():
            raise InitError("Port must be a valid integer.")

        database = ask_text("Database name:", required_field=True)
        user = ask_text("Username:", required_field=True)
        password = ask_text("Password:", password=True) or ""
        schema_name = ask_text("Default schema (uses 'public' if empty):")

        return PostgresConfig(
            name=name,
            host=host,
            port=int(port_str),
            database=database,  # type: ignore
            user=user,  # type: ignore
            password=password,
            schema_name=schema_name,
        )

    def connect(self) -> BaseBackend:
        """Create an Ibis PostgreSQL connection."""
        from nao_core.deps import require_database_backend

        require_database_backend("postgres")
        import ibis

        def connect_to_postgres(host: str, port: int) -> BaseBackend:
            kwargs: dict = {
                "host": host,
                "port": port,
                "database": self.database,
                "user": self.user,
                "password": self.password,
            }

            if self.schema_name:
                kwargs["schema"] = self.schema_name

            return ibis.postgres.connect(**kwargs)

        return connect_through_ssh_tunnel(
            self.ssh_tunnel,
            self.host,
            self.port,
            connect_to_postgres,
            "postgres",
        )

    def get_database_name(self) -> str:
        """Get the database name for Postgres."""
        return self.database

    def get_schemas(self, conn: BaseBackend) -> list[str]:
        if self.schema_name:
            return [self.schema_name]
        list_databases = getattr(conn, "list_databases", None)
        if list_databases:
            schemas = list_databases()
            # Filter out system schemas
            return [s for s in schemas if s not in ("pg_catalog", "information_schema") and not s.startswith("pg_")]
        return []

    def prepare_sync_metadata(
        self,
        conn: BaseBackend,
        schema_tables: dict[str, list[str]],
        pool: Executor | None = None,
    ) -> None:
        self._schema_metadata = preload_schema_metadata(
            schema_tables,
            None,
            lambda schema, tables: _fetch_postgres_schema_metadata(conn, schema, tables),
        )

    def clear_sync_metadata(self) -> None:
        self._schema_metadata = {}

    def create_context(self, conn: BaseBackend, schema: str, table_name: str) -> PostgresDatabaseContext:
        metadata = self._schema_metadata.get(schema, {}).get(table_name)
        return PostgresDatabaseContext(conn, schema, table_name, metadata=metadata)

    def _default_query_history_sql(self, days: int) -> str | None:
        return "SELECT query AS query_text FROM pg_stat_statements WHERE calls > 0 LIMIT 10000"

    def check_connection(self) -> tuple[bool, str]:
        """Test connectivity to PostgreSQL."""
        conn = None
        try:
            conn = self.connect()
            if self.schema_name:
                tables = conn.list_tables()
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
