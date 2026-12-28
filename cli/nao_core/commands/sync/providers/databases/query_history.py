"""Query history extraction and analysis for the query_history template."""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from sqlglot import exp


def __getattr__(name: str) -> Any:
    if name == "sqlglot":
        import sqlglot

        return sqlglot
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


@dataclass
class TableUsageStats:
    """Per-table usage statistics computed from query history."""

    usage_count: int = 0
    common_joins: list[tuple[str, int]] = field(default_factory=list)
    top_queries: list[tuple[str, int]] = field(default_factory=list)


def extract_table_references(sql: str, dialect: str | None = None) -> list[str]:
    """Extract table names referenced in FROM/JOIN clauses."""
    refs, _ = _extract_tables_and_joins(sql, dialect=dialect, include_joins=False)
    return refs


def extract_join_pairs(sql: str, dialect: str | None = None) -> list[tuple[str, str]]:
    """Extract (left_table, right_table) pairs from JOIN clauses."""
    _, pairs = _extract_tables_and_joins(sql, dialect=dialect, include_tables=False)
    return pairs


def compute_table_usage(
    queries: list[str],
    selected_tables: list[tuple[str, str]],
    dialect: str | None = None,
    top_n: int = 5,
) -> dict[str, TableUsageStats]:
    """Compute per-table usage stats from a list of SQL queries.

    Returns a dict keyed by "schema.table" with usage statistics.
    """
    stats: dict[str, TableUsageStats] = {}
    keys_by_table: dict[str, list[str]] = {}
    dotted_tables: list[tuple[str, str, str]] = []
    for schema, table in selected_tables:
        key = f"{schema}.{table}"
        stats[key] = TableUsageStats()
        if "." in table:
            dotted_tables.append((key, schema, table))
        else:
            keys_by_table.setdefault(table.lower(), []).append(key)

    join_counter: dict[str, Counter[str]] = {k: Counter() for k in stats}
    query_counter: dict[str, Counter[str]] = {k: Counter() for k in stats}

    # Deduplicate identical queries before parsing so repeated BI/dashboard SQL is parsed once.
    query_counts = Counter(sql.strip() for sql in queries)

    for stripped_sql, weight in query_counts.items():
        refs, join_pairs = _extract_tables_and_joins(stripped_sql, dialect=dialect)

        matched_keys: set[str] = set()
        for ref in refs:
            matched_keys.update(_matching_keys(ref, keys_by_table, dotted_tables))

        if not matched_keys:
            continue

        for key in matched_keys:
            stats[key].usage_count += weight
            query_counter[key][stripped_sql] += weight

        for left, right in join_pairs:
            left_keys = _matching_keys(left, keys_by_table, dotted_tables)
            left_matched = [k for k in left_keys if k in matched_keys]
            for key in left_matched:
                join_counter[key][right] += weight

            right_keys = _matching_keys(right, keys_by_table, dotted_tables)
            left_set = set(left_matched)
            for key in right_keys:
                if key in matched_keys and key not in left_set:
                    join_counter[key][left] += weight

    for key, st in stats.items():
        st.common_joins = join_counter[key].most_common(top_n)
        st.top_queries = query_counter[key].most_common(top_n)

    return stats


def _extract_tables_and_joins(
    sql: str,
    dialect: str | None = None,
    *,
    include_tables: bool = True,
    include_joins: bool = True,
) -> tuple[list[str], list[tuple[str, str]]]:
    """Parse SQL once and extract referenced tables and join pairs."""
    import sqlglot
    from sqlglot import exp

    tables: set[str] = set()
    pairs: list[tuple[str, str]] = []
    try:
        parsed = sqlglot.parse(sql, read=dialect, error_level=sqlglot.ErrorLevel.IGNORE)
    except Exception:
        return (_extract_table_references_fallback(sql) if include_tables else []), pairs

    for statement in parsed:
        if statement is None:
            continue
        cte_references = _cte_reference_ids(statement)

        if include_tables:
            for table_node in statement.find_all(exp.Table):
                name = _table_node_to_name(table_node)
                if name and id(table_node) not in cte_references:
                    tables.add(name.lower())

        if include_joins:
            for join_node in statement.find_all(exp.Join):
                pair = _extract_join_pair(join_node, cte_references)
                if pair is not None:
                    pairs.append(pair)

    if include_tables:
        resolved_tables = sorted(tables) if tables else _extract_table_references_fallback(sql)
    else:
        resolved_tables = []

    return resolved_tables, pairs


def _extract_join_pair(join_node: exp.Join, cte_references: set[int]) -> tuple[str, str] | None:
    from sqlglot import exp

    right_table = join_node.find(exp.Table)
    if right_table is None:
        return None
    right_name = _table_node_to_name(right_table)
    if not right_name:
        return None

    parent = join_node.parent
    if parent is None:
        return None
    from_clause = parent.find(exp.From)
    if from_clause is None:
        return None
    left_table = from_clause.find(exp.Table)
    if left_table is None:
        return None
    left_name = _table_node_to_name(left_table)
    if not left_name:
        return None

    if id(left_table) in cte_references or id(right_table) in cte_references:
        return None

    return (left_name.lower(), right_name.lower())


def _cte_reference_ids(statement: exp.Expr) -> set[int]:
    """Return the ids of table nodes that reference CTEs."""
    from sqlglot import exp
    from sqlglot.optimizer.scope import Scope, traverse_scope

    references: set[int] = set()
    for scope in traverse_scope(statement):
        for source_name, table_node in scope.references:
            if isinstance(table_node, exp.Table) and isinstance(scope.sources.get(source_name), Scope):
                references.add(id(table_node))
    return references


def _table_node_to_name(table_node: exp.Table) -> str | None:
    """Convert a sqlglot Table node to a qualified name string."""
    parts: list[str] = []
    if table_node.catalog:
        parts.append(table_node.catalog)
    if table_node.db:
        parts.append(table_node.db)
    if table_node.name:
        parts.append(table_node.name)
    return ".".join(parts) if parts else None


def _matching_keys(
    ref: str,
    keys_by_table: dict[str, list[str]],
    dotted_tables: list[tuple[str, str, str]],
) -> list[str]:
    ref_lower = ref.lower()
    table_segment = ref_lower.rsplit(".", 1)[-1]
    matches = keys_by_table.get(table_segment)
    if not dotted_tables:
        return matches or []
    result = list(matches) if matches else []
    for key, schema, table in dotted_tables:
        if _matches_table(ref_lower, schema, table):
            result.append(key)
    return result


def _matches_table(ref: str, schema: str, table: str) -> bool:
    """Check whether a table reference matches the given schema.table."""
    ref_lower = ref.lower()
    full = f"{schema}.{table}".lower()
    table_lower = table.lower()
    return ref_lower == full or ref_lower == table_lower or ref_lower.endswith(f".{table_lower}")


_TABLE_RE = re.compile(
    r"""(?:FROM|JOIN)\s+"""
    r"""(?:`?(\w+)`?\.)?"""
    r"""`?(\w+)`?""",
    re.IGNORECASE,
)

_CTE_RE = re.compile(
    r"""(?:\bWITH\b|,)\s*"""
    r"""(?:RECURSIVE\s+)?"""
    r"""`?(\w+)`?(?:\s*\([^)]*\)\s*|\s+)AS\s*\(""",
    re.IGNORECASE,
)


def _extract_table_references_fallback(sql: str) -> list[str]:
    """Regex fallback when sqlglot parsing yields nothing useful."""
    tables: set[str] = set()
    cte_names = {match.group(1).lower() for match in _CTE_RE.finditer(sql)}
    for match in _TABLE_RE.finditer(sql):
        schema_part, table_part = match.group(1), match.group(2)
        if table_part.upper() in _SQL_KEYWORDS:
            continue
        name = f"{schema_part}.{table_part}" if schema_part else table_part
        normalized_name = name.lower()
        if normalized_name not in cte_names:
            tables.add(normalized_name)
    return sorted(tables)


_SQL_KEYWORDS = frozenset(
    {
        "SELECT",
        "WHERE",
        "GROUP",
        "ORDER",
        "LIMIT",
        "HAVING",
        "UNION",
        "INSERT",
        "UPDATE",
        "DELETE",
        "SET",
        "VALUES",
        "INTO",
        "AS",
        "ON",
        "AND",
        "OR",
        "NOT",
        "NULL",
        "TRUE",
        "FALSE",
        "CASE",
        "WHEN",
        "THEN",
        "ELSE",
        "END",
        "EXISTS",
        "IN",
        "BETWEEN",
        "LIKE",
        "IS",
        "BY",
        "ALL",
        "ANY",
        "SOME",
        "DISTINCT",
        "LATERAL",
    }
)
