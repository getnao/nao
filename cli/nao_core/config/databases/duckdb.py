from __future__ import annotations

import logging
from pathlib import Path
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

CURRENT_DATABASE_FILTER = "database_name = current_database()"


class DuckDBDatabaseContext(DatabaseContext):
    """DuckDB context with table/column comment discovery via duckdb metadata functions."""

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
            query = (
                "SELECT comment FROM duckdb_tables() "
                f"WHERE schema_name = {sql_string_literal(self._schema)} "
                f"AND table_name = {sql_string_literal(self._table_name)}"
            )
            row = self._fetchone(self._conn.raw_sql(query))  # type: ignore[union-attr]
            if row and row[0] is not None:
                text = str(row[0]).strip()
                if text:
                    return text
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
        if self._row_count_cache is None and self._metadata is not None:
            try:
                row = self._fetchone(self._conn.raw_sql(f"SELECT COUNT(*) FROM {self._qualified_table_sql()}"))  # type: ignore[union-attr]
                self._row_count_cache = int(row[0] or 0) if row else 0
                return self._row_count_cache
            except Exception:
                pass
        return super().row_count()

    def _fetch_preview(self, limit: int = 10) -> list[dict[str, Any]]:
        if self._metadata is not None and self._metadata.columns is not None:
            try:
                raw_rows = self._fetchall(
                    self._conn.raw_sql(f"SELECT * FROM {self._qualified_table_sql()} LIMIT {int(limit)}")  # type: ignore[union-attr]
                )
                col_names = [col["name"] for col in self._metadata.columns]
                rows: list[dict[str, Any]] = []
                for raw in raw_rows:
                    row_dict: dict[str, Any] = {}
                    for i, name in enumerate(col_names):
                        val = raw[i] if i < len(raw) else None
                        if val is not None and not isinstance(val, (str, int, float, bool, list, dict)):
                            row_dict[name] = str(val)
                        else:
                            row_dict[name] = val
                    rows.append(self._prepare_preview_row(row_dict))
                return rows
            except Exception:
                pass
        return super()._fetch_preview(limit)

    def _fetch_column_descriptions(self) -> dict[str, str]:
        query = (
            "SELECT column_name, comment FROM duckdb_columns() "
            f"WHERE schema_name = {sql_string_literal(self._schema)} "
            f"AND table_name = {sql_string_literal(self._table_name)}"
        )
        rows = self._fetchall(self._conn.raw_sql(query))  # type: ignore[union-attr]
        return {row[0]: str(row[1]) for row in rows if row[1] is not None}

    def _cast_complex_to_string(self, col_sql: str) -> str:
        return f"CAST({col_sql} AS VARCHAR)"


def _fetch_duckdb_schema_metadata(
    conn: BaseBackend,
    schema: str,
    table_names: list[str],
) -> dict[str, TableSyncMetadata]:
    """Fetch table comments and columns for a DuckDB schema in 2 bulk catalog queries."""
    schema_lit = sql_string_literal(schema)
    descriptions: dict[str, str | None] = {}
    columns_map: dict[str, list[dict[str, Any]]] = {}

    for batch in chunked(sorted(table_names), METADATA_IN_CLAUSE_BATCH_SIZE):
        values = ", ".join(sql_string_literal(t) for t in batch)
        try:
            table_query = (
                "SELECT table_name, comment FROM duckdb_tables() "
                f"WHERE {CURRENT_DATABASE_FILTER} AND schema_name = {schema_lit} AND table_name IN ({values}) "
                "UNION ALL "
                "SELECT view_name, comment FROM duckdb_views() "
                f"WHERE {CURRENT_DATABASE_FILTER} AND schema_name = {schema_lit} AND view_name IN ({values})"
            )
            for row in conn.raw_sql(table_query).fetchall():  # type: ignore[union-attr]
                table_name = str(row[0])
                descriptions[table_name] = str(row[1]).strip() or None if row[1] is not None else None
        except Exception:
            logger.debug("Failed to bulk-fetch DuckDB table comments for schema %s", schema)
            return {}

        try:
            col_query = (
                "SELECT table_name, column_name, data_type, is_nullable, comment "
                "FROM duckdb_columns() "
                f"WHERE {CURRENT_DATABASE_FILTER} AND schema_name = {schema_lit} AND table_name IN ({values}) "
                "ORDER BY table_name, column_index"
            )
            for row in conn.raw_sql(col_query).fetchall():  # type: ignore[union-attr]
                table_name = str(row[0])
                col_name = str(row[1])
                raw_type = str(row[2])
                nullable = bool(row[3])
                col_desc = str(row[4]).strip() or None if row[4] is not None else None
                columns_map.setdefault(table_name, []).append(
                    {
                        "name": col_name,
                        "type": format_ibis_type("DuckDBType", raw_type, nullable=nullable),
                        "nullable": nullable,
                        "description": col_desc,
                    }
                )
        except Exception:
            logger.debug("Failed to bulk-fetch DuckDB column metadata for schema %s", schema)
            return {}

    result: dict[str, TableSyncMetadata] = {}
    for table_name in table_names:
        if table_name in columns_map:
            result[table_name] = TableSyncMetadata(
                columns=columns_map[table_name],
                description=descriptions.get(table_name),
            )
    return result


class DuckDBConfig(DatabaseConfig):
    """DuckDB-specific configuration."""

    type: Literal["duckdb"] = "duckdb"
    path: str = Field(description="Path to the DuckDB database file", default=":memory:")

    _schema_metadata: dict[str, dict[str, TableSyncMetadata]] = PrivateAttr(default_factory=dict)

    @classmethod
    def promptConfig(cls) -> "DuckDBConfig":
        """Interactively prompt the user for DuckDB configuration."""
        name = ask_text("Connection name:", default="duckdb-local") or "duckdb-local"
        path = ask_text("Path to database file:", default=":memory:") or ":memory:"

        return DuckDBConfig(name=name, path=path)

    @staticmethod
    def _is_motherduck_path(path: str) -> bool:
        """True when *path* targets MotherDuck (`md:` / `motherduck:`)."""
        normalized = path.strip().lower()
        return normalized.startswith("md:") or normalized.startswith("motherduck:")

    def connect(self) -> BaseBackend:
        """Create an Ibis DuckDB connection with external file/network access disabled.

        MotherDuck paths (`md:` / `motherduck:`) keep external access enabled so the
        remote service can be reached. Prefer ``type: motherduck`` for new configs.
        """
        from nao_core.deps import require_database_backend

        require_database_backend("duckdb")
        import ibis

        from .duckdb_shared_connection import connect_shared, lock_down

        if self._is_motherduck_path(self.path):
            return ibis.duckdb.connect(database=self.path, read_only=False)
        if self.path == ":memory:":
            conn = ibis.duckdb.connect(database=self.path, read_only=False)
            lock_down(conn)
            return conn
        return connect_shared(self._resolve_project_relative_path(self.path))

    def get_database_name(self) -> str:
        """Get the database name for DuckDB."""
        if self.path == ":memory:":
            return "memory"
        if self._is_motherduck_path(self.path):
            # md:my_db or md:my_db?motherduck_token=...
            remainder = self.path.split(":", 1)[1]
            db_part = remainder.split("?", 1)[0].strip()
            return db_part or "motherduck"
        return Path(self.path).stem

    def check_connection(self) -> tuple[bool, str]:
        """Test connectivity to DuckDB."""
        conn = None
        try:
            conn = self.connect()
            tables = conn.list_tables()
            return True, f"Connected successfully ({len(tables)} tables found)"
        except Exception as e:
            return False, str(e)
        finally:
            if conn is not None:
                conn.disconnect()

    def prepare_sync_metadata(
        self,
        conn: BaseBackend,
        schema_tables: dict[str, list[str]],
        pool: Executor | None = None,
    ) -> None:
        self._schema_metadata = preload_schema_metadata(
            schema_tables,
            None,
            lambda schema, tables: _fetch_duckdb_schema_metadata(conn, schema, tables),
        )

    def clear_sync_metadata(self) -> None:
        self._schema_metadata = {}

    def create_context(self, conn: BaseBackend, schema: str, table_name: str) -> DuckDBDatabaseContext:
        metadata = self._schema_metadata.get(schema, {}).get(table_name)
        return DuckDBDatabaseContext(conn, schema, table_name, metadata=metadata)
