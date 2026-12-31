from dataclasses import dataclass

from sqlglot import Dialect, exp
from sqlglot.errors import TokenError
from sqlglot.optimizer.normalize_identifiers import normalize_identifiers
from sqlglot.tokens import TokenType

from nao_core.config.databases.query_guard import SQLGLOT_DIALECTS, parse_query

_CTE_SELECT_ARGS = {"expressions", "from_", "where"}
_SELECT_ARGS = _CTE_SELECT_ARGS | {"group", "having", "order", "limit", "offset", "with_", "joins"}
_SCALAR_NODES = (
    exp.Column,
    exp.Identifier,
    exp.Literal,
    exp.Null,
    exp.Paren,
    exp.Neg,
    exp.Add,
    exp.Sub,
    exp.Mul,
    exp.Div,
    exp.Case,
    exp.If,
    exp.Boolean,
    exp.EQ,
    exp.NEQ,
    exp.LT,
    exp.LTE,
    exp.GT,
    exp.GTE,
    exp.Is,
    exp.And,
    exp.Or,
    exp.Not,
)
_GROUPED_NODES = (
    *_SCALAR_NODES,
    exp.Sum,
    exp.Count,
    exp.Avg,
    exp.Min,
    exp.Max,
    exp.Star,
    exp.Distinct,
)


@dataclass(frozen=True)
class ResultTotalsPlan:
    columns: list[str]
    sql_without_outer_limit: str | None = None


def plan_result_totals(
    sql: str,
    database_type: str,
    result_columns: list[str],
    *,
    sum_measures: dict[tuple[str, str, str], set[str]] | None = None,
    default_catalog: str = "",
) -> ResultTotalsPlan:
    dialect = SQLGLOT_DIALECTS.get(database_type)
    if dialect is None or len(set(result_columns)) != len(result_columns):
        return ResultTotalsPlan([])
    try:
        query = parse_query(sql, dialect, ValueError)
    except Exception:
        return ResultTotalsPlan([])

    if not isinstance(query, exp.Select) or _has_other_args(query, _SELECT_ARGS):
        return ResultTotalsPlan([])
    normalize_identifiers(query, dialect=dialect)
    columns = _summable_columns(query, result_columns, dialect, sum_measures or {}, default_catalog)
    can_wrap = columns and _has_addressable_outputs(query, result_columns, dialect)
    return ResultTotalsPlan(columns, _remove_outer_limit(sql, dialect, query) if can_wrap else None)


def build_result_totals_sql(plan: ResultTotalsPlan, database_type: str) -> str:
    sql = plan.sql_without_outer_limit
    if sql is None or not plan.columns:
        raise ValueError("All matching rows is unavailable for this query.")
    dialect = SQLGLOT_DIALECTS[database_type]
    tokens = Dialect.get_or_raise(dialect).tokenize(sql)
    if tokens[-1].token_type == TokenType.SEMICOLON:
        semicolon = tokens[-1].start
        sql = sql[:semicolon] + sql[semicolon + 1 :]

    source = "nao_totals_source"
    sums = []
    for index, column in enumerate(plan.columns):
        reference = exp.Column(this=exp.to_identifier(column, quoted=True), table=exp.to_identifier(source))
        sums.append(exp.alias_(exp.Sum(this=reference), f"nao_total_{index}").sql(dialect=dialect))
    return f"SELECT COUNT(*) AS nao_total_count, {', '.join(sums)}\nFROM (\n{sql}\n) AS {source}"


def _has_addressable_outputs(query: exp.Select, columns: list[str], dialect: str) -> bool:
    names = [normalize_identifiers(exp.to_identifier(column, quoted=True), dialect=dialect).name for column in columns]
    if len(set(names)) != len(names):
        return False
    if len(query.selects) == 1 and _is_plain_star(query.selects[0]):
        return True
    return names == [_output_name(item) for item in query.selects]


def _output_name(item: exp.Expr) -> str:
    return item.alias or (item.name if isinstance(item, exp.Column) else "")


def _remove_outer_limit(sql: str, dialect: str, query: exp.Select) -> str | None:
    limit = query.args.get("limit")
    if not isinstance(limit, exp.Limit) or query.args.get("offset") is not None:
        return None
    if not isinstance(limit.expression, exp.Literal) or not limit.expression.is_int:
        return None
    try:
        tokens = Dialect.get_or_raise(dialect).tokenize(sql)
    except TokenError:
        return None
    if tokens and tokens[-1].token_type == TokenType.SEMICOLON:
        tokens.pop()
    if len(tokens) < 2:
        return None
    keyword, count = tokens[-2:]
    if keyword.token_type != TokenType.LIMIT or count.token_type != TokenType.NUMBER or not count.text.isdecimal():
        return None
    return sql[: keyword.start] + sql[count.end + 1 :]


def _summable_columns(
    query: exp.Select,
    result_columns: list[str],
    dialect: str,
    sum_measures: dict[tuple[str, str, str], set[str]],
    default_catalog: str,
) -> list[str]:
    table = _table_source(query)
    if table is None:
        return []

    joins = query.args.get("joins") or []
    with_ = query.args.get("with_")
    if joins and (len(joins) != 1 or not _join_preserves_source(joins[0], table, with_)):
        return []
    measures = (
        _cte_sum_measures(with_, table, dialect, sum_measures, default_catalog)
        if with_ is not None and not joins
        else _table_sum_measures(table, dialect, sum_measures, default_catalog)
    )
    if measures is None:
        return []
    group = query.args.get("group")
    if group is None and not measures:
        return []
    if group is not None and (
        _has_other_args(group, {"expressions"})
        or not group.expressions
        or any(not isinstance(key, exp.Column) for key in group.expressions)
    ):
        return []

    projections = [item.unalias() for item in query.selects]
    allowed_nodes = _GROUPED_NODES if group is not None else _SCALAR_NODES
    order = query.args.get("order")
    if order is not None and any(
        not isinstance(node, allowed_nodes) for item in order.expressions for node in item.this.walk()
    ):
        return []
    if not joins and group is None and len(projections) == 1 and _is_plain_star(projections[0]):
        return [
            column
            for column in result_columns
            if normalize_identifiers(exp.to_identifier(column, quoted=True), dialect=dialect).name in measures
        ]
    if len(projections) != len(result_columns) or any(projection.is_star for projection in projections):
        return []
    if any(not isinstance(node, allowed_nodes) for projection in projections for node in projection.walk()):
        return []

    return [
        key
        for key, projection in zip(result_columns, projections, strict=True)
        if not joins
        or all(_is_source_column(column, table, qualified=True) for column in projection.find_all(exp.Column))
        if (
            _is_measure_column(projection, table, measures)
            if group is None
            else _is_summable_count(projection)
            or (isinstance(projection, exp.Sum) and _is_measure_column(projection.this, table, measures))
        )
    ]


def _join_preserves_source(join: exp.Join, left: exp.Table, with_: exp.With | None) -> bool:
    # ponytail: one equijoin on a proven integer grouping key; direct joins need trusted uniqueness and type metadata.
    if _has_other_args(join, {"this", "on", "side", "kind"}) or (join.side, join.kind) not in {
        ("", ""),
        ("", "INNER"),
        ("LEFT", ""),
        ("LEFT", "OUTER"),
    }:
        return False
    right = join.this
    if isinstance(right, exp.Subquery) and with_ is None:
        if _has_other_args(right, {"this", "alias"}) or right.alias_column_names:
            return False
        select = right.this
        source = _table_source(select) if isinstance(select, exp.Select) else None
        alias = right.alias
    elif isinstance(right, exp.Table) and with_ is not None:
        if _has_other_args(right, {"this", "alias"}) or right.alias_column_names:
            return False
        if not left.db and not left.catalog and left.name == right.name:
            return False
        resolved = _single_cte_source(with_, right)
        if resolved is None:
            return False
        select, source = resolved
        alias = right.alias_or_name
    else:
        return False
    if source is None or not alias or alias == left.alias_or_name:
        return False
    if not isinstance(select, exp.Select) or _has_other_args(select, _CTE_SELECT_ARGS | {"group", "having"}):
        return False

    condition = join.args.get("on")
    if not isinstance(condition, exp.EQ):
        return False
    left_key, right_key = condition.this, condition.expression
    if isinstance(left_key, exp.Column):
        left_key, right_key = right_key, left_key
    if (
        not isinstance(right_key, exp.Column)
        or not isinstance(right_key.this, exp.Identifier)
        or _has_other_args(right_key, {"this", "table"})
        or right_key.table != alias
    ):
        return False
    left_type = _integer_key_type(left_key, left)
    return left_type is not None and _grouped_key_type(select, source, right_key.name) == left_type


def _grouped_key_type(select: exp.Select, table: exp.Table, name: str) -> exp.DType | None:
    group = select.args.get("group")
    if not isinstance(group, exp.Group) or _has_other_args(group, {"expressions"}) or len(group.expressions) != 1:
        return None
    key = group.expressions[0]
    key_type = _integer_key_type(key, table)
    if key_type is None:
        return None
    names = [_output_name(item) for item in select.selects]
    if "" in names or len({name.casefold() for name in names}) != len(names) or name not in names:
        return None
    projections = [item.unalias() for item in select.selects]
    if projections[names.index(name)] != key or any(
        projection != key
        and (projection.is_star or any(not isinstance(node, _GROUPED_NODES) for node in projection.walk()))
        for projection in projections
    ):
        return None
    return key_type


def _integer_key_type(expression: exp.Expr, table: exp.Table) -> exp.DType | None:
    if (
        isinstance(expression, exp.Cast)
        and not _has_other_args(expression, {"this", "to"})
        and _is_source_column(expression.this, table, qualified=True)
        and isinstance(target := expression.to, exp.DataType)
        and not _has_other_args(target, {"this"})
        and target.this in {exp.DType.INT, exp.DType.BIGINT}
    ):
        return target.this
    return None


def _cte_sum_measures(
    with_: exp.With,
    reference: exp.Table,
    dialect: str,
    sum_measures: dict[tuple[str, str, str], set[str]],
    default_catalog: str,
) -> set[str] | None:
    resolved = _single_cte_source(with_, reference)
    if resolved is None:
        return None
    select, base = resolved
    if _has_other_args(select, _CTE_SELECT_ARGS):
        return None
    measures = _table_sum_measures(base, dialect, sum_measures, default_catalog)
    if len(select.selects) == 1 and _is_plain_star(select.selects[0]):
        return measures
    projections = [item.unalias() for item in select.selects]
    if any(not isinstance(item, exp.Column) or not isinstance(item.this, exp.Identifier) for item in projections):
        return None
    names = [_output_name(item) for item in select.selects]
    if len({name.casefold() for name in names}) != len(names):
        return None
    return {
        name
        for name, projection in zip(names, projections, strict=True)
        if _is_measure_column(projection, base, measures)
    }


def _single_cte_source(with_: exp.With, reference: exp.Table) -> tuple[exp.Select, exp.Table] | None:
    # ponytail: only one CTE; resolving chains requires tracking each scope's column lineage.
    if _has_other_args(with_, {"expressions"}) or len(with_.expressions) != 1:
        return None
    cte = with_.expressions[0]
    if (
        not isinstance(cte, exp.CTE)
        or _has_other_args(cte, {"this", "alias"})
        or cte.alias_column_names
        or reference.db
        or reference.catalog
        or reference.name != cte.alias
    ):
        return None
    select = cte.this
    if not isinstance(select, exp.Select):
        return None
    base = _table_source(select)
    if base is None or (not base.db and not base.catalog and base.name == cte.alias):
        return None

    return select, base


def _table_source(query: exp.Select) -> exp.Table | None:
    source = query.args.get("from_")
    table = source.this if isinstance(source, exp.From) else None
    if not isinstance(table, exp.Table) or not isinstance(table.this, exp.Identifier):
        return None
    if _has_other_args(table, {"this", "catalog", "db", "alias"}) or table.alias_column_names:
        return None
    return table


def _table_sum_measures(
    table: exp.Table, dialect: str, sum_measures: dict[tuple[str, str, str], set[str]], default_catalog: str
) -> set[str]:
    if not sum_measures or not table.db:
        return set()
    catalog = (
        table.catalog or normalize_identifiers(exp.to_identifier(default_catalog, quoted=True), dialect=dialect).name
    )
    relation = (catalog, table.db, table.name)
    return {
        normalize_identifiers(exp.to_identifier(column), dialect=dialect).name
        for parts, columns in sum_measures.items()
        if tuple(normalize_identifiers(exp.to_identifier(part, quoted=True), dialect=dialect).name for part in parts)
        == relation
        for column in columns
    }


def _is_measure_column(expression: exp.Expr, table: exp.Table, measures: set[str]) -> bool:
    return _is_source_column(expression, table) and expression.name in measures


def _is_source_column(expression: exp.Expr, table: exp.Table, *, qualified: bool = False) -> bool:
    if not isinstance(expression, exp.Column) or not isinstance(expression.this, exp.Identifier):
        return False
    if qualified and _has_other_args(expression, {"this", "table", "db", "catalog"}):
        return False
    qualifier = [part.name for part in expression.parts[:-1]]
    if not qualifier:
        return not qualified
    if table.alias:
        return qualifier == [table.alias]
    return qualifier == [part.name for part in table.parts][-len(qualifier) :]


def _is_summable_count(projection: exp.Expr) -> bool:
    if isinstance(projection, exp.Count) and not projection.expressions:
        argument = projection.this
        return _is_plain_star(argument) or (isinstance(argument, exp.Column) and not argument.is_star)
    return False


def _is_plain_star(expression: exp.Expr) -> bool:
    return isinstance(expression, exp.Star) and not _has_other_args(expression, set())


def _has_other_args(expression: exp.Expr, allowed: set[str]) -> bool:
    return any(value for key, value in expression.args.items() if key not in allowed)
