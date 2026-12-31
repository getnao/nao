"""Turns Ossie expressions into the SQL of one warehouse, refusing what could return another value there."""

from __future__ import annotations

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

from .document import Expression

# nao database types → SQLGlot dialects. ClickHouse, MySQL, Oracle and SQL Server are left out: their joins,
# booleans or integer averages need rules of their own before a metric is safe to run there.
OSSIE_DIALECTS: dict[str, str] = {
    "athena": "athena",
    "bigquery": "bigquery",
    "databricks": "databricks",
    "duckdb": "duckdb",
    "ducklake": "duckdb",
    "motherduck": "duckdb",
    "postgres": "postgres",
    "redshift": "redshift",
    "snowflake": "snowflake",
    "starburst": "trino",
    "trino": "trino",
}
GRAINS = ("day", "week", "month", "quarter", "year")

ANSI_DIALECT = "ANSI_SQL"
# The portable language takes its date functions from Snowflake (`DATEADD(day, 7, d)`), so it is read as such.
PORTABLE_READER = "snowflake"
DEFAULT_TRUNCATION = "CAST(DATE_TRUNC('{grain}', CAST(x AS DATE)) AS DATE)"
BIGQUERY_TRUNCATION = "DATE_TRUNC(CAST(x AS DATE), {grain})"
EXACT_PERCENTILE_DIALECTS = ("databricks", "duckdb", "postgres", "redshift", "snowflake")
# Their AVG keeps the type of its argument: an integer on Redshift, two decimals for a price on Trino.
TYPED_AVERAGE_DIALECTS = ("athena", "redshift", "trino")

DATE_PARTS = ("YEAR", "QUARTER", "MONTH", "DAY", "HOUR", "MINUTE")
DATE_PART_FUNCTIONS: dict[type[exp.Expr], str] = {
    exp.Year: "YEAR",
    exp.Quarter: "QUARTER",
    exp.Month: "MONTH",
    exp.Day: "DAY",
}
PORTABLE_CASTS = ("BIGINT", "BOOLEAN", "DATE", "DECIMAL", "DOUBLE", "INT", "TEXT", "TIMESTAMPNTZ", "VARCHAR")
PORTABLE_NODES: tuple[type[exp.Expr], ...] = (
    exp.Column,
    exp.Identifier,
    exp.Star,
    exp.Literal,
    exp.Boolean,
    exp.Null,
    exp.Paren,
    exp.Neg,
    exp.Add,
    exp.Sub,
    exp.Mul,
    exp.Div,
    exp.Mod,
    exp.EQ,
    exp.NEQ,
    exp.GT,
    exp.GTE,
    exp.LT,
    exp.LTE,
    exp.And,
    exp.Or,
    exp.Not,
    exp.Is,
    exp.In,
    exp.Between,
    exp.Like,
    exp.ILike,
    exp.Case,
    exp.If,
    exp.Coalesce,
    exp.Nullif,
    exp.Cast,
    exp.DataType,
    exp.DataTypeParam,
    exp.Abs,
    exp.Ceil,
    exp.Floor,
    exp.Round,
    exp.Lower,
    exp.Upper,
    exp.Trim,
    exp.Replace,
    exp.Length,
    exp.Substring,
    exp.Left,
    exp.Concat,
    exp.DPipe,
    exp.DateTrunc,
    exp.TimestampTrunc,
    exp.Year,
    exp.Quarter,
    exp.Month,
    exp.Day,
    exp.Extract,
    exp.Var,
    exp.CurrentDate,
    exp.CurrentTimestamp,
    exp.Filter,
    exp.Where,
    exp.Distinct,
    exp.Sum,
    exp.Count,
    exp.Avg,
    exp.Min,
    exp.Max,
    exp.Stddev,
    exp.StddevPop,
    exp.StddevSamp,
    exp.Variance,
    exp.VariancePop,
)
WINDOW_REASON = "it uses a window function, whose result depends on how the query is grouped"
PERCENTILE_NODES = (exp.Median, exp.WithinGroup, exp.PercentileCont, exp.Order, exp.Ordered)


class UnsupportedOssie(Exception):
    """nao cannot run this part of the model. The message completes "nao cannot run `x`: "."""


def translate(expression: Expression, dialect: str) -> exp.Expr:
    """The expression written for this warehouse when there is one, else the portable one translated to it."""
    native = {entry.dialect.upper(): entry.expression for entry in expression.dialects}
    if own := native.get(dialect.upper()):
        return _parse(own, dialect)
    portable = expression.sql or native.get(ANSI_DIALECT)
    if portable is None:
        written = ", ".join(sorted(native)) or "no dialect"
        raise UnsupportedOssie(f"it is only written for {written}")
    tree = _parse(portable, PORTABLE_READER)
    if dialect == PORTABLE_READER:
        return tree
    for node in tree.walk():
        _check_portable(node, dialect)
    return _to_dialect(tree, dialect)


def truncate(sql: exp.Expr, grain: str, dialect: str) -> exp.Expr:
    """The first day of the period, with weeks starting on Monday everywhere."""
    if grain == "day":
        return exp.cast(sql.copy(), "date")
    if dialect == "bigquery":
        template = BIGQUERY_TRUNCATION.format(grain="ISOWEEK" if grain == "week" else grain.upper())
    else:
        template = DEFAULT_TRUNCATION.format(grain=grain)
    return sqlglot.parse_one(template, read=dialect).transform(
        lambda node: sql.copy() if isinstance(node, exp.Column) and node.name == "x" else node
    )


def is_agg_call(node: exp.Expr) -> bool:
    """`AGG(dataset.metric)`, which SQLGlot only knows as a function since 30.35."""
    name = node.name if isinstance(node, exp.Anonymous) else node.key
    return isinstance(node, exp.Func) and name.upper() == "AGG"


def _parse(text: str, dialect: str) -> exp.Expr:
    try:
        select = sqlglot.parse_one(f"SELECT {text}", read=dialect)
    except SqlglotError as error:
        raise UnsupportedOssie(f"`{text}` is not SQL nao can read") from error
    clauses = {name for name, value in select.args.items() if value}
    if not isinstance(select, exp.Select) or clauses != {"expressions"} or len(select.expressions) != 1:
        raise UnsupportedOssie(f"`{text}` is not a single SQL expression")
    tree = select.expressions[0].pop()
    if isinstance(tree, exp.Alias):
        raise UnsupportedOssie(f"`{text}` is not a single SQL expression")
    if tree.find(exp.Query):
        raise UnsupportedOssie("it holds a subquery")
    return tree


def _check_portable(node: exp.Expr, dialect: str) -> None:
    if is_agg_call(node):
        return
    if isinstance(node, exp.Window):
        raise UnsupportedOssie(WINDOW_REASON)
    if isinstance(node, PERCENTILE_NODES) and dialect in EXACT_PERCENTILE_DIALECTS:
        return
    if isinstance(node, exp.Extract) and node.name.upper() not in DATE_PARTS:
        raise UnsupportedOssie(f"nao does not translate the date part `{node.name}` for {dialect}")
    if isinstance(node, (exp.DateTrunc, exp.TimestampTrunc)) and _truncation_grain(node) not in GRAINS:
        raise UnsupportedOssie(f"nao does not translate DATE_TRUNC to `{_truncation_grain(node)}` for {dialect}")
    if isinstance(node, exp.Cast) and not _is_portable_cast(node):
        raise UnsupportedOssie(f"nao does not translate `{node.sql(dialect=PORTABLE_READER)}` for {dialect}")
    if not isinstance(node, PORTABLE_NODES):
        name = node.name if isinstance(node, exp.Anonymous) else node.key
        raise UnsupportedOssie(f"nao does not translate `{name.upper()}` for {dialect}")


def _is_portable_cast(node: exp.Cast) -> bool:
    """A bare DECIMAL is read as DECIMAL(38, 0), which would round amounts to integers."""
    target = node.to
    is_rounded = target.this == exp.DataType.Type.DECIMAL and [p.name for p in target.expressions] == ["38", "0"]
    return target.this.value in PORTABLE_CASTS and not is_rounded


def _to_dialect(tree: exp.Expr, dialect: str) -> exp.Expr:
    """Children first, as `transform` would skip what is inside a node it replaces."""
    for node in reversed(list(tree.walk())):
        adapted = _adapt(node, dialect)
        if node is tree:
            return adapted
        if adapted is not node:
            node.replace(adapted)
    return tree


def _adapt(node: exp.Expr, dialect: str) -> exp.Expr:
    """Spells out the functions whose result differs between warehouses."""
    if isinstance(node, (exp.DateTrunc, exp.TimestampTrunc)):
        return truncate(node.this, _truncation_grain(node), dialect)
    if part := DATE_PART_FUNCTIONS.get(type(node)):
        return exp.Extract(this=exp.var(part), expression=node.this)
    if isinstance(node, exp.Extract):
        return exp.Extract(this=exp.var(node.name.upper()), expression=node.expression)
    if isinstance(node, exp.Concat):
        return exp.paren(_concatenate(node.expressions))
    if isinstance(node, exp.Avg) and dialect in TYPED_AVERAGE_DIALECTS and not isinstance(node.this, exp.Distinct):
        return exp.Avg(this=exp.cast(node.this, "double"))
    if isinstance(node, exp.Round) and dialect == "postgres" and node.args.get("decimals"):
        return exp.Round(this=exp.cast(node.this, "decimal"), decimals=node.args["decimals"])
    return node


def _truncation_grain(node: exp.Expr) -> str:
    return node.text("unit").lower()


def _concatenate(parts: list[exp.Expr]) -> exp.Expr:
    """CONCAT skips NULLs on PostgreSQL, where `||` gives NULL as everywhere else."""
    first, *others = parts
    for other in others:
        first = exp.DPipe(this=first, expression=other)
    return first
