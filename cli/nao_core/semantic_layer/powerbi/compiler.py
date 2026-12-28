"""Translate DAX measures to SQL aggregates, refusing every formula whose SQL could give another number."""

from __future__ import annotations

import datetime
import operator
from collections.abc import Callable
from dataclasses import dataclass, field, replace

from sqlglot import exp

from . import dax
from .errors import UnsupportedDax
from .model import ModelColumn, SemanticModel

ColumnKey = tuple[str, str]

# What a DAX blank equals when it is compared: 0, an empty text, FALSE or DAX's first date.
BLANK_EQUIVALENTS = {"number": 0.0, "text": "", "boolean": False, "date": datetime.date(1899, 12, 30)}
SQL_TYPES = {"number": "double", "text": "text", "date": "date"}
COMPARISONS: dict[str, tuple[type[exp.Binary], Callable]] = {
    "=": (exp.EQ, operator.eq),
    "<>": (exp.NEQ, operator.ne),
    "<": (exp.LT, operator.lt),
    "<=": (exp.LTE, operator.le),
    ">": (exp.GT, operator.gt),
    ">=": (exp.GTE, operator.ge),
}
OPPOSITES = {"=": "<>", "<>": "=", "<": ">=", ">=": "<", ">": "<=", "<=": ">"}
MIRRORED = {"=": "=", "<>": "<>", "<": ">", ">": "<", "<=": ">=", ">=": "<="}
COLUMN_AGGREGATIONS = {
    "SUM",
    "AVERAGE",
    "MIN",
    "MAX",
    "COUNT",
    "COUNTA",
    "DISTINCTCOUNT",
    "DISTINCTCOUNTNOBLANK",
}
ROW_AGGREGATIONS = {"SUMX": "SUM", "AVERAGEX": "AVERAGE", "MINX": "MIN", "MAXX": "MAX"}
MAX_DEPTH = 50


@dataclass(frozen=True)
class Value:
    """A compiled scalar. `literal` is set for constants, whose comparison with a blank is known in advance."""

    sql: exp.Expr
    type: str
    literal: object = None
    tables: frozenset[str] = frozenset()


@dataclass(frozen=True)
class Condition:
    """SQL that is true exactly when the DAX condition is true. It may be NULL when the condition is false."""

    sql: exp.Expr
    tables: frozenset[str] = frozenset()


@dataclass(frozen=True)
class ContextFilter:
    """A filter CALCULATE adds. `columns` is None for a filter on whole rows, which replaces no other filter."""

    condition: Condition
    columns: frozenset[ColumnKey] | None


@dataclass(frozen=True)
class Scope:
    """Where an expression is evaluated: the row it reads, the filters around it, and the variables it can see."""

    row_table: str | None = None
    filters: tuple[ContextFilter, ...] = ()
    variables: dict[str, tuple[dax.Node, Scope]] = field(default_factory=dict)
    depth: int = 0


@dataclass
class Aggregate:
    alias: str
    sql: exp.Expr
    type: str


@dataclass
class BaseQuery:
    """The aggregates that read the rows of one table, and the tables they need joined to it."""

    aggregates: dict[str, Aggregate] = field(default_factory=dict)
    tables: set[str] = field(default_factory=set)


class MeasureCompiler:
    """Compiles measures of one model. Aggregates are collected per base table, so each table is read once."""

    def __init__(self, model: SemanticModel) -> None:
        self.model = model
        self.bases: dict[str, BaseQuery] = {}
        # Columns whose outside filter a measure replaces: grouping by them would repeat the same number.
        self.replaced_columns: set[ColumnKey] = set()

    def measure(self, name: str, scope: Scope | None = None) -> Value:
        measure = self.model.measures.get(name.casefold())
        if measure is None:
            raise UnsupportedDax(f"the model has no measure `[{name}]`")
        around = scope or Scope()
        inner = _deeper(replace(around, row_table=None, variables={}))
        try:
            return self._scalar(dax.parse_dax(measure.formula), inner)
        except UnsupportedDax as error:
            if scope is None:
                raise
            raise UnsupportedDax(f"it uses `[{measure.name}]`, refused because {error}") from error

    def column(self, column: ModelColumn, scope: Scope | None = None) -> Value:
        """The value of a column on a row of its table, following the formula of a calculated column."""
        self.model.source(column.table)
        if column.type is None:
            raise UnsupportedDax(f"`{column.table}[{column.name}]` has a data type nao cannot translate")
        if column.formula is not None:
            inner = _deeper(Scope(row_table=column.table, depth=scope.depth if scope else 0))
            value = self._scalar(dax.parse_dax(column.formula), inner)
            if value.type not in (column.type, "blank"):
                raise UnsupportedDax(f"`{column.table}[{column.name}]` converts its result to another type")
            return value
        if not column.source_column:
            raise UnsupportedDax(f"`{column.table}[{column.name}]` has no warehouse column")
        table = self.model.table(column.table)
        sql = exp.column(self.model.source(column.table).column(column.source_column), table=table.id, quoted=True)
        return Value(sql, column.type, tables=frozenset({column.table}))

    def _scalar(self, node: dax.Node, scope: Scope) -> Value:
        match node:
            case dax.Number(value):
                return Value(exp.Literal.number(value), "number", float(value))
            case dax.Text(value):
                return Value(exp.Literal.string(value), "text", value)
            case dax.Boolean(value):
                return Value(exp.Boolean(this=value), "boolean", value)
            case dax.Negative(operand):
                return self._negative(self._scalar(operand, scope))
            case dax.Column(table, name):
                return self._row_column(self.model.column(table, name), scope)
            case dax.Bracket(name):
                return self._bracket(name, scope)
            case dax.Name(name):
                definition, inner = self._variable(name, scope)
                return self._scalar(definition, inner)
            case dax.Variables(definitions, result):
                return self._scalar(result, _with_variables(definitions, scope))
            case dax.Binary(symbol, left, right) if symbol in ("+", "-", "*", "/"):
                return _arithmetic(symbol, self._number(left, scope), self._number(right, scope))
            case dax.Binary("&", left, right):
                return self._concatenate(left, right, scope)
            case dax.Call(function, arguments):
                return self._call(function, arguments, scope)
        raise UnsupportedDax("it uses a condition or a list where nao expects a value")

    def _call(self, function: str, arguments: tuple[dax.Node, ...], scope: Scope) -> Value:
        match function, arguments:
            case "BLANK", ():
                return Value(exp.null(), "blank")
            case "IF", (condition, then, *otherwise) if len(otherwise) <= 1:
                branches = [(self._condition(condition, scope), self._scalar(then, scope))]
                return _case(branches, self._scalar(otherwise[0], scope) if otherwise else None)
            case "SWITCH", (subject, *cases) if len(cases) >= 2:
                return self._switch(subject, cases, scope)
            case "DIVIDE", (numerator, denominator, *alternate) if len(alternate) <= 1:
                return self._divide(numerator, denominator, alternate, scope)
            case "COALESCE", (_, _, *_):
                values = [self._scalar(argument, scope) for argument in arguments]
                return Value(
                    exp.Coalesce(this=values[0].sql, expressions=[value.sql for value in values[1:]]),
                    _common_type(values),
                    tables=_tables(*values),
                )
            case "ABS", (operand,):
                value = self._number(operand, scope)
                return Value(exp.Abs(this=value.sql), "number", tables=value.tables)
            case "UPPER" | "LOWER", (operand,):
                value = self._typed(operand, "text", scope)
                wrapper = exp.Upper if function == "UPPER" else exp.Lower
                return Value(wrapper(this=value.sql), "text", tables=value.tables)
            case "DATE", (dax.Number(year), dax.Number(month), dax.Number(day)):
                return _date_literal(year, month, day)
            case "RELATED", (dax.Column(table, name),):
                return self._related(self.model.column(table, name), scope)
            case "CALCULATE", (expression, *filters):
                return self._calculate(expression, filters, scope)
            case "COUNTROWS", _ if len(arguments) == 1:
                base, conditions = self._rows(arguments[0], scope)
                return self._aggregate(base, "COUNTROWS", None, conditions, scope)
            case _, (dax.Column(table, name),) if function in COLUMN_AGGREGATIONS:
                column = self.model.column(table, name)
                return self._aggregate(column.table, function, self.column(column, scope), [], scope)
            case _, (rows, expression) if function in ROW_AGGREGATIONS:
                base, conditions = self._rows(rows, scope)
                value = self._scalar(expression, replace(scope, row_table=base))
                return self._aggregate(base, ROW_AGGREGATIONS[function], value, conditions, scope)
        raise UnsupportedDax(f"it uses `{function}` in a way nao cannot translate")

    def _bracket(self, name: str, scope: Scope) -> Value:
        if scope.row_table is not None:
            columns = self.model.table(scope.row_table).columns
            if name.casefold() in columns:
                return self.column(columns[name.casefold()], scope)
            raise UnsupportedDax(f"it reads `[{name}]` for each row, which changes the filters of the measure")
        return self.measure(name, scope)

    def _row_column(self, column: ModelColumn, scope: Scope) -> Value:
        if scope.row_table is None:
            raise UnsupportedDax(f"it reads `{column.table}[{column.name}]` outside of an aggregation")
        if column.table.casefold() != scope.row_table.casefold():
            raise UnsupportedDax(f"it reads `{column.table}[{column.name}]` without RELATED")
        return self.column(column, scope)

    def _related(self, column: ModelColumn, scope: Scope) -> Value:
        if scope.row_table is None:
            raise UnsupportedDax("it uses RELATED outside of a row")
        self.model.path(self.model.table(scope.row_table).name, column.table)
        return self.column(column, scope)

    def _variable(self, name: str, scope: Scope) -> tuple[dax.Node, Scope]:
        if name.casefold() not in scope.variables:
            raise UnsupportedDax(f"it uses the table or name `{name}` where nao expects a value")
        definition, inner = scope.variables[name.casefold()]
        is_constant = isinstance(definition, dax.Number | dax.Text | dax.Boolean)
        if not is_constant and inner.row_table != scope.row_table:
            raise UnsupportedDax(f"the variable `{name}` is computed outside of the rows that use it")
        return definition, _deeper(replace(inner, depth=scope.depth))

    def _concatenate(self, left: dax.Node, right: dax.Node, scope: Scope) -> Value:
        values = [self._typed(node, "text", scope) for node in (left, right)]
        parts: list[exp.Expr] = [_or_default(value) for value in values]
        return Value(exp.Concat(expressions=parts, safe=True), "text", tables=_tables(*values))

    def _switch(self, subject: dax.Node, cases: list[dax.Node], scope: Scope) -> Value:
        """SWITCH compares like `==`: a blank matches neither 0 nor an empty text."""
        otherwise = self._scalar(cases[-1], scope) if len(cases) % 2 else None
        branches = []
        for match, result in zip(cases[0::2], cases[1::2], strict=False):
            condition = match if subject == dax.Boolean(True) else dax.Binary("==", subject, match)
            branches.append((self._condition(condition, scope), self._scalar(result, scope)))
        return _case(branches, otherwise)

    def _divide(self, numerator: dax.Node, denominator: dax.Node, alternate: list[dax.Node], scope: Scope) -> Value:
        quotient = _arithmetic("/", self._number(numerator, scope), self._number(denominator, scope))
        if not alternate:
            return quotient
        divisor = self._number(denominator, scope)
        fallback = self._number(alternate[0], scope)
        is_zero = Condition(exp.EQ(this=_or_default(divisor), expression=exp.Literal.number(0)), divisor.tables)
        return _case([(is_zero, fallback)], quotient)

    def _negative(self, value: Value) -> Value:
        if value.type != "number":
            raise UnsupportedDax("it changes the sign of something that is not a number")
        literal = -value.literal if isinstance(value.literal, float) else None
        return Value(exp.Neg(this=_grouped(value.sql)), "number", literal, value.tables)

    def _number(self, node: dax.Node, scope: Scope) -> Value:
        return self._typed(node, "number", scope)

    def _typed(self, node: dax.Node, expected: str, scope: Scope) -> Value:
        value = self._scalar(node, scope)
        if value.type == "blank":
            return replace(value, sql=exp.cast(exp.null(), SQL_TYPES[expected]), type=expected)
        if value.type != expected:
            raise UnsupportedDax(f"it uses a {value.type} where nao expects a {expected}")
        return value

    def _condition(self, node: dax.Node, scope: Scope, *, negated: bool = False) -> Condition:
        """`negated` is pushed down to the comparisons, because SQL's NOT keeps the NULL that DAX reads as false."""
        match node:
            case dax.Not(operand) | dax.Call("NOT", (operand,)):
                return self._condition(operand, scope, negated=not negated)
            case dax.Binary("&&" | "||" as symbol, left, right):
                return self._both(symbol == "&&", left, right, scope, negated)
            case dax.Call("AND" | "OR" as function, (left, right)):
                return self._both(function == "AND", left, right, scope, negated)
            case dax.Boolean(value):
                return Condition(
                    exp.EQ(this=exp.Literal.number(1), expression=exp.Literal.number(int(value != negated)))
                )
            case dax.Call("ISBLANK", (operand,)):
                value = self._scalar(operand, scope)
                return Condition(_is_null(value.sql, not negated), value.tables)
            case dax.Binary("IN", subject, dax.Members(members)):
                return self._membership(self._scalar(subject, scope), members, scope, negated)
            case dax.Binary(symbol, left, right) if symbol in COMPARISONS or symbol == "==":
                return self._comparison(symbol, self._scalar(left, scope), self._scalar(right, scope), negated)
            case dax.Name(name):
                definition, inner = self._variable(name, scope)
                return self._condition(definition, inner, negated=negated)
            case dax.Variables(definitions, result):
                return self._condition(result, _with_variables(definitions, scope), negated=negated)
        value = self._scalar(node, scope)
        if value.type != "boolean":
            raise UnsupportedDax(f"it uses a {value.type} as a condition")
        return self._comparison("=", value, Value(exp.true(), "boolean", True), negated)

    def _both(self, is_and: bool, left: dax.Node, right: dax.Node, scope: Scope, negated: bool) -> Condition:
        sides = [self._condition(node, scope, negated=negated) for node in (left, right)]
        joined = exp.and_ if is_and != negated else exp.or_
        return Condition(joined(*(side.sql for side in sides)), _tables(*sides))

    def _membership(self, subject: Value, members: tuple[dax.Node, ...], scope: Scope, negated: bool) -> Condition:
        values = [self._scalar(member, scope) for member in members]
        if not values or any(value.literal is None or value.type != subject.type for value in values):
            raise UnsupportedDax("it uses IN with something else than a list of constants")
        listed = exp.In(this=_text_key(subject), expressions=[_text_key(value) for value in values])
        sql = exp.or_(exp.not_(listed), _is_null(subject.sql, True)) if negated else listed
        return Condition(sql, subject.tables)

    def _comparison(self, symbol: str, left: Value, right: Value, negated: bool) -> Condition:
        if left.literal is not None and right.literal is None:
            left, right, symbol = right, left, MIRRORED.get(symbol, symbol)
        strict = symbol == "=="
        symbol = "=" if strict else symbol
        symbol = OPPOSITES[symbol] if negated else symbol
        if left.type == "blank":
            left, right = right, left
            symbol = MIRRORED[symbol]
        if left.type == "blank":
            raise UnsupportedDax("it compares two blanks")
        if right.type == "blank":
            if strict:
                return Condition(_is_null(left.sql, symbol == "="), left.tables)
            right = _literal(BLANK_EQUIVALENTS[left.type], left.type)
        if left.type != right.type:
            raise UnsupportedDax(f"it compares a {left.type} with a {right.type}")
        if left.type in ("text", "boolean") and symbol not in ("=", "<>"):
            raise UnsupportedDax(f"it orders {left.type} values, which depends on the warehouse")
        build, compare = COMPARISONS[symbol]
        tables = _tables(left, right)
        if right.literal is not None:
            sql = build(this=_text_key(left), expression=_text_key(right))
            blank_matches = symbol == "<>" if strict else compare(BLANK_EQUIVALENTS[left.type], right.literal)
            return Condition(exp.or_(sql, _is_null(left.sql, True)) if blank_matches else sql, tables)
        if strict or left.type in ("date", "boolean"):
            raise UnsupportedDax(f"it compares two computed {left.type} values")
        return Condition(build(this=_or_default(left, fold=True), expression=_or_default(right, fold=True)), tables)

    def _calculate(self, expression: dax.Node, arguments: list[dax.Node], scope: Scope) -> Value:
        if scope.row_table is not None:
            raise UnsupportedDax("it uses CALCULATE for each row")
        added = [self._context_filter(argument, scope) for argument in arguments]
        kept = scope.filters
        for new in added:
            if new.columns is not None:
                kept = tuple(existing for existing in kept if not _replaces(new.columns, existing))
                self.replaced_columns |= new.columns
        return self._scalar(expression, replace(scope, filters=(*kept, *added)))

    def _context_filter(self, node: dax.Node, scope: Scope) -> ContextFilter:
        match node:
            case dax.Call("KEEPFILTERS", (inner,)):
                return replace(self._context_filter(inner, scope), columns=None)
            case dax.Call("FILTER", (dax.Call("ALL", columns), condition)) if columns:
                allowed = {self._column_key(column) for column in columns if isinstance(column, dax.Column)}
                if len(allowed) != len(columns):
                    raise UnsupportedDax("it removes the filters of a whole table with ALL")
                return self._column_filter(condition, scope, allowed)
            case dax.Call("FILTER", (rows, _)) if isinstance(rows, dax.Name | dax.Table | dax.Call):
                _, conditions = self._rows(node, scope)
                return ContextFilter(_all(conditions), None)
            case dax.Call(function, _) if function not in ("AND", "OR", "NOT", "ISBLANK"):
                raise UnsupportedDax(f"it changes the filters with `{function}`")
        return self._column_filter(node, scope, None)

    def _column_filter(self, node: dax.Node, scope: Scope, allowed: set[ColumnKey] | None) -> ContextFilter:
        columns = {self._column_key(item) for item in dax.walk(node) if isinstance(item, dax.Column)}
        tables = {table for table, _ in columns}
        if len(tables) != 1 or (allowed is not None and not columns <= allowed):
            raise UnsupportedDax("one of its filters does not read the columns of exactly one table")
        condition = self._condition(node, replace(scope, row_table=next(iter(tables))))
        return ContextFilter(condition, frozenset(allowed or columns))

    def _column_key(self, node: dax.Column) -> ColumnKey:
        column = self.model.column(node.table, node.name)
        return column.table, column.name

    def _rows(self, node: dax.Node, scope: Scope) -> tuple[str, list[Condition]]:
        match node:
            case dax.Table(name) | dax.Name(name) if name.casefold() not in scope.variables:
                return self.model.table(name).name, []
            case dax.Call("FILTER", (rows, condition)):
                base, conditions = self._rows(rows, scope)
                return base, [*conditions, self._condition(condition, replace(scope, row_table=base))]
        raise UnsupportedDax("it computes over a table nao cannot translate")

    def _aggregate(
        self, base: str, function: str, value: Value | None, conditions: list[Condition], scope: Scope
    ) -> Value:
        if scope.row_table is not None:
            raise UnsupportedDax(f"it uses `{function}` for each row")
        self.model.source(base)
        condition = _all([*(item.condition for item in scope.filters), *conditions])
        tables = _tables(condition, *([value] if value else []))
        for table in sorted(tables):
            self.model.path(base, table)
        sql = _aggregate_sql(function, value, condition.sql if scope.filters or conditions else None)
        kind = value.type if value and function in ("MIN", "MAX") else "number"
        query = self.bases.setdefault(base, BaseQuery())
        query.tables |= tables
        total = sum(len(existing.aggregates) for existing in self.bases.values())
        aggregate = query.aggregates.setdefault(sql.sql(), Aggregate(f"a{total + 1}", sql, kind))
        return Value(exp.column(aggregate.alias, quoted=True), kind)


def _aggregate_sql(function: str, value: Value | None, condition: exp.Expr | None) -> exp.Expr:
    def counted(sql: exp.Expr) -> exp.Expr:
        return exp.Case().when(condition.copy(), sql) if condition is not None else sql

    def blank_when_zero(count: exp.Expr) -> exp.Expr:
        return exp.Nullif(this=count, expression=exp.Literal.number(0))

    if value is None:
        rows = exp.Star() if condition is None else counted(exp.Literal.number(1))
        return blank_when_zero(exp.Count(this=rows))
    if function in ("COUNT", "COUNTA"):
        return blank_when_zero(exp.Count(this=counted(value.sql)))
    if function in ("DISTINCTCOUNT", "DISTINCTCOUNTNOBLANK"):
        distinct: exp.Expr = exp.Count(this=exp.Distinct(expressions=[counted(_text_key(value))]))
        if function == "DISTINCTCOUNT":
            is_blank = _is_null(value.sql, True)
            blank = exp.and_(condition.copy(), is_blank) if condition is not None else is_blank
            one, zero = exp.Literal.number(1), exp.Literal.number(0)
            distinct = exp.Add(this=distinct, expression=exp.Max(this=exp.Case().when(blank, one).else_(zero)))
        return blank_when_zero(distinct)
    if value.type != "number" and not (value.type == "date" and function in ("MIN", "MAX")):
        raise UnsupportedDax(f"it uses `{function}` on a {value.type}")
    if function == "AVERAGE":
        return exp.Avg(this=counted(exp.cast(value.sql, "double")))
    return {"SUM": exp.Sum, "MIN": exp.Min, "MAX": exp.Max}[function](this=counted(value.sql))


def _arithmetic(symbol: str, left: Value, right: Value) -> Value:
    tables = _tables(left, right)
    if symbol == "*":
        return Value(exp.Mul(this=_grouped(left.sql), expression=_grouped(right.sql)), "number", tables=tables)
    if symbol == "/":
        divisor = exp.Nullif(this=right.sql, expression=exp.Literal.number(0))
        return Value(exp.Div(this=exp.cast(left.sql, "double"), expression=divisor), "number", tables=tables)
    build = exp.Add if symbol == "+" else exp.Sub
    total = _grouped(build(this=_or_default(left), expression=_grouped(_or_default(right))))
    if left.literal is not None or right.literal is not None:
        return Value(total, "number", tables=tables)
    both_blank = exp.and_(_is_null(left.sql, True), _is_null(right.sql, True))
    return Value(exp.Case().when(both_blank, exp.null()).else_(total), "number", tables=tables)


def _case(branches: list[tuple[Condition, Value]], otherwise: Value | None) -> Value:
    values = [value for _, value in branches] + ([otherwise] if otherwise else [])
    case = exp.Case()
    for condition, value in branches:
        case = case.when(condition.sql, value.sql)
    if otherwise is not None:
        case = case.else_(otherwise.sql)
    return Value(case, _common_type(values), tables=_tables(*(condition for condition, _ in branches), *values))


def _common_type(values: list[Value]) -> str:
    types = {value.type for value in values} - {"blank"}
    if len(types) != 1 or "boolean" in types:
        raise UnsupportedDax("its branches return different types" if len(types) > 1 else "it returns no usable value")
    return types.pop()


def _text_key(value: Value) -> exp.Expr:
    """Power BI ignores case when it compares text, warehouses usually do not."""
    if value.type != "text":
        return value.sql
    return exp.Literal.string(value.literal.lower()) if isinstance(value.literal, str) else exp.Lower(this=value.sql)


def _or_default(value: Value, *, fold: bool = False) -> exp.Expr:
    sql = _text_key(value) if fold else value.sql
    if value.literal is not None:
        return sql
    return exp.Coalesce(this=sql, expressions=[_literal(BLANK_EQUIVALENTS[value.type], value.type).sql])


def _literal(value: object, kind: str) -> Value:
    if isinstance(value, datetime.date):
        return Value(exp.cast(exp.Literal.string(value.isoformat()), "date"), "date", value)
    if isinstance(value, bool):
        return Value(exp.Boolean(this=value), "boolean", value)
    if isinstance(value, float):
        return Value(exp.Literal.number(int(value) if value.is_integer() else value), "number", value)
    return Value(exp.Literal.string(str(value)), kind, value)


def _date_literal(year: str, month: str, day: str) -> Value:
    try:
        return _literal(datetime.date(int(year), int(month), int(day)), "date")
    except ValueError as error:
        raise UnsupportedDax(f"it uses the date {year}-{month}-{day}, which does not exist") from error


def _is_null(sql: exp.Expr, expected: bool) -> exp.Expr:
    check = exp.Is(this=_grouped(sql), expression=exp.null())
    return check if expected else exp.not_(check)


def _grouped(sql: exp.Expr) -> exp.Expr:
    needs_no_parentheses = isinstance(sql, exp.Column | exp.Literal | exp.Func | exp.Paren)
    return sql.copy() if needs_no_parentheses else exp.paren(sql)


def _all(conditions: list[Condition]) -> Condition:
    if not conditions:
        return Condition(exp.true())
    return Condition(exp.and_(*(condition.sql for condition in conditions)), _tables(*conditions))


def _replaces(columns: frozenset[ColumnKey], existing: ContextFilter) -> bool:
    if existing.columns is None:
        raise UnsupportedDax("it replaces part of a filter that applies to whole rows")
    if existing.columns.isdisjoint(columns):
        return False
    if not existing.columns <= columns:
        raise UnsupportedDax("it replaces part of a filter on several columns")
    return True


def _with_variables(definitions: tuple[tuple[str, dax.Node], ...], scope: Scope) -> Scope:
    for name, definition in definitions:
        scope = replace(scope, variables={**scope.variables, name: (definition, scope)})
    return scope


def _deeper(scope: Scope) -> Scope:
    if scope.depth >= MAX_DEPTH:
        raise UnsupportedDax("its formulas refer to each other in a loop")
    return replace(scope, depth=scope.depth + 1)


def _tables(*items: Value | Condition) -> frozenset[str]:
    return frozenset().union(*(item.tables for item in items))
