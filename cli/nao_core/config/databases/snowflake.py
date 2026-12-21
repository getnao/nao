from __future__ import annotations

import logging
import os
import re
from enum import Enum
from typing import TYPE_CHECKING, Any, Literal

from pydantic import Field, PrivateAttr

from nao_core.config.exceptions import InitError
from nao_core.ui import UI, ask_confirm, ask_text

if TYPE_CHECKING:
    from concurrent.futures import Executor

    import pandas as pd
    from ibis import BaseBackend

from .base import DatabaseConfig, TabularResult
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


class SnowflakeAuthMode(str, Enum):
    CREDENTIALS = "credentials"
    EXTERNAL_OAUTH = "external_oauth"


class SnowflakeDatabaseContext(DatabaseContext):
    """Snowflake context with clustering key, description discovery, and bulk metadata support."""

    def __init__(
        self,
        conn: BaseBackend,
        schema: str,
        table_name: str,
        metadata: TableSyncMetadata | None = None,
    ):
        super().__init__(conn, schema, table_name)
        self._metadata = metadata

    def _fetch_partition_columns(self) -> list[str]:
        return []

    def _fetch_clustering_columns(self) -> list[str]:
        if self._metadata is not None and self._metadata.clustering_columns is not None:
            return list(self._metadata.clustering_columns)
        try:
            return _get_snowflake_clustering_columns(self._conn, self._schema, self._table_name)
        except Exception:
            logger.debug("Failed to fetch clustering keys for %s.%s", self._schema, self._table_name)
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

    def row_count(self) -> int:
        if self._row_count_cache is None and self._metadata is not None and self._metadata.row_count is not None:
            self._row_count_cache = self._metadata.row_count
        return super().row_count()

    def _fetch_column_descriptions(self) -> dict[str, str]:
        query = f"""
            SELECT COLUMN_NAME, COMMENT FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = {sql_string_literal(self._schema, escape_backslashes=True)}
              AND TABLE_NAME = {sql_string_literal(self._table_name, escape_backslashes=True)}
              AND COMMENT IS NOT NULL AND COMMENT != ''
        """
        rows = self._conn.raw_sql(query).fetchall()  # type: ignore[union-attr]
        return {row[0]: str(row[1]) for row in rows if row[1]}

    def _cast_float(self, expr: str) -> str:
        return f"{expr}::FLOAT"

    def _cast_complex_to_string(self, col_sql: str) -> str:
        return f"TO_JSON({col_sql})::VARCHAR"

    def _partition_filter(self) -> str:
        cols = self.clustering_columns()
        if cols:
            return f'"{cols[0]}" >= DATEADD(day, -30, CURRENT_DATE())'
        return ""


def _format_snowflake_type(raw_type: str, precision: Any, scale: Any, *, nullable: bool) -> str:
    type_spec = raw_type
    if raw_type.upper() == "NUMBER" and precision is not None and scale is not None:
        type_spec = f"NUMBER({int(precision)}, {int(scale)})"
    return format_ibis_type("SnowflakeType", type_spec, nullable=nullable)


def _fetch_snowflake_schema_metadata(
    conn: BaseBackend,
    schema: str,
    table_names: list[str],
) -> dict[str, TableSyncMetadata]:
    """Fetch table comments, clustering keys, row counts, and columns per Snowflake schema."""
    schema_lit = sql_string_literal(schema, escape_backslashes=True)
    descriptions: dict[str, str | None] = {}
    clustering_map: dict[str, list[str]] = {}
    row_counts: dict[str, int | None] = {}
    columns_map: dict[str, list[dict[str, Any]]] = {}

    for batch in chunked(sorted(table_names), METADATA_IN_CLAUSE_BATCH_SIZE):
        values = ", ".join(sql_string_literal(t, escape_backslashes=True) for t in batch)
        try:
            table_query = f"""
                SELECT TABLE_NAME, COMMENT, CLUSTERING_KEY, ROW_COUNT
                FROM INFORMATION_SCHEMA.TABLES
                WHERE TABLE_SCHEMA = {schema_lit}
                  AND TABLE_NAME IN ({values})
            """
            for row in conn.raw_sql(table_query).fetchall():  # type: ignore[union-attr]
                table_name = str(row[0])
                descriptions[table_name] = str(row[1]).strip() or None if row[1] else None
                clustering_map[table_name] = _parse_clustering_key(str(row[2])) if row[2] else []
                row_counts[table_name] = int(row[3]) if row[3] is not None else None
        except Exception:
            logger.debug("Failed to bulk-fetch Snowflake table metadata for schema %s", schema)
            return {}

        try:
            col_query = f"""
                SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, IS_NULLABLE, NUMERIC_PRECISION, NUMERIC_SCALE, COMMENT
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = {schema_lit}
                  AND TABLE_NAME IN ({values})
                ORDER BY TABLE_NAME, ORDINAL_POSITION
            """
            for row in conn.raw_sql(col_query).fetchall():  # type: ignore[union-attr]
                table_name = str(row[0])
                col_name = str(row[1])
                raw_type = str(row[2])
                nullable = str(row[3]).upper() == "YES"
                col_desc = str(row[6]).strip() or None if row[6] else None
                columns_map.setdefault(table_name, []).append(
                    {
                        "name": col_name,
                        "type": _format_snowflake_type(raw_type, row[4], row[5], nullable=nullable),
                        "nullable": nullable,
                        "description": col_desc,
                    }
                )
        except Exception:
            logger.debug("Failed to bulk-fetch Snowflake column metadata for schema %s", schema)
            return {}

    result: dict[str, TableSyncMetadata] = {}
    for table_name in table_names:
        if table_name in columns_map:
            result[table_name] = TableSyncMetadata(
                columns=columns_map[table_name],
                description=descriptions.get(table_name),
                row_count=row_counts.get(table_name),
                clustering_columns=clustering_map.get(table_name, []),
            )
    return result


def _get_snowflake_clustering_columns(conn: BaseBackend, schema: str, table: str) -> list[str]:
    query = f"""
        SELECT clustering_key
        FROM information_schema.tables
        WHERE table_schema = '{schema}' AND table_name = '{table}'
    """
    result = conn.raw_sql(query).fetchone()  # type: ignore[union-attr]
    if not result or not result[0]:
        return []
    return _parse_clustering_key(result[0])


def _parse_clustering_key(clustering_key: str) -> list[str]:
    """Parse Snowflake clustering key string like 'LINEAR(col1, col2)' into column names."""
    match = re.search(r"\((.+)\)", clustering_key)
    if not match:
        return []
    return [col.strip().strip('"') for col in match.group(1).split(",")]


def _ask_auth_mode() -> SnowflakeAuthMode:
    run_as_user = ask_confirm(
        "Run chat queries as the signed-in user (Snowflake External OAuth, e.g. Okta)?",
        default=False,
    )
    return SnowflakeAuthMode.EXTERNAL_OAUTH if run_as_user else SnowflakeAuthMode.CREDENTIALS


def _resolve_private_key(path: str | None, inline: str | None) -> bytes | None:
    """Return raw PEM bytes from a file path or an inline string, or None."""
    if path and inline:
        raise InitError("Specify either private_key_path or private_key, not both")
    if path:
        with open(path, "rb") as f:
            return f.read()
    if inline:
        return inline.encode()
    return None


class SnowflakeConfig(DatabaseConfig):
    """Snowflake-specific configuration."""

    type: Literal["snowflake"] = "snowflake"
    username: str = Field(description="Snowflake username")
    account_id: str = Field(description="Snowflake account identifier (e.g., 'xy12345.us-east-1')")
    password: str | None = Field(default=None, description="Snowflake password")
    role: str | None = Field(
        default=None,
        description="Snowflake role to use (optional)",
    )
    database: str = Field(description="Snowflake database")
    schema_name: str | None = Field(
        default=None,
        description="Snowflake schema (optional)",
    )
    warehouse: str | None = Field(default=None, description="Snowflake warehouse to use (optional)")
    private_key_path: str | None = Field(
        default=None,
        description="Path to private key file for key-pair authentication",
    )
    private_key: str | None = Field(
        default=None,
        description="PEM-encoded private key string for key-pair authentication (alternative to private_key_path)",
    )
    passphrase: str | None = Field(
        default=None,
        description="Passphrase for the private key if it is encrypted",
    )
    token: str | None = Field(
        default=None,
        description="Programmatic Access Token (PAT) value — use with authenticator='programmatic_access_token'",
    )
    authenticator: (
        Literal["externalbrowser", "username_password_mfa", "jwt_token", "oauth", "programmatic_access_token"] | None
    ) = Field(
        default=None,
        description="Authentication method (e.g., 'externalbrowser' for SSO, 'programmatic_access_token' for PAT)",
    )
    auth_mode: SnowflakeAuthMode = Field(
        default=SnowflakeAuthMode.CREDENTIALS,
        description=(
            "'credentials' runs every query with the configured account. 'external_oauth' runs chat queries "
            "as the signed-in user with the access token of their identity provider (Snowflake External OAuth, "
            "e.g. Okta or Microsoft Entra ID); the configured account then only serves nao sync and SQL validation."
        ),
    )

    _schema_metadata: dict[str, dict[str, TableSyncMetadata]] = PrivateAttr(default_factory=dict)

    @classmethod
    def promptConfig(cls) -> "SnowflakeConfig":
        """Interactively prompt the user for Snowflake configuration."""
        name = ask_text("Connection name:", default="snowflake-prod") or "snowflake-prod"
        username = ask_text("Snowflake username:", required_field=True)
        account_id = ask_text("Account identifier (e.g., xy12345.us-east-1):", required_field=True)
        role = ask_text("Role (optional):")
        database = ask_text("Snowflake database:", required_field=True)
        warehouse = ask_text("Warehouse (optional):")
        schema = ask_text("Default schema (optional):")

        use_sso = ask_confirm("Use SSO (external browser) for authentication?", default=False)
        use_pat = False if use_sso else ask_confirm("Use Programmatic Access Token (PAT)?", default=False)
        key_pair_auth = False if (use_sso or use_pat) else ask_confirm("Use key-pair authentication?", default=False)

        if use_sso:
            authenticator = "externalbrowser"
        elif use_pat:
            authenticator = "programmatic_access_token"
        else:
            authenticator = None

        private_key_path = None
        private_key = None
        passphrase = None
        password = None
        token = None

        if use_pat:
            token = ask_text("Programmatic Access Token:", password=True, required_field=True)
            if not token:
                raise InitError("Token cannot be empty.")
        elif key_pair_auth:
            use_inline = ask_confirm("Paste the private key directly (instead of a file path)?", default=False)
            if use_inline:
                private_key = ask_text("PEM-encoded private key (paste full key):", password=True, required_field=True)
            else:
                private_key_path = ask_text("Path to private key file:", required_field=True)
                if not private_key_path or not os.path.isfile(private_key_path):
                    raise InitError(f"Private key file not found: {private_key_path}")
            passphrase = ask_text("Private key passphrase (optional):", password=True)
        elif not use_sso:
            password = ask_text("Snowflake password:", password=True, required_field=True)
            if not password:
                raise InitError("Snowflake password cannot be empty.")

        return SnowflakeConfig(
            name=name,
            username=username or "",
            password=password,
            account_id=account_id or "",
            role=role,
            database=database or "",
            warehouse=warehouse,
            schema_name=schema,
            private_key_path=private_key_path,
            private_key=private_key,
            passphrase=passphrase,
            token=token,
            authenticator=authenticator,
            auth_mode=_ask_auth_mode(),
        )

    def connect(self) -> BaseBackend:
        """Create an Ibis Snowflake connection."""
        from nao_core.deps import require_database_backend

        require_database_backend("snowflake")
        import ibis
        from cryptography.hazmat.backends import default_backend
        from cryptography.hazmat.primitives import serialization

        kwargs: dict = {"user": self.username}
        kwargs["account"] = self.account_id

        if self.role:
            kwargs["role"] = self.role

        if self.database:
            kwargs["database"] = self.database

        if self.warehouse:
            kwargs["warehouse"] = self.warehouse

        if self.authenticator:
            kwargs["authenticator"] = self.authenticator
            UI.info(f"[yellow]Using authenticator: {self.authenticator}[/yellow]")

        if self.token:
            kwargs["token"] = self.token

        resolved_key_path = (
            self._resolve_project_relative_path(self.private_key_path) if self.private_key_path else None
        )
        pem_data = _resolve_private_key(resolved_key_path, self.private_key)
        if pem_data is not None:
            private_key = serialization.load_pem_private_key(
                pem_data,
                password=self.passphrase.encode() if self.passphrase else None,
                backend=default_backend(),
            )
            kwargs["private_key"] = private_key.private_bytes(
                encoding=serialization.Encoding.DER,
                format=serialization.PrivateFormat.PKCS8,
                encryption_algorithm=serialization.NoEncryption(),
            )
        elif self.password:
            kwargs["password"] = self.password

        return ibis.snowflake.connect(**kwargs, create_object_udfs=False)

    def requires_user_access_token(self) -> bool:
        return self.auth_mode == SnowflakeAuthMode.EXTERNAL_OAUTH

    def execute_sql(self, sql: str, conn: BaseBackend | None = None) -> pd.DataFrame:
        """Execute SQL with the configured account, which external_oauth reserves for sync and validation."""
        if self.requires_user_access_token():
            raise RuntimeError(
                "execute_sql is not allowed when auth_mode='external_oauth'. "
                "Use execute_sql_with_token() with the end user's access token instead."
            )
        return super().execute_sql(sql, conn=conn)

    def execute_sql_tabular(self, sql: str, conn: BaseBackend | None = None) -> TabularResult | pd.DataFrame:
        if self.requires_user_access_token():
            raise RuntimeError(
                "execute_sql is not allowed when auth_mode='external_oauth'. "
                "Use execute_sql_with_token() with the end user's access token instead."
            )
        return super().execute_sql_tabular(sql, conn=conn)

    def execute_sql_with_token(self, sql: str, access_token: str) -> pd.DataFrame:
        """Execute SQL as the Snowflake user mapped from an External OAuth access token."""
        conn = self._connect_with_token(access_token)
        try:
            return super().execute_sql(sql, conn=conn)
        finally:
            conn.disconnect()

    def _connect_with_token(self, access_token: str) -> BaseBackend:
        from nao_core.deps import require_database_backend

        require_database_backend("snowflake")
        import ibis

        kwargs: dict = {
            "account": self.account_id,
            "database": self.database,
            "authenticator": "oauth",
            "token": access_token,
        }
        if self.role:
            kwargs["role"] = self.role
        if self.warehouse:
            kwargs["warehouse"] = self.warehouse
        return ibis.snowflake.connect(**kwargs, create_object_udfs=False)

    def get_database_name(self) -> str:
        """Get the database name for Snowflake."""
        return self.database

    def matches_pattern(self, schema: str, table: str) -> bool:
        """Check if a schema.table matches the include/exclude patterns.

        Snowflake identifier matching is case-insensitive.
        """
        from fnmatch import fnmatch

        full_name = f"{schema}.{table}"
        full_name_lower = full_name.lower()

        # If include patterns exist, table must match at least one
        if self.include:
            included = any(fnmatch(full_name_lower, pattern.lower()) for pattern in self.include)
            if not included:
                return False

        # If exclude patterns exist, table must not match any
        if self.exclude:
            excluded = any(fnmatch(full_name_lower, pattern.lower()) for pattern in self.exclude)
            if excluded:
                return False

        return True

    def _schema_matches(self, schema: str) -> bool:
        """Check if a schema could have any matching tables based on include/exclude patterns."""
        from fnmatch import fnmatch

        schema_lower = schema.lower()

        if self.include:
            included = any(fnmatch(schema_lower, p.split(".")[0].lower()) for p in self.include)
            if not included:
                return False

        if self.exclude:
            excluded = any(fnmatch(schema_lower, p.split(".")[0].lower()) for p in self.exclude if p.endswith(".*"))
            if excluded:
                return False

        return True

    def get_schemas(self, conn: BaseBackend) -> list[str]:
        if self.schema_name:
            return [self.schema_name.upper()]
        list_databases = getattr(conn, "list_databases", None)
        schemas = list_databases() if list_databases else []
        schemas = [s for s in schemas if s != "INFORMATION_SCHEMA"]
        return [s for s in schemas if self._schema_matches(s)]

    def signs_in_interactively(self) -> bool:
        return self.authenticator in ("externalbrowser", "username_password_mfa")

    def prepare_sync_metadata(
        self,
        conn: BaseBackend,
        schema_tables: dict[str, list[str]],
        pool: Executor | None = None,
    ) -> None:
        self._schema_metadata = preload_schema_metadata(
            schema_tables,
            None,
            lambda schema, tables: _fetch_snowflake_schema_metadata(conn, schema, tables),
        )

    def clear_sync_metadata(self) -> None:
        self._schema_metadata = {}

    def create_context(self, conn: BaseBackend, schema: str, table_name: str) -> SnowflakeDatabaseContext:
        metadata = self._schema_metadata.get(schema, {}).get(table_name)
        return SnowflakeDatabaseContext(conn, schema, table_name, metadata=metadata)

    def get_semantic_views(self, conn: BaseBackend, schema: str) -> list[dict[str, str]]:
        """Fetch semantic views from a Snowflake schema."""
        try:
            query = f"""
                SELECT NAME, COMMENT
                FROM INFORMATION_SCHEMA.SEMANTIC_VIEWS
                WHERE "SCHEMA" = '{schema}'
                ORDER BY NAME
            """
            rows = conn.raw_sql(query).fetchall()  # type: ignore[union-attr]
            results = []
            for name, comment in rows:
                try:
                    ddl_row = conn.raw_sql(f"SELECT GET_DDL('SEMANTIC VIEW', '{schema}.{name}')").fetchone()  # type: ignore[union-attr]
                    definition = str(ddl_row[0]) if ddl_row and ddl_row[0] else ""
                except Exception:
                    definition = ""
                results.append({"name": name, "comment": str(comment) if comment else "", "definition": definition})
            return results
        except Exception:
            logger.debug("Failed to fetch semantic views for schema %s (feature may not be available)", schema)
            return []

    def _default_query_history_sql(self, days: int) -> str | None:
        return (
            f"SELECT query_text AS query_text "
            f"FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY "
            f"WHERE start_time >= DATEADD(day, -{days}, CURRENT_TIMESTAMP()) "
            f"AND execution_status = 'SUCCESS' "
            f"AND query_type = 'SELECT' "
            f"ORDER BY start_time DESC "
            f"LIMIT 10000"
        )

    def check_connection(self) -> tuple[bool, str]:
        """Test connectivity to Snowflake."""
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
