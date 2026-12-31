"""Apache Ossie models as a semantic layer: the same interface as MetricFlow, compiled by nao."""

from __future__ import annotations

import datetime
import difflib
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

from nao_core.semantic_layer.metricflow import (
    DimensionInfo,
    MetricInfo,
    SemanticLayerError,
    SemanticQuery,
    SemanticQueryError,
    parse_time,
)

from .document import Expression, read_document
from .expressions import GRAINS, OSSIE_DIALECTS, UnsupportedOssie, truncate
from .model import Dimension, Formula, Metric, OssieModel, Step

METRIC_TIME = "metric_time"
# PostgreSQL gives a NULL the type text when no branch before it has a type, then refuses to stack a number on it.
UNTYPED_NULL_DIALECTS = ("postgres", "redshift")
TEMPLATE = re.compile(r"\{\{\s*(.*?)\s*\}\}")
DIMENSION_CALL = re.compile(
    r"^(?:Dimension|TimeDimension)\(\s*(['\"])(\w+)\1\s*(?:,\s*(['\"])(\w+)\3\s*)?\)(?:\.grain\(\s*(['\"])(\w+)\5\s*\))?$"
)


@dataclass(frozen=True)
class UnsupportedItem:
    """A metric or a field of the model that nao cannot run, with the reason."""

    name: str
    kind: str
    definition: str
    reason: str


@dataclass(frozen=True)
class GroupItem:
    """What to group or filter by. `dimension` is None for `metric_time`, which each metric reads on its own dataset."""

    name: str
    dimension: Dimension | None
    grain: str | None


@dataclass(frozen=True)
class QueryFilter:
    """A `where` condition, whose columns are placeholders named after the dimensions they stand for."""

    text: str
    condition: exp.Expr
    items: dict[str, GroupItem]


_LAYERS: dict[tuple[Path, str], tuple[int, OssieSemanticLayer]] = {}


class OssieSemanticLayer:
    """An Ossie model, able to describe itself and compile queries for one warehouse."""

    def __init__(self, model: OssieModel) -> None:
        self.model = model
        self._described: tuple[list[MetricInfo], list[DimensionInfo], list[UnsupportedItem]] | None = None

    @classmethod
    def load(cls, path: Path, database_type: str) -> OssieSemanticLayer:
        """Read the Ossie file, reusing the parsed model until the file changes on disk."""
        resolved = path.resolve()
        if not resolved.is_file():
            raise SemanticLayerError(f"Ossie file not found at {resolved}. Check `semantic_layer.manifest_path`.")
        key = (resolved, ossie_dialect_for(database_type))
        modified = resolved.stat().st_mtime_ns
        cached = _LAYERS.get(key)
        if cached is None or cached[0] != modified:
            cached = (modified, cls(OssieModel(read_document(resolved), key[1])))
            _LAYERS[key] = cached
        return cached[1]

    @property
    def instructions(self) -> str | None:
        return self.model.document.ai_notes.get("instructions")

    def list_metrics(self) -> list[MetricInfo]:
        return self._describe()[0]

    def list_dimensions(self) -> list[DimensionInfo]:
        return self._describe()[1]

    def list_unsupported(self) -> list[UnsupportedItem]:
        return self._describe()[2]

    def compile(self, query: SemanticQuery) -> str:
        """Compile a semantic query to SQL without executing it."""
        if not query.metrics:
            raise SemanticQueryError("A semantic query needs at least one metric.")
        try:
            return _QueryBuilder(self.model, query).build()
        except UnsupportedOssie as error:
            raise SemanticQueryError(f"nao cannot run this query: {error}.") from error

    def _describe(self) -> tuple[list[MetricInfo], list[DimensionInfo], list[UnsupportedItem]]:
        if self._described is None:
            unsupported: list[UnsupportedItem] = []
            dimensions = [
                _dimension_info(name, dimension)
                for name, dimension in sorted(self.model.dimensions.items())
                if not dimension.field.is_hidden
                and _supports(
                    lambda dimension=dimension: _check_dimension(self.model, dimension),
                    unsupported,
                    (name, "dimension", dimension.field.expression),
                )
            ]
            queryable = [dimension.name for dimension in dimensions]
            metrics = [
                _metric_info(self.model, name, metric, queryable)
                for name, metric in sorted(self.model.metrics.items())
                if not metric.metric.is_hidden
                and _supports(
                    lambda name=name: self.model.formula(name),
                    unsupported,
                    (name, "metric", metric.metric.expression),
                )
            ]
            self._described = (metrics, dimensions, unsupported)
        return self._described


def ossie_dialect_for(database_type: str) -> str:
    dialect = OSSIE_DIALECTS.get(database_type)
    if dialect is None:
        supported = ", ".join(sorted(OSSIE_DIALECTS))
        raise SemanticLayerError(
            f"nao cannot run Ossie metrics on `{database_type}` databases. Supported types: {supported}."
        )
    return dialect


class _QueryBuilder:
    """One branch per home dataset, each grouped by the same dimensions, then folded into one row per group."""

    def __init__(self, model: OssieModel, query: SemanticQuery) -> None:
        self.model = model
        self.dialect = model.dialect
        self.query = query
        self.formulas = {name.lower(): self._formula(name) for name in query.metrics}
        self.group_by = list({item.name: item for item in map(self._group_item, query.group_by)}.values())
        self.filters = [self._filter(text) for text in query.where]
        self.start = parse_time(query.start_time, "start_time")
        self.end = parse_time(query.end_time, "end_time")

    def build(self) -> str:
        homes = list(dict.fromkeys(home for formula in self.formulas.values() for home in formula.homes))
        select = self._single_branch(homes[0]) if len(homes) == 1 else self._stacked_branches(homes)
        names = [*(item.name for item in self.group_by), *self.formulas]
        for item in self.query.order_by:
            name = item.removeprefix("-").lower()
            if name not in names:
                raise SemanticQueryError(f"Cannot order by `{name}`: add it to metrics or group_by first.")
            select = select.order_by(exp.Ordered(this=_quoted(name), desc=item.startswith("-")))
        if self.query.limit is not None:
            select = select.limit(self.query.limit)
        return select.sql(dialect=self.dialect, pretty=True)

    def _single_branch(self, home: str) -> exp.Select:
        metrics = [
            exp.alias_(formula.fill([component.sql for component in formula.components]), name, quoted=True)
            for name, formula in self.formulas.items()
        ]
        return self._branch(home, metrics)

    def _stacked_branches(self, homes: list[str]) -> exp.Select:
        """Stacking keeps the groups of every branch, and never joins two sets of rows to each other."""
        components = {
            (name, index): component
            for name, formula in self.formulas.items()
            for index, component in enumerate(formula.components)
        }
        aliases = {key: f"component_{position}" for position, key in enumerate(components)}
        tables = {home: f"nao_branch_{position}" for position, home in enumerate(homes)}
        folded = exp.select(*(_quoted(item.name) for item in self.group_by))
        for name, formula in self.formulas.items():
            values = [_fold(component.sql, aliases[name, index]) for index, component in enumerate(formula.components)]
            folded = folded.select(exp.alias_(formula.fill(values), name, quoted=True))
        stacked = [
            exp.select(
                *(_quoted(item.name) for item in self.group_by),
                *(
                    _quoted(aliases[key])
                    if component.home == home
                    else exp.alias_(self._null_of(tables[component.home], aliases[key]), aliases[key], quoted=True)
                    for key, component in components.items()
                ),
            ).from_(exp.to_identifier(tables[home], quoted=True))
            for home in homes
        ]
        folded = folded.from_(exp.union(*stacked, distinct=False).subquery("stacked"))
        if self.group_by:
            folded = folded.group_by(*(_quoted(item.name) for item in self.group_by))
        for home in homes:
            own = [
                exp.alias_(component.sql.copy(), aliases[key], quoted=True)
                for key, component in components.items()
                if component.home == home
            ]
            folded = folded.with_(exp.to_identifier(tables[home], quoted=True), as_=self._branch(home, own))
        return folded

    def _null_of(self, table: str, column: str) -> exp.Expr:
        if self.dialect not in UNTYPED_NULL_DIALECTS:
            return exp.null()
        empty = exp.select(_quoted(column)).from_(exp.to_identifier(table, quoted=True)).where("1 = 0")
        return empty.subquery()

    def _branch(self, home: str, columns: list[exp.Expr]) -> exp.Select:
        steps: dict[str, Step] = {}
        groups = [(item, self._item_sql(item, home, steps)) for item in self.group_by]
        conditions = [self._filter_sql(item, home, steps) for item in self.filters]
        conditions += self._time_bounds(home, steps)
        select = exp.select(*(exp.alias_(sql, item.name, quoted=True) for item, sql in groups), *columns)
        select = select.from_(self.model.table(home))
        for step in steps.values():
            select = select.join(self.model.table(step.end), on=self.model.join_condition(step), join_type="left")
        if conditions:
            select = select.where(*(exp.paren(condition) for condition in conditions))
        return select.group_by(*(sql.copy() for _, sql in groups)) if groups else select

    def _item_sql(self, item: GroupItem, home: str, steps: dict[str, Step]) -> exp.Expr:
        dimension = item.dimension or self._metric_time(home)
        path = _path(self.model, home, dimension, item.name)
        steps.update({step.end: step for step in path if step.end not in steps})
        sql = self.model.field(dimension)
        return truncate(sql, item.grain, self.dialect) if item.grain else sql

    def _metric_time(self, home: str) -> Dimension:
        dimension = self.model.date_field(home)
        if dimension is None:
            raise UnsupportedOssie(
                f"`{home}` does not have exactly one date field, so `{METRIC_TIME}`, start_time and end_time are "
                "undefined for its metrics. Name a date dimension in group_by or where instead"
            )
        return dimension

    def _filter_sql(self, item: QueryFilter, home: str, steps: dict[str, Step]) -> exp.Expr:
        values = {name: self._item_sql(group, home, steps) for name, group in item.items.items()}
        return item.condition.copy().transform(
            lambda node: exp.paren(values[node.name].copy()) if isinstance(node, exp.Column) else node
        )

    def _time_bounds(self, home: str, steps: dict[str, Step]) -> list[exp.Expr]:
        day = GroupItem(METRIC_TIME, None, "day")
        bounds: list[tuple[datetime.datetime | None, type[exp.Binary]]] = [(self.start, exp.GTE), (self.end, exp.LTE)]
        return [
            comparison(
                this=self._item_sql(day, home, steps),
                expression=exp.cast(exp.Literal.string(limit.date().isoformat()), "date"),
            )
            for limit, comparison in bounds
            if limit is not None
        ]

    def _formula(self, name: str) -> Formula:
        if name.lower() not in self.model.metrics:
            raise SemanticQueryError(f"Unknown metric `{name}`.{_suggest(name, self.model.metrics)}")
        try:
            return self.model.formula(name.lower())
        except UnsupportedOssie as error:
            raise UnsupportedOssie(f"the metric `{name}` is not supported: {error}") from error

    def _group_item(self, requested: str) -> GroupItem:
        name = requested.lower()
        dimensions = self.model.dimensions
        if name == METRIC_TIME:
            return GroupItem(name, None, "day")
        if name in dimensions:
            return GroupItem(name, dimensions[name], None)
        base, _, grain = name.rpartition("__")
        if grain in GRAINS and base == METRIC_TIME:
            return GroupItem(name, None, grain)
        if grain in GRAINS and base in dimensions:
            if not dimensions[base].field.is_date:
                raise SemanticQueryError(f"`{base}` is not a date, so it has no `{grain}` granularity.")
            return GroupItem(name, dimensions[base], grain)
        raise SemanticQueryError(f"Unknown dimension `{requested}`.{_suggest(name, [*dimensions, METRIC_TIME])}")

    def _filter(self, text: str) -> QueryFilter:
        items: dict[str, GroupItem] = {}

        def name_dimension(match: re.Match[str]) -> str:
            call = DIMENSION_CALL.match(match.group(1))
            if call is None:
                raise SemanticQueryError(
                    f"`{match.group(0)}` is not supported on Ossie models: use Dimension('dataset__field') or "
                    "TimeDimension('dataset__field', 'day')."
                )
            grain = call.group(4) or call.group(6)
            placeholder = f"nao_dimension_{len(items)}"
            items[placeholder] = self._group_item(f"{call.group(2)}__{grain}" if grain else call.group(2))
            return placeholder

        sql = TEMPLATE.sub(name_dimension, text)
        try:
            condition = sqlglot.parse_one(sql, read=self.dialect, into=exp.Condition)
        except SqlglotError as error:
            raise SemanticQueryError(f"Invalid filter `{text}`: {error}") from error
        if condition.find(exp.Query, exp.AggFunc, exp.Window):
            raise SemanticQueryError(f"Invalid filter `{text}`: subqueries and aggregates are not supported.")
        if not items or any(column.name not in items for column in condition.find_all(exp.Column)):
            raise SemanticQueryError(
                f"Invalid filter `{text}`: reference fields as {{{{ Dimension('dataset__field') }}}}."
            )
        return QueryFilter(text, condition, items)


def _path(model: OssieModel, home: str, dimension: Dimension, name: str) -> list[Step]:
    try:
        return model.path(home, dimension.dataset.name)
    except UnsupportedOssie as error:
        raise UnsupportedOssie(f"`{name}` does not apply to every metric of the query: {error}") from error


def _fold(aggregate: exp.Expr, alias: str) -> exp.Expr:
    """A group missing from a branch takes the value of an aggregate over no rows: 0 for a count, else NULL."""
    value = exp.Max(this=_quoted(alias))
    return exp.Coalesce(this=value, expressions=[exp.Literal.number(0)]) if isinstance(aggregate, exp.Count) else value


def _check_dimension(model: OssieModel, dimension: Dimension) -> None:
    model.field(dimension)
    model.table(dimension.dataset.name)


def _supports(
    check: Callable[[], object], unsupported: list[UnsupportedItem], item: tuple[str, str, Expression]
) -> bool:
    try:
        check()
    except UnsupportedOssie as error:
        name, kind, expression = item
        unsupported.append(UnsupportedItem(name, kind, _definition(expression), str(error)))
        return False
    return True


def _metric_info(model: OssieModel, name: str, metric: Metric, queryable: list[str]) -> MetricInfo:
    homes = model.formula(name).homes
    dimensions = [
        dimension
        for dimension in queryable
        if all(_reaches(model, home, model.dimensions[dimension].dataset.name) for home in homes)
    ]
    if all(model.date_field(home) for home in homes):
        dimensions.append(METRIC_TIME)
    return MetricInfo(
        name=name,
        label=metric.metric.display_name,
        description=metric.metric.description,
        type="ossie",
        expr=_definition(metric.metric.expression),
        input_metrics=[],
        semantic_models=sorted(homes),
        dimensions=sorted(dimensions),
        meta=metric.metric.ai_notes,
    )


def _dimension_info(name: str, dimension: Dimension) -> DimensionInfo:
    is_date = dimension.field.is_date
    return DimensionInfo(
        name=name,
        type="time" if is_date else "categorical",
        description=dimension.field.description,
        semantic_model=dimension.dataset.name,
        granularity="day" if is_date else None,
    )


def _reaches(model: OssieModel, start: str, end: str) -> bool:
    try:
        for step in model.path(start, end):
            model.join_condition(step)
            model.table(step.end)
    except UnsupportedOssie:
        return False
    return True


def _definition(expression: Expression) -> str:
    return expression.sql or next((entry.expression for entry in expression.dialects), "")


def _quoted(name: str) -> exp.Column:
    return exp.column(name, quoted=True)


def _suggest(name: str, known: Iterable[str]) -> str:
    close = difflib.get_close_matches(name.lower(), list(known), n=5, cutoff=0.4)
    return f" Did you mean {', '.join(f'`{match}`' for match in close)}?" if close else ""
