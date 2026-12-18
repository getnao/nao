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
    quote_identifier,
    sql_string_literal,
)
from .ssh_tunnel import SSHTunnelConfig, connect_through_ssh_tunnel

logger = logging.getLogger(__name__)

SYSTEM_SCHEMAS = ("information_schema", "mysql", "performance_schema", "sys")


class MysqlDatabaseContext(DatabaseContext):
    """MySQL context with information_schema description discovery and bulk metadata support."""

    def __init__(
        self,
        conn: BaseBackend,
        schema: str,
        table_name: str,
        metadata: TableSyncMetadata | None = None,
    ):
        super().__init__(conn, schema, table_name)
        self._metadata = metadata

    def _quote(self, name: str) -> str:
        return quote_identifier(name, "`")

    def _fetch_description(self) -> str | None:
        if self._metadata is not None:
            return self._metadata.description
        try:
            query = f"""
                SELECT TABLE_COMMENT
                FROM information_schema.TABLES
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
            SELECT COLUMN_NAME, COLUMN_COMMENT
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = {sql_string_literal(self._schema, escape_backslashes=True)}
              AND TABLE_NAME = {sql_string_literal(self._table_name, escape_backslashes=True)}
        """
        rows = self._conn.raw_sql(query).fetchall()  # type: ignore[union-attr]
        return {row[0]: str(row[1]) for row in rows if row[1]}


def _fetch_mysql_schema_metadata(
    conn: BaseBackend,
    schema: str,
    table_names: list[str],
) -> dict[str, TableSyncMetadata]:
    """Fetch table comments and column metadata for a MySQL schema in bulk."""
    schema_lit = sql_string_literal(schema, escape_backslashes=True)
    descriptions: dict[str, str | None] = {}
    columns_map: dict[str, list[dict[str, Any]]] = {}

    for batch in chunked(sorted(table_names), METADATA_IN_CLAUSE_BATCH_SIZE):
        values = ", ".join(sql_string_literal(t, escape_backslashes=True) for t in batch)
        try:
            table_query = f"""
                SELECT TABLE_NAME, TABLE_COMMENT
                FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = {schema_lit}
                  AND TABLE_NAME IN ({values})
            """
            for row in conn.raw_sql(table_query).fetchall():  # type: ignore[union-attr]
                table_name = str(row[0])
                descriptions[table_name] = str(row[1]).strip() or None if row[1] else None
        except Exception:
            logger.debug("Failed to bulk-fetch MySQL table metadata for schema %s", schema)
            return {}

        try:
            col_query = f"""
                SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, DATA_TYPE, IS_NULLABLE, COLUMN_COMMENT
                FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = {schema_lit}
                  AND TABLE_NAME IN ({values})
                ORDER BY TABLE_NAME, ORDINAL_POSITION
            """
            for row in conn.raw_sql(col_query).fetchall():  # type: ignore[union-attr]
                table_name = str(row[0])
                col_name = str(row[1])
                raw_type = str(row[2] or row[3])
                nullable = str(row[4]).upper() == "YES"
                col_desc = str(row[5]).strip() or None if row[5] else None
                columns_map.setdefault(table_name, []).append(
                    {
                        "name": col_name,
                        "type": format_ibis_type("MySQLType", raw_type, nullable=nullable),
                        "nullable": nullable,
                        "description": col_desc,
                    }
                )
        except Exception:
            logger.debug("Failed to bulk-fetch MySQL column metadata for schema %s", schema)
            return {}

    result: dict[str, TableSyncMetadata] = {}
    for table_name in table_names:
        if table_name in columns_map:
            result[table_name] = TableSyncMetadata(
                columns=columns_map[table_name],
                description=descriptions.get(table_name),
            )
    return result


class MysqlConfig(DatabaseConfig):
    """MySQL-specific configuration."""

    type: Literal["mysql"] = "mysql"
    host: str = Field(description="MySQL host")
    port: int = Field(default=3306, description="MySQL port")
    database: str = Field(description="Database name")
    user: str = Field(description="Username")
    password: str = Field(description="Password")
    schema_name: str | None = Field(default=None, description="Default schema (optional)")
    ssh_tunnel: SSHTunnelConfig | None = Field(default=None, description="SSH tunnel configuration (optional)")

    _schema_metadata: dict[str, dict[str, TableSyncMetadata]] = PrivateAttr(default_factory=dict)

    @classmethod
    def promptConfig(cls) -> "MysqlConfig":
        """Interactively prompt the user for MySQL configuration."""
        name = ask_text("Connection name:", default="mysql-prod") or "mysql-prod"
        host = ask_text("Host:", default="localhost") or "localhost"
        port_str = ask_text("Port:", default="3306") or "3306"

        if not port_str.isdigit():
            raise InitError("Port must be a valid integer.")

        database = ask_text("Database name:", required_field=True)
        user = ask_text("Username:", required_field=True)
        password = ask_text("Password:", password=True) or ""
        schema_name = ask_text("Default schema (optional):")

        return MysqlConfig(
            name=name,
            host=host,
            port=int(port_str),
            database=database,  # type: ignore[arg-type]
            user=user,  # type: ignore[arg-type]
            password=password,
            schema_name=schema_name,
        )

    def connect(self) -> BaseBackend:
        """Create an Ibis MySQL connection."""
        from nao_core.deps import require_database_backend

        require_database_backend("mysql")
        import ibis

        def connect_to_mysql(host: str, port: int) -> BaseBackend:
            return ibis.mysql.connect(
                host=host,
                port=port,
                database=self.database,
                user=self.user,
                password=self.password,
            )

        return connect_through_ssh_tunnel(
            self._project_ssh_tunnel(self.ssh_tunnel),
            self.host,
            self.port,
            connect_to_mysql,
            "mysql",
        )

    def get_database_name(self) -> str:
        return self.database

    def get_schemas(self, conn: BaseBackend) -> list[str]:
        if self.schema_name:
            return [self.schema_name]
        list_databases = getattr(conn, "list_databases", None)
        if list_databases:
            schemas = list_databases()
            return [s for s in schemas if s not in SYSTEM_SCHEMAS]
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
            lambda schema, tables: _fetch_mysql_schema_metadata(conn, schema, tables),
        )

    def clear_sync_metadata(self) -> None:
        self._schema_metadata = {}

    def create_context(self, conn: BaseBackend, schema: str, table_name: str) -> MysqlDatabaseContext:
        metadata = self._schema_metadata.get(schema, {}).get(table_name)
        return MysqlDatabaseContext(conn, schema, table_name, metadata=metadata)

    def check_connection(self) -> tuple[bool, str]:
        """Test connectivity to MySQL."""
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
