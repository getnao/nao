from __future__ import annotations

from contextlib import closing
from typing import TYPE_CHECKING, Any, Literal

from pydantic import Field, model_validator

from nao_core.config.exceptions import InitError
from nao_core.ui import ask_text

from .base import DatabaseConfig
from .context import DatabaseContext

if TYPE_CHECKING:
    from ibis import BaseBackend


class OracleDatabaseContext(DatabaseContext):
    def _fetch_preview(self, limit: int = 10) -> list[dict[str, Any]]:
        columns = [col["name"] for col in self.columns()]
        if not columns:
            return []
        df = self.table.select(*columns).limit(limit).execute()
        rows = []
        for _, row in df.iterrows():
            row_dict = row.to_dict()
            for key, val in row_dict.items():
                if val is not None and not isinstance(val, (str, int, float, bool, list, dict)):
                    row_dict[key] = str(val)
            rows.append(self._prepare_preview_row(row_dict))
        return rows

    def _quote(self, name: str) -> str:
        return _quote_identifier(name)

    def _cast_float(self, expr: str) -> str:
        return f"CAST({expr} AS BINARY_DOUBLE)"

    def _build_top_values_query(self, col: dict) -> str:
        col_sql = self._quote(col["name"])
        return (
            f"SELECT {col_sql} AS value, COUNT(*) AS cnt FROM {self._qualified_table_sql()} "
            f"GROUP BY {col_sql} ORDER BY cnt DESC, {col_sql} ASC FETCH FIRST 10 ROWS ONLY"
        )


class OracleCompatibleMetadataContext(OracleDatabaseContext):
    """Read column metadata using SQL compatible with Oracle before 23c."""

    def columns(self) -> list[dict[str, Any]]:
        if self._columns_cache is None:
            from ibis.backends.oracle import metadata_row_to_type

            sql = (
                "SELECT column_name, data_type, data_precision, data_scale, nullable "
                "FROM all_tab_columns WHERE table_name = :table_name AND owner = :owner ORDER BY column_id"
            )
            with closing(self._conn.raw_sql(sql, table_name=self._table_name, owner=self._schema)) as cursor:  # type: ignore[union-attr]
                rows = cursor.fetchall()
            if not rows:
                raise ValueError("Oracle object metadata is unavailable")
            columns = []
            types = {}
            for name, type_string, precision, scale, nullable in rows:
                if nullable not in ("Y", "N"):
                    raise ValueError("Invalid Oracle column nullability")
                dtype = metadata_row_to_type(
                    type_mapper=self._conn.compiler.type_mapper,  # type: ignore[union-attr]
                    type_string=type_string,
                    precision=precision,
                    scale=scale,
                    nullable=nullable == "Y",
                )
                raw = str(dtype)
                types[name] = dtype
                columns.append(
                    {
                        "name": name,
                        "type": raw[1:] + " NOT NULL" if raw.startswith("!") else raw,
                        "nullable": dtype.nullable,
                        "description": None,
                    }
                )
            from ibis import schema as ibis_schema

            self._oracle_table_schema = ibis_schema(types)
            self._columns_cache = columns
        return self._filter_excluded_columns(self._columns_cache)

    @property
    def table(self):
        if self._table_ref is None:
            from ibis.expr import operations as ops

            if self._columns_cache is None:
                self.columns()
            self._table_ref = ops.DatabaseTable(
                self._table_name,
                schema=self._oracle_table_schema,
                source=self._conn,
                namespace=ops.Namespace(database=self._schema),
            ).to_expr()
        return self._table_ref


class OracleConfig(DatabaseConfig):
    """Oracle connection using a service name or a DSN."""

    type: Literal["oracle"] = "oracle"
    name: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$", description="Stable connection name")
    host: str | None = Field(default=None, description="Oracle host (required with service_name)")
    port: int = Field(default=1521, ge=1, le=65535, description="Oracle listener port")
    service_name: str | None = Field(default=None, description="Oracle service name")
    dsn: str | None = Field(default=None, description="Oracle DSN; do not embed credentials")
    user: str = Field(min_length=1, description="Username")
    password: str = Field(description="Password")
    schema_name: str | None = Field(default=None, description="Schema to sync (defaults to the upper-case username)")
    all_schemas: bool = Field(
        default=False,
        description="Discover all schemas containing tables or views accessible to the Oracle account.",
    )

    @model_validator(mode="after")
    def validate_connection(self) -> OracleConfig:
        if self.all_schemas and self.schema_name:
            raise ValueError("all_schemas cannot be combined with schema_name")
        if self.dsn:
            if self.host or self.service_name:
                raise ValueError("dsn cannot be combined with host or service_name")
        elif not self.host or not self.service_name:
            raise ValueError("host and service_name are required when dsn is not provided")
        return self

    @classmethod
    def promptConfig(cls) -> OracleConfig:
        name = ask_text("Connection name:", default="oracle-prod") or "oracle-prod"
        host = ask_text("Host:", default="localhost") or "localhost"
        port = ask_text("Port:", default="1521") or "1521"
        if not port.isdigit() or not 1 <= int(port) <= 65535:
            raise InitError("Port must be an integer between 1 and 65535.")
        service_name = ask_text("Service name:", required_field=True)
        user = ask_text("Username:", required_field=True)
        password = ask_text("Password:", password=True) or ""
        schema_name = ask_text("Schema (defaults to the username):") or None
        return cls(
            name=name,
            host=host,
            port=int(port),
            service_name=service_name,
            user=user or "",
            password=password,
            schema_name=schema_name,
        )

    def connect(self) -> BaseBackend:
        conn = self._open_connection()
        if self.schema_name:
            self._use_schema(conn, self.schema_name)
        return conn

    def get_database_name(self) -> str:
        return self.name

    def get_default_schema(self) -> str:
        return self.schema_name or self.user.upper()

    def get_schemas(self, conn: BaseBackend) -> list[str]:
        if self.all_schemas:
            sql = "SELECT owner FROM all_tables UNION SELECT owner FROM all_views ORDER BY owner"
            with closing(conn.raw_sql(sql)) as cursor:  # type: ignore[union-attr]
                return [row[0] for row in cursor.fetchall()]
        return [self.get_default_schema()]

    def create_context(self, conn: BaseBackend, schema: str, table_name: str) -> OracleDatabaseContext:
        if self.all_schemas:
            return OracleCompatibleMetadataContext(
                conn, schema, table_name, self.exclude_columns, self.preview_max_value_length
            )
        return OracleDatabaseContext(conn, schema, table_name, self.exclude_columns, self.preview_max_value_length)

    def check_connection(self) -> tuple[bool, str]:
        try:
            conn = self.connect()
            try:
                schemas = self.get_schemas(conn)
                tables = conn.list_tables(database=schemas[0]) if schemas else []
            finally:
                conn.disconnect()
            return True, f"Connected successfully ({len(tables)} tables found)"
        except Exception:
            return False, "Oracle connection or schema check failed."

    def _open_connection(self) -> BaseBackend:
        from nao_core.deps import require_database_backend

        require_database_backend("oracle")
        import ibis

        if self.dsn:
            return ibis.oracle.connect(user=self.user, password=self.password, dsn=self.dsn)
        return ibis.oracle.connect(
            user=self.user, password=self.password, host=self.host, port=self.port, service_name=self.service_name
        )

    def _use_schema(self, conn: BaseBackend, schema: str) -> None:
        try:
            conn.raw_sql(f"ALTER SESSION SET CURRENT_SCHEMA = {_quote_identifier(schema)}").close()  # type: ignore[union-attr]
        except Exception:
            conn.disconnect()
            raise


def _quote_identifier(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'
