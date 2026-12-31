"""An Ossie model bound to one warehouse: names resolved, join paths found, metrics split into aggregates.

It follows the lowering of Ossie's wide table specification (core-spec/wide_table_semantics.md): every aggregate
reads one dataset, its home, and dimensions join to it through many-to-one steps, so no row is counted twice.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from itertools import islice
from typing import TypeVar

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

from nao_core.semantic_layer.metricflow import SemanticLayerError

from .document import OssieDataset, OssieDocument, OssieField, OssieMetric, OssieRelationship, TableSource
from .expressions import WINDOW_REASON, UnsupportedOssie, is_agg_call, translate

COMPONENT_PREFIX = "nao_component_"
SOURCE_QUALIFIER = "source"

_Item = TypeVar("_Item")


@dataclass(frozen=True)
class Dimension:
    dataset: OssieDataset
    field: OssieField


@dataclass(frozen=True)
class Metric:
    """`dataset` is None for a metric declared at the root of the model."""

    dataset: OssieDataset | None
    metric: OssieMetric


@dataclass(frozen=True)
class Component:
    """One aggregate, computed over the rows of its home dataset."""

    home: str
    sql: exp.Expr


@dataclass(frozen=True)
class Formula:
    """A metric as an expression over its components, which it reads as `nao_component_<index>`."""

    sql: exp.Expr
    components: tuple[Component, ...]

    @property
    def homes(self) -> list[str]:
        return list(dict.fromkeys(component.home for component in self.components))

    def fill(self, values: list[exp.Expr]) -> exp.Expr:
        def replace(node: exp.Expr) -> exp.Expr:
            if isinstance(node, exp.Column) and node.name.startswith(COMPONENT_PREFIX):
                return values[int(node.name.removeprefix(COMPONENT_PREFIX))].copy()
            return node

        return self.sql.copy().transform(replace)


@dataclass(frozen=True)
class Step:
    """A join that matches at most one row of `end` for each row of `start`."""

    start: str
    end: str
    start_columns: tuple[str, ...]
    end_columns: tuple[str, ...]


class OssieModel:
    def __init__(self, document: OssieDocument, dialect: str) -> None:
        self.document = document
        self.dialect = dialect
        self.datasets = {dataset.name.casefold(): dataset for dataset in document.datasets}
        self.dimensions = _by_id(
            (f"{dataset.name}__{field.name}", Dimension(dataset, field))
            for dataset in document.datasets
            for field in dataset.fields or ()
        )
        self.metrics = _by_id(
            [
                *((metric.name, Metric(None, metric)) for metric in document.metrics or ()),
                *(
                    (f"{dataset.name}__{metric.name}", Metric(dataset, metric))
                    for dataset in document.datasets
                    for metric in dataset.metrics or ()
                ),
            ]
        )
        self._steps = [step for relationship in document.relationships or () for step in self._steps_of(relationship)]
        self._formulas: dict[str, Formula | UnsupportedOssie] = {}
        self._found_paths: dict[tuple[str, str], list[list[Step]]] = {}

    def formula(self, name: str) -> Formula:
        if name not in self._formulas:
            try:
                self._formulas[name] = self._build_formula(self.metrics[name])
            except UnsupportedOssie as error:
                self._formulas[name] = error
        formula = self._formulas[name]
        if isinstance(formula, UnsupportedOssie):
            raise formula
        return formula

    def table(self, dataset_name: str) -> exp.Expr:
        """The dataset's table or query, under the dataset's name."""
        dataset = self.datasets[dataset_name.casefold()]
        alias = exp.to_identifier(dataset.name, quoted=True)
        source = dataset.source
        if isinstance(source, TableSource):
            if len(source.identifier) > 3:
                raise UnsupportedOssie(f"the source of `{dataset.name}` has more than three name parts")
            *parents, table = source.identifier
            catalog, schema = [None, None, *parents][-2:]
            return exp.table_(table, db=schema, catalog=catalog, quoted=True, alias=alias)
        if not isinstance(source, str):
            raise UnsupportedOssie(f"nao does not support the source kind `{source.get('kind')}` of `{dataset.name}`")
        try:
            if re.match(r"\s*\(*\s*(select|with)\b", source, re.IGNORECASE):
                query = sqlglot.parse_one(source, read=self.dialect).unnest()
                if isinstance(query, exp.Query):
                    return query.subquery(alias)
            table = exp.to_table(source, dialect=self.dialect)
        except SqlglotError as error:
            raise UnsupportedOssie(f"nao cannot read the source of `{dataset.name}`") from error
        return exp.alias_(table, alias, table=True)

    def field(self, dimension: Dimension) -> exp.Expr:
        """The field in terms of its source columns, qualified with the name of the dataset."""
        try:
            sql = translate(dimension.field.expression, self.dialect)
            if sql.find(exp.AggFunc, exp.Window) or any(is_agg_call(node) for node in sql.walk()):
                raise UnsupportedOssie("a field cannot aggregate rows")
            return self._qualify(sql, dimension.dataset)
        except UnsupportedOssie as error:
            name = f"{dimension.dataset.name}.{dimension.field.name}"
            raise UnsupportedOssie(f"the field `{name}` is not supported: {error}") from error

    def date_field(self, dataset_name: str) -> Dimension | None:
        """The dataset's own time axis, when it has exactly one: with several, picking one would be a guess."""
        dataset = self.datasets[dataset_name.casefold()]
        dates = [field for field in dataset.fields or () if field.is_date]
        return Dimension(dataset, dates[0]) if len(dates) == 1 else None

    def path(self, start: str, end: str) -> list[Step]:
        """The only way to join `end` to `start` without repeating the rows of `start`."""
        ends = (start.casefold(), end.casefold())
        if ends not in self._found_paths:
            self._found_paths[ends] = list(islice(self._paths(*ends, ()), 2))
        paths = self._found_paths[ends]
        if not paths:
            raise UnsupportedOssie(f"no many-to-one relationship leads from `{start}` to `{end}`")
        if len(paths) > 1:
            raise UnsupportedOssie(
                f"several relationships lead from `{start}` to `{end}`. Declare `{end}` once per role in the model"
            )
        return paths[0]

    def join_condition(self, step: Step) -> exp.Expr:
        return exp.and_(
            *(
                exp.EQ(this=self._key(step.start, start), expression=self._key(step.end, end))
                for start, end in zip(step.start_columns, step.end_columns)
            )
        )

    def _paths(self, start: str, end: str, visited: tuple[str, ...]) -> Iterator[list[Step]]:
        if start == end:
            yield []
            return
        for step in self._steps:
            if step.start == start and step.end not in (*visited, start):
                for rest in self._paths(step.end, end, (*visited, start)):
                    yield [step, *rest]

    def _steps_of(self, relationship: OssieRelationship) -> Iterator[Step]:
        start, end = relationship.from_dataset.casefold(), relationship.to.casefold()
        unknown = next((name for name in (start, end) if name not in self.datasets), None)
        if unknown is not None:
            raise SemanticLayerError(f"The relationship `{relationship.name}` names an unknown dataset `{unknown}`.")
        if start == end:
            return
        forward = Step(start, end, relationship.from_columns, relationship.to_columns)
        backward = Step(end, start, relationship.to_columns, relationship.from_columns)
        if relationship.cardinality is None:
            if self._is_key(forward.end, forward.end_columns):
                yield forward
            return
        if relationship.cardinality != "OneToMany":
            yield forward
        if relationship.cardinality != "ManyToOne":
            yield backward

    def _is_key(self, dataset_name: str, columns: tuple[str, ...]) -> bool:
        dataset = self.datasets[dataset_name]
        joined = {column.casefold() for column in columns}
        keys = [key for key in (dataset.primary_key, *(dataset.unique_keys or ())) if key]
        return any({column.casefold() for column in key} <= joined for key in keys)

    def _key(self, dataset_name: str, column: str) -> exp.Expr:
        """Keys name fields. Snowflake also exports keys that no field declares, which are source columns."""
        dataset = self.datasets[dataset_name]
        if field := _field(dataset, column):
            return _wrap(self.field(Dimension(dataset, field)))
        return _source_column(exp.column(column), dataset)

    def _build_formula(self, metric: Metric) -> Formula:
        components: list[Component] = []
        sql = self._split(metric, components).unnest()
        if not components:
            raise UnsupportedOssie("it aggregates no column")
        for home in dict.fromkeys(component.home for component in components):
            self.table(home)
        return Formula(_divide_safely(sql), tuple(components))

    def _split(self, metric: Metric, components: list[Component]) -> exp.Expr:
        """Moves every aggregate of the metric to `components`, leaving a reference in its place."""
        tree = exp.paren(translate(metric.metric.expression, self.dialect))
        if tree.find(exp.Window):
            raise UnsupportedOssie(WINDOW_REASON)
        for node in list(_outermost_aggregates(tree)):
            if is_agg_call(node):
                node.replace(self._split(self._called_metric(node, metric), components))
                continue
            reference = exp.column(f"{COMPONENT_PREFIX}{len(components)}")
            components.append(self._component(node, metric.dataset))
            node.replace(reference)
        loose = next((column for column in tree.find_all(exp.Column) if not _is_reference(column)), None)
        if loose is not None:
            raise UnsupportedOssie(f"it reads `{loose.sql()}` outside of an aggregate")
        return tree

    def _called_metric(self, call: exp.Expr, caller: Metric) -> Metric:
        """`AGG(dataset.metric)` in a model metric evaluates a metric of that dataset."""
        column = call.find(exp.Column)
        if caller.dataset is not None or column is None:
            raise UnsupportedOssie("nao does not evaluate the measures of a source with AGG")
        dataset = self.datasets.get(column.table.casefold())
        called = _metric(dataset, column.name) if dataset else None
        if called is None:
            raise UnsupportedOssie(f"`{column.sql()}` is not a metric of a dataset")
        return Metric(dataset, called)

    def _component(self, aggregate: exp.Expr, scope: OssieDataset | None) -> Component:
        homes: set[str] = set()
        function = aggregate.this if isinstance(aggregate, exp.Filter) else aggregate
        if not function.find(exp.Column):
            home = scope or self._only_dataset()
            if home is None:
                raise UnsupportedOssie("it counts rows without naming a dataset")
            homes.add(home.name)
        homes |= {self._resolve(column, scope)[0].name for column in aggregate.find_all(exp.Column)}
        if len(homes) > 1:
            raise UnsupportedOssie(f"one of its aggregates reads several datasets: {', '.join(sorted(homes))}")

        sql = _filter_as_case(aggregate.copy())
        _check_single_aggregate(sql)
        for column in list(sql.find_all(exp.Column)):
            column.replace(self._resolve(column, scope)[1])
        return Component(homes.pop(), sql)

    def _resolve(self, column: exp.Column, scope: OssieDataset | None) -> tuple[OssieDataset, exp.Expr]:
        """What a column of a metric stands for: a field, a source column, or every row for `COUNT(orders.*)`.

        Metrics should name fields, but Snowflake exports some that name source columns no field declares.
        """
        if column.args.get("db"):
            raise UnsupportedOssie(f"`{column.sql()}` is not a `dataset.field` reference")
        dataset = scope or self._dataset_of(column)
        if isinstance(column.this, exp.Star):
            return dataset, exp.Star()
        if scope is not None and column.table and not _same(column.table, scope.name):
            if not _same(column.table, SOURCE_QUALIFIER) or _field(scope, SOURCE_QUALIFIER):
                raise UnsupportedOssie(f"`{column.sql()}` is outside of the dataset `{scope.name}`")
            return scope, _source_column(column, scope)
        if field := _field(dataset, column.name):
            return dataset, _wrap(self.field(Dimension(dataset, field)))
        if _metric(dataset, column.name):
            raise UnsupportedOssie(f"it reads the metric `{column.sql()}` without AGG")
        return dataset, _source_column(column, dataset)

    def _dataset_of(self, column: exp.Column) -> OssieDataset:
        if column.table:
            if dataset := self.datasets.get(column.table.casefold()):
                return dataset
            raise UnsupportedOssie(f"`{column.sql()}` names an unknown dataset")
        owners = [dataset for dataset in self.document.datasets if _field(dataset, column.name)]
        if len(owners) != 1:
            raise UnsupportedOssie(f"`{column.name}` does not say which dataset it belongs to")
        return owners[0]

    def _only_dataset(self) -> OssieDataset | None:
        return self.document.datasets[0] if len(self.document.datasets) == 1 else None

    def _qualify(self, sql: exp.Expr, dataset: OssieDataset) -> exp.Expr:
        holder = exp.paren(sql)
        for column in list(holder.find_all(exp.Column)):
            if column.table and not _same(column.table, dataset.name):
                raise UnsupportedOssie(f"`{column.sql()}` is outside of the dataset")
            column.replace(_source_column(column, dataset))
        return holder.this


def _by_id(named: Iterable[tuple[str, _Item]]) -> dict[str, _Item]:
    """Names as nao queries spell them: lower case, with underscores for anything a template cannot hold."""
    items: dict[str, _Item] = {}
    for name, item in named:
        identifier = re.sub(r"\W", "_", name).lower()
        if identifier in items:
            raise SemanticLayerError(f"Two parts of the Ossie model are both named `{identifier}`. Rename one of them.")
        items[identifier] = item
    return items


def _same(left: str, right: str) -> bool:
    return left.casefold() == right.casefold()


def _field(dataset: OssieDataset, name: str) -> OssieField | None:
    return next((field for field in dataset.fields or () if _same(field.name, name)), None)


def _metric(dataset: OssieDataset, name: str) -> OssieMetric | None:
    return next((metric for metric in dataset.metrics or () if _same(metric.name, name)), None)


def _source_column(column: exp.Column, dataset: OssieDataset) -> exp.Column:
    return exp.Column(this=column.this.copy(), table=exp.to_identifier(dataset.name, quoted=True))


def _is_reference(column: exp.Column) -> bool:
    return column.name.startswith(COMPONENT_PREFIX)


def _wrap(sql: exp.Expr) -> exp.Expr:
    return sql if isinstance(sql, (exp.Column, exp.Literal, exp.Cast)) else exp.paren(sql)


def _divide_safely(sql: exp.Expr) -> exp.Expr:
    """A group can miss from the denominator, and one division by zero fails the whole query on most warehouses."""
    for division in list(sql.find_all(exp.Div)):
        if not isinstance(division.expression.unnest(), (exp.Literal, exp.Nullif)):
            divisor = exp.Nullif(this=division.expression.copy(), expression=exp.Literal.number(0))
            division.set("expression", divisor)
    return sql


def _aggregates(tree: exp.Expr) -> Iterator[exp.Expr]:
    return (
        node
        for node in tree.walk()
        if isinstance(node, (exp.AggFunc, exp.Filter, exp.WithinGroup)) or is_agg_call(node)
    )


def _outermost_aggregates(tree: exp.Expr) -> Iterator[exp.Expr]:
    found: set[int] = set()
    for node in _aggregates(tree):
        parent = node.parent
        while parent is not None and id(parent) not in found:
            parent = parent.parent
        if parent is None:
            found.add(id(node))
            yield node


def _check_single_aggregate(aggregate: exp.Expr) -> None:
    function = aggregate.this if isinstance(aggregate, exp.WithinGroup) else aggregate
    if any(node is not aggregate and node is not function for node in _aggregates(aggregate)):
        raise UnsupportedOssie("it nests an aggregate in another one")
    if isinstance(function.this, exp.Distinct) and len(function.this.expressions) > 1:
        raise UnsupportedOssie("it aggregates the distinct values of several columns")


def _filter_as_case(aggregate: exp.Expr) -> exp.Expr:
    """`SUM(x) FILTER (WHERE y)` as `SUM(CASE WHEN y THEN x END)`, since not every warehouse has FILTER."""
    if not isinstance(aggregate, exp.Filter):
        return aggregate
    function, condition = aggregate.this, aggregate.expression.this
    if not isinstance(function, exp.AggFunc) or is_agg_call(function):
        raise UnsupportedOssie("nao does not support FILTER on this function")
    distinct = function.this if isinstance(function.this, exp.Distinct) else None
    value = distinct.expressions[0] if distinct else function.this
    counts_rows = isinstance(value, exp.Star) or (isinstance(value, exp.Column) and isinstance(value.this, exp.Star))
    kept = exp.Case(ifs=[exp.If(this=condition, true=exp.Literal.number(1) if counts_rows else value.copy())])
    if distinct:
        distinct.set("expressions", [kept, *distinct.expressions[1:]])
    else:
        function.set("this", kept)
    return function
