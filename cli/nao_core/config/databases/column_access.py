from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol

import sqlglot
from sqlglot import exp
from sqlglot.errors import OptimizeError, ParseError, SchemaError
from sqlglot.optimizer.qualify import qualify
from sqlglot.optimizer.scope import traverse_scope

from nao_core.commands.sync.cleanup import get_database_folder_names
from nao_core.config.databases.column_access_analysis import (
    ColumnAccessError,
    TableInfos,
    _blocked,
    _ColumnAccessAnalyzer,
    _table_key,
    _TableInfo,
)
from nao_core.config.databases.column_catalog import column_catalog_path, load_column_catalog
from nao_core.config.databases.query_guard import assert_no_unvalidated_data_functions


class _DatabaseConfigLike(Protocol):
    type: str
    exclude_columns: list[str]

    def get_database_name(self) -> str: ...

    def get_catalog_names(self) -> list[str]: ...

    def column_matches_pattern(self, schema: str, table: str, column: str) -> bool: ...


_SQLGLOT_DIALECTS = {
    "athena": "athena",
    "bigquery": "bigquery",
    "clickhouse": "clickhouse",
    "duckdb": "duckdb",
    "databricks": "databricks",
    "fabric": "tsql",
    "snowflake": "snowflake",
    "mssql": "tsql",
    "motherduck": "duckdb",
    "ducklake": "duckdb",
    "mysql": "mysql",
    "oracle": "oracle",
    "postgres": "postgres",
    "redshift": "redshift",
    "starrocks": "mysql",
    "trino": "trino",
}

_STAR_EXCLUSION_KEYWORDS = {
    "bigquery": "EXCEPT",
    "clickhouse": "EXCEPT",
    "databricks": "EXCEPT",
    "duckdb": "EXCLUDE",
    "ducklake": "EXCLUDE",
    "motherduck": "EXCLUDE",
    "redshift": "EXCLUDE",
    "snowflake": "EXCLUDE",
    "starrocks": "EXCLUDE",
}


def validate_column_access(
    sql: str,
    db_config: _DatabaseConfigLike,
    project_path: Path,
    database_folder: str | None = None,
    column_security_policies: dict[tuple[str, str], dict[str, Any]] | None = None,
    enforce_static_exclusions: bool = True,
) -> str:
    if (not enforce_static_exclusions or not db_config.exclude_columns) and not column_security_policies:
        return sql

    dialect = _SQLGLOT_DIALECTS.get(db_config.type)
    if dialect is None:
        raise _blocked(f"the database dialect '{db_config.type}' is not supported")

    expression = _parse_query(sql, dialect)
    if not any(expression.find_all(exp.Table)):
        return sql

    try:
        table_infos = _load_table_infos(expression, project_path, db_config, database_folder)
        _assert_unqualified_tables_cover_protected_sources(table_infos, column_security_policies or {})
        _assert_no_blocked_tables(table_infos, column_security_policies or {})
        _assert_restricted_tables_have_catalog_columns(table_infos, column_security_policies or {})
        qualified = _qualify_query(expression, dialect, table_infos)
        analyzer = _ColumnAccessAnalyzer(
            qualified,
            table_infos,
            db_config,
            _denied_columns(column_security_policies or {}),
            enforce_static_exclusions,
        )
        analyzer.validate_star_locations()
        excluded_references = analyzer.find_explicit_excluded_references()
        if excluded_references:
            names = ", ".join(sorted(origin.qualified_name for origin in excluded_references))
            raise ColumnAccessError(
                f"Query blocked because it explicitly references excluded column(s): {names}. "
                "Remove those column references and try again."
            )

        excluded_star_references = analyzer.find_excluded_star_references()
        if excluded_star_references:
            names = ", ".join(sorted(origin.qualified_name for origin in excluded_star_references))
            column_names = sorted({origin.column for origin in excluded_star_references})
            advice = _star_exclusion_advice(db_config.type, column_names)
            raise ColumnAccessError(
                f"Query blocked because SELECT * would include excluded column(s): {names}. {advice}"
            )
        return sql
    except ColumnAccessError:
        raise
    except Exception as error:
        raise _blocked(str(error)) from error


def _assert_unqualified_tables_cover_protected_sources(
    table_infos: TableInfos,
    policies: dict[tuple[str, str], dict[str, Any]],
) -> None:
    for (requested_catalog, requested_schema, requested_table), infos in table_infos.items():
        if requested_catalog or requested_schema:
            continue
        resolved_schemas = {info.schema.casefold() for info in infos}
        for policy_schema, policy_table in policies:
            if policy_table.casefold() == requested_table and policy_schema.casefold() not in resolved_schemas:
                raise _blocked(
                    f"column metadata is unavailable for policy-protected table '{policy_schema}.{policy_table}'"
                )


def _assert_no_blocked_tables(
    table_infos: TableInfos,
    policies: dict[tuple[str, str], dict[str, Any]],
) -> None:
    for infos in table_infos.values():
        for info in infos:
            policy = _lookup_column_security_policy(policies, info.schema, info.table)
            if policy is not None and policy.get("access") == "blocked":
                reason = policy.get("reason")
                raise ColumnAccessError(
                    str(reason) if reason else f"Query blocked because access to {info.schema}.{info.table} is blocked."
                )


def _assert_restricted_tables_have_catalog_columns(
    table_infos: TableInfos,
    policies: dict[tuple[str, str], dict[str, Any]],
) -> None:
    for infos in table_infos.values():
        for info in infos:
            policy = _lookup_column_security_policy(policies, info.schema, info.table)
            if policy is None or policy.get("access") != "restricted":
                continue
            catalog_columns = {column.casefold() for column in info.columns}
            denied_columns = {column.casefold() for column in policy.get("denied_columns", [])}
            if not info.columns or not denied_columns.issubset(catalog_columns):
                raise _blocked(
                    f"column metadata is unavailable for policy-protected table '{info.schema}.{info.table}'"
                )


def _denied_columns(
    policies: dict[tuple[str, str], dict[str, Any]],
) -> dict[tuple[str, str], set[str]]:
    return {
        identity: set(policy.get("denied_columns", []))
        for identity, policy in policies.items()
        if policy.get("access") == "restricted"
    }


def _lookup_column_security_policy(
    policies: dict[tuple[str, str], dict[str, Any]],
    schema: str,
    table: str,
) -> dict[str, Any] | None:
    matches = [
        policy
        for (policy_schema, policy_table), policy in policies.items()
        if (not schema or policy_schema.casefold() == schema.casefold()) and policy_table.casefold() == table.casefold()
    ]
    if len(matches) > 1:
        raise _blocked(f"multiple column-security policies match '{schema}.{table}' case-insensitively")
    return matches[0] if matches else None


def _parse_query(sql: str, dialect: str) -> exp.Query:
    try:
        statements = sqlglot.parse(sql, read=dialect)
    except ParseError as error:
        raise _blocked(f"the SQL could not be parsed: {error}") from error

    if len(statements) != 1 or statements[0] is None:
        raise _blocked("exactly one SQL statement is required")

    expression = statements[0]
    if not isinstance(expression, exp.Query):
        raise _blocked("only query statements can be validated")
    assert_no_unvalidated_data_functions(expression, _blocked)
    return expression


def _star_exclusion_advice(database_type: str, column_names: list[str]) -> str:
    keyword = _STAR_EXCLUSION_KEYWORDS.get(database_type)
    if keyword is None:
        return "Select only allowed columns explicitly instead of using *."
    columns = ", ".join(column_names)
    return f"Use SELECT * {keyword} ({columns}) to exclude them."


def _load_table_infos(
    expression: exp.Query,
    project_path: Path,
    db_config: _DatabaseConfigLike,
    database_folder: str | None,
) -> TableInfos:
    database_folder = database_folder or get_database_folder_names([db_config])[0]
    path = column_catalog_path(project_path, db_config.type, database_folder)
    catalog = load_column_catalog(path)
    infos: TableInfos = {}

    for scope in traverse_scope(expression):
        for source in scope.sources.values():
            if isinstance(source, exp.Table):
                infos.setdefault(_table_key(source), _resolve_table(source, catalog, db_config))
    return infos


def _resolve_table(
    table_expression: exp.Table,
    catalog: dict[str, dict[str, list[dict[str, str]]]],
    db_config: _DatabaseConfigLike,
) -> tuple[_TableInfo, ...]:
    requested_table = table_expression.name
    if not requested_table:
        raise _blocked("a dynamic table reference could not be resolved")

    requested_catalog = table_expression.catalog
    if requested_catalog:
        catalog_names = db_config.get_catalog_names()
        if not any(_catalog_matches_database(requested_catalog, name) for name in catalog_names):
            raise _blocked(
                f"catalog '{requested_catalog}' does not match the configured database '{', '.join(catalog_names)}'"
            )

    requested_schema = table_expression.db
    if requested_schema:
        schema_candidates = [requested_schema]
        if requested_catalog and _catalog_matches_database(requested_catalog, db_config.get_database_name()):
            schema_candidates.insert(0, f"{requested_catalog}.{requested_schema}")
        schema = next(
            (
                matched
                for candidate in schema_candidates
                if (matched := _match_identifier(candidate, list(catalog))) is not None
            ),
            schema_candidates[0],
        )
        return (_table_info(catalog, schema, requested_table),)

    matches = [
        _table_info(catalog, schema, requested_table)
        for schema, tables in catalog.items()
        if _match_identifier(requested_table, list(tables)) is not None
    ]
    if matches:
        return tuple(matches)
    if len(catalog) == 1:
        return (_TableInfo(schema=next(iter(catalog)), table=requested_table, columns=()),)
    return (_TableInfo(schema="", table=requested_table, columns=()),)


def _table_info(
    catalog: dict[str, dict[str, list[dict[str, str]]]],
    schema: str,
    requested_table: str,
) -> _TableInfo:
    tables = catalog.get(schema, {})
    table = _match_identifier(requested_table, list(tables)) or requested_table
    columns = tuple(column["name"] for column in tables.get(table, []))
    return _TableInfo(schema=schema, table=table, columns=columns)


def _match_identifier(requested: str, available: list[str]) -> str | None:
    if requested in available:
        return requested
    matches = [value for value in available if value.casefold() == requested.casefold()]
    return matches[0] if len(matches) == 1 else None


def _catalog_matches_database(requested_catalog: str, database_name: str) -> bool:
    parts = database_name.split(".")
    candidates = [".".join(parts[:index]) for index in range(1, len(parts) + 1)]
    return _match_identifier(requested_catalog, candidates) is not None


def _qualify_query(
    expression: exp.Query,
    dialect: str,
    table_infos: TableInfos,
) -> exp.Query:
    expression = expression.copy()
    for scope in traverse_scope(expression):
        for source in scope.sources.values():
            if not isinstance(source, exp.Table) or source.db:
                continue
            infos = table_infos.get(_table_key(source), ())
            if len(infos) != 1 or not infos[0].schema:
                continue
            original_key = _table_key(source)
            _set_table_schema(source, infos[0].schema)
            table_infos[_table_key(source)] = table_infos[original_key]

    schema: dict[str, Any] = {}
    for infos in table_infos.values():
        for info in infos:
            if not info.schema or not info.columns:
                continue
            current = schema
            for part in info.schema.split("."):
                current = current.setdefault(part, {})
            current[info.table] = {column: "UNKNOWN" for column in info.columns}

    try:
        qualified = _run_qualify(expression, dialect, schema)
    except SchemaError:
        qualified = _run_qualify(expression, dialect, {})
    except OptimizeError as error:
        raise _blocked(f"column references could not be resolved: {error}") from error

    if not isinstance(qualified, exp.Query):
        raise _blocked("the parsed statement is not a query")
    return qualified


def _run_qualify(expression: exp.Query, dialect: str, schema: dict[str, Any]) -> exp.Expr:
    return qualify(
        expression,
        dialect=dialect,
        schema=schema,
        expand_stars=False,
        infer_schema=True,
        quote_identifiers=False,
        identify=False,
        validate_qualify_columns=False,
    )


def _set_table_schema(table: exp.Table, schema: str) -> None:
    parts = schema.split(".")
    if len(parts) == 1:
        table.set("db", exp.to_identifier(parts[0]))
    elif len(parts) == 2:
        table.set("catalog", exp.to_identifier(parts[0]))
        table.set("db", exp.to_identifier(parts[1]))
    else:
        raise _blocked(f"schema identifier '{schema}' cannot be qualified safely")
