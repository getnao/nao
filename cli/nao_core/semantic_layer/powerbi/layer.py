"""Power BI semantic models as a semantic layer: the same interface as MetricFlow, compiled from DAX."""

from __future__ import annotations

import difflib
import re
from collections import Counter
from collections.abc import Callable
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

from .compiler import BaseQuery, MeasureCompiler, Value
from .errors import UnsupportedDax
from .model import ModelColumn, ModelMeasure, SemanticModel

POWERBI_MODELS_RELATIVE_PATH = Path("semantics") / "powerbi"
METRIC_TIME = "metric_time"
GRAINS = ("day", "week", "month", "quarter", "year")
SQL_DIALECTS = {"mssql": "tsql", "fabric": "tsql"}
NULL_TYPES = {"number": "double", "date": "date", "text": "text"}
DEFAULT_TRUNCATION = "CAST(DATE_TRUNC('{grain}', CAST(x AS DATE)) AS DATE)"
# Weeks start on Monday everywhere. T-SQL only has DATETRUNC since SQL Server 2022, so it is spelled out.
TRUNCATIONS = {
    ("bigquery", "week"): "DATE_TRUNC(CAST(x AS DATE), ISOWEEK)",
    ("bigquery", "month"): "DATE_TRUNC(CAST(x AS DATE), MONTH)",
    ("bigquery", "quarter"): "DATE_TRUNC(CAST(x AS DATE), QUARTER)",
    ("bigquery", "year"): "DATE_TRUNC(CAST(x AS DATE), YEAR)",
    ("tsql", "week"): "DATEADD(DAY, -(DATEDIFF(DAY, '19000101', x) % 7), CAST(x AS DATE))",
    ("tsql", "month"): "DATEFROMPARTS(YEAR(x), MONTH(x), 1)",
    ("tsql", "quarter"): "DATEFROMPARTS(YEAR(x), (DATEPART(QUARTER, x) - 1) * 3 + 1, 1)",
    ("tsql", "year"): "DATEFROMPARTS(YEAR(x), 1, 1)",
}
TEMPLATE = re.compile(r"\{\{\s*(.*?)\s*\}\}")
DIMENSION_CALL = re.compile(
    r"^(?:Dimension|TimeDimension)\(\s*(['\"])(\w+)\1\s*(?:,\s*(['\"])(\w+)\3\s*)?\)(?:\.grain\(\s*(['\"])(\w+)\5\s*\))?$"
)


@dataclass(frozen=True)
class RefusedMeasure:
    model: str
    measure: str
    reason: str


@dataclass(frozen=True)
class Metric:
    model: SemanticModel
    measure: ModelMeasure


@dataclass(frozen=True)
class Dimension:
    """A column to group or filter by. `column` is None for `metric_time`, which depends on the measure's table."""

    name: str
    column: ModelColumn | None
    grain: str | None


_LAYERS: dict[tuple[Path, str | None], tuple[tuple[tuple[str, int], ...], PowerBISemanticLayer]] = {}


class PowerBISemanticLayer:
    """The synced Power BI models of a project, for one type of warehouse."""

    def __init__(self, models: list[SemanticModel], database_type: str | None) -> None:
        self.models = models
        self.dialect = SQL_DIALECTS.get(database_type or "", database_type)
        for model in models:
            model.database_type = database_type
        self._metrics = _named_metrics(models)
        self._described: tuple[list[MetricInfo], list[RefusedMeasure]] | None = None

    @classmethod
    def load(cls, folder: Path, database_type: str | None) -> PowerBISemanticLayer:
        """Read the models `nao sync` wrote, reusing the parsed ones until a file changes."""
        signature = tuple(
            sorted((str(path), path.stat().st_mtime_ns) for path in folder.glob("*/**/*.md") if path.is_file())
        )
        if not signature:
            raise SemanticLayerError(f"No Power BI semantic model found in {folder}. Run `nao sync -p powerbi`.")
        key = (folder.resolve(), database_type)
        cached = _LAYERS.get(key)
        if cached is None or cached[0] != signature:
            models = [SemanticModel.read(path) for path in sorted(folder.iterdir()) if (path / "tables").is_dir()]
            cached = (signature, cls(models, database_type))
            _LAYERS[key] = cached
        return cached[1]

    def list_metrics(self) -> list[MetricInfo]:
        return self._describe()[0]

    def list_refused(self) -> list[RefusedMeasure]:
        return self._describe()[1]

    def list_dimensions(self) -> list[DimensionInfo]:
        dimensions: dict[str, DimensionInfo] = {}
        for model in self.models:
            for name, column in _visible_dimensions(model).items():
                is_time = column.type == "date"
                dimensions.setdefault(
                    name,
                    DimensionInfo(
                        name=name,
                        type="time" if is_time else "categorical",
                        description=column.description or f"{column.table}[{column.name}]",
                        semantic_model=model.name,
                        granularity="day" if is_time else None,
                    ),
                )
        return sorted(dimensions.values(), key=lambda dimension: dimension.name)

    def compile(self, query: SemanticQuery) -> str:
        """Compile a semantic query to SQL without executing it."""
        if self.dialect is None:
            raise SemanticLayerError("The Power BI semantic layer needs a database to compile SQL for.")
        if not query.metrics:
            raise SemanticQueryError("A semantic query needs at least one metric.")
        metrics = {name: self._metric(name) for name in query.metrics}
        models = {id(metric.model): metric.model for metric in metrics.values()}
        if len(models) > 1:
            raise SemanticQueryError("The metrics belong to different Power BI models. Query each model on its own.")
        return _QueryBuilder(next(iter(models.values())), self.dialect, query).build(metrics)

    def _metric(self, name: str) -> Metric:
        if metric := self._metrics.get(name):
            return metric
        close = difflib.get_close_matches(name, self._metrics, n=5, cutoff=0.4)
        hint = f" Did you mean {', '.join(f'`{match}`' for match in close)}?" if close else ""
        raise SemanticQueryError(f"Unknown metric `{name}`.{hint}")

    def _describe(self) -> tuple[list[MetricInfo], list[RefusedMeasure]]:
        if self._described is None:
            described: list[MetricInfo] = []
            refused: list[RefusedMeasure] = []
            for name, metric in sorted(self._metrics.items()):
                try:
                    described.append(_describe_metric(name, metric))
                except UnsupportedDax as error:
                    refused.append(RefusedMeasure(metric.model.name, metric.measure.name, str(error)))
            self._described = (described, refused)
        return self._described


class _QueryBuilder:
    def __init__(self, model: SemanticModel, dialect: str, query: SemanticQuery) -> None:
        self.model = model
        self.dialect = dialect
        self.query = query
        self.compiler = MeasureCompiler(model)
        self.group_by = [_dimension(model, name) for name in dict.fromkeys(query.group_by)]
        self.filters: list[tuple[exp.Expr, dict[str, Dimension]]] = [self._filter(text) for text in query.where]
        self.start = parse_time(query.start_time, "start_time")
        self.end = parse_time(query.end_time, "end_time")

    def build(self, metrics: dict[str, Metric]) -> str:
        values = {name: _compile_measure(self.compiler, metric) for name, metric in metrics.items()}
        self._check_replaced_filters()
        aggregated = self._aggregates().subquery("aggregated")
        result = exp.select(
            *(exp.column(item.name, quoted=True) for item in self.group_by),
            *(exp.alias_(value.sql, name, quoted=True) for name, value in values.items()),
        ).from_(aggregated)
        names = [*(item.name for item in self.group_by), *values]
        final = exp.select(*(exp.column(name, quoted=True) for name in names)).from_(result.subquery("result"))
        if self.group_by:
            # Power BI hides the groups where every measure is blank.
            final = final.where(exp.or_(*(_is_not_null(name) for name in values)))
        for item in self.query.order_by:
            name = item.removeprefix("-")
            if name not in names:
                raise SemanticQueryError(f"Cannot order by `{name}`: add it to metrics or group_by first.")
            final = final.order_by(exp.Ordered(this=exp.column(name, quoted=True), desc=item.startswith("-")))
        if self.query.limit is not None:
            final = final.limit(self.query.limit)
        return final.sql(dialect=self.dialect, pretty=True)

    def _aggregates(self) -> exp.Query:
        """One row per group. Measures that read several tables are stacked, then folded back into one row."""
        branches = [self._base_query(base, query) for base, query in self.compiler.bases.items()]
        if len(branches) == 1:
            return branches[0]
        aliases = [aggregate.alias for query in self.compiler.bases.values() for aggregate in query.aggregates.values()]
        groups = [exp.column(item.name, quoted=True) for item in self.group_by]
        folded = exp.select(
            *groups,
            *(exp.alias_(exp.Max(this=exp.column(alias, quoted=True)), alias, quoted=True) for alias in aliases),
        ).from_(exp.union(*branches, distinct=False).subquery("stacked"))
        return folded.group_by(*(group.copy() for group in groups)) if groups else folded

    def _base_query(self, base: str, query: BaseQuery) -> exp.Select:
        tables = set(query.tables)
        groups = [(item, self._dimension_sql(item, base, tables)) for item in self.group_by]
        conditions = [
            condition.copy().transform(
                lambda node, named=named: (
                    self._dimension_sql(named[node.name], base, tables) if isinstance(node, exp.Column) else node
                )
            )
            for condition, named in self.filters
        ]
        conditions += self._time_bounds(base, tables)
        columns = [exp.alias_(sql, item.name, quoted=True) for item, sql in groups]
        for owner, other in self.compiler.bases.items():
            for aggregate in other.aggregates.values():
                sql = aggregate.sql.copy() if owner == base else exp.cast(exp.null(), NULL_TYPES[aggregate.type])
                columns.append(exp.alias_(sql, aggregate.alias, quoted=True))
        select = exp.select(*columns).from_(self._table(base))
        select = self._join(select, base, tables)
        if conditions:
            select = select.where(*(exp.paren(condition) for condition in conditions))
        return select.group_by(*(sql.copy() for _, sql in groups)) if groups else select

    def _join(self, select: exp.Select, base: str, tables: set[str]) -> exp.Select:
        joined = {base}
        for table in sorted(tables):
            for link in self.model.path(base, table):
                if link.to_table in joined:
                    continue
                joined.add(link.to_table)
                start = self.compiler.column(self.model.column(link.from_table, link.from_column))
                end = self.compiler.column(self.model.column(link.to_table, link.to_column))
                same_key = exp.EQ(this=self._join_key(start), expression=self._join_key(end))
                select = select.join(self._table(link.to_table), on=same_key, join_type="left")
        return select

    def _join_key(self, value: Value) -> exp.Expr:
        """Power BI ignores case when it joins text. It also reads PostgreSQL's uuid as text, which LOWER refuses."""
        if value.type != "text":
            return value.sql
        return exp.Lower(this=exp.cast(value.sql, "text") if self.dialect == "postgres" else value.sql)

    def _table(self, name: str) -> exp.Table:
        path = self.model.source(name).path
        database = path[0] if len(path) == 3 else None
        alias = exp.to_identifier(self.model.table(name).id, quoted=True)
        return exp.table_(path[-1], db=path[-2], catalog=database, quoted=True, alias=alias)

    def _dimension_sql(self, dimension: Dimension, base: str, tables: set[str]) -> exp.Expr:
        value = _dimension_value(self.compiler, dimension, base)
        tables |= value.tables
        return _truncate(value.sql, dimension.grain, self.dialect) if dimension.grain else value.sql.copy()

    def _time_bounds(self, base: str, tables: set[str]) -> list[exp.Expr]:
        bounds = []
        day = Dimension(METRIC_TIME, None, "day")
        for limit, comparison in ((self.start, exp.GTE), (self.end, exp.LTE)):
            if limit is not None:
                date = exp.cast(exp.Literal.string(limit.date().isoformat()), "date")
                bounds.append(comparison(this=self._dimension_sql(day, base, tables), expression=date))
        return bounds

    def _filter(self, text: str) -> tuple[exp.Expr, dict[str, Dimension]]:
        named: dict[str, Dimension] = {}

        def name_dimension(match: re.Match[str]) -> str:
            call = DIMENSION_CALL.match(match.group(1))
            if call is None:
                raise SemanticQueryError(
                    f"`{match.group(0)}` is not supported on Power BI models: use Dimension('table__column') or "
                    "TimeDimension('table__column', 'day')."
                )
            grain = call.group(4) or call.group(6)
            placeholder = f"nao_dimension_{len(named)}"
            named[placeholder] = _dimension(self.model, f"{call.group(2)}__{grain}" if grain else call.group(2))
            return placeholder

        sql = TEMPLATE.sub(name_dimension, text)
        try:
            condition = sqlglot.parse_one(sql, read=self.dialect, into=exp.Condition)
        except SqlglotError as error:
            raise SemanticQueryError(f"Invalid filter `{text}`: {error}") from error
        if condition.find(exp.Query, exp.AggFunc):
            raise SemanticQueryError(f"Invalid filter `{text}`: subqueries and aggregates are not supported.")
        unknown = next((column for column in condition.find_all(exp.Column) if column.name not in named), None)
        if unknown is not None or not named:
            raise SemanticQueryError(
                f"Invalid filter `{text}`: reference columns as {{{{ Dimension('table__column') }}}}."
            )
        return condition, named

    def _check_replaced_filters(self) -> None:
        dimensions = [*self.group_by, *(item for _, named in self.filters for item in named.values())]
        if self.start or self.end:
            dimensions.append(Dimension(METRIC_TIME, None, None))
        for dimension in dimensions:
            if _is_replaced(self.compiler, dimension):
                raise UnsupportedDax(
                    f"A measure sets its own filter on `{dimension.name}`, so Power BI ignores any other filter on it. "
                    "Remove it from group_by, where and the time range."
                )


def _named_metrics(models: list[SemanticModel]) -> dict[str, Metric]:
    """Measure names, prefixed with their model when several models use the same one."""
    counts = Counter(measure.id for model in models for measure in model.measures.values())
    metrics: dict[str, Metric] = {}
    for model in models:
        for measure in model.measures.values():
            name = measure.id if counts[measure.id] == 1 else f"{_model_id(model)}__{measure.id}"
            if name in metrics:
                raise SemanticLayerError(
                    f"The Power BI models `{metrics[name].model.name}` and `{model.name}` both name a metric `{name}`. "
                    "Rename one of the models in nao_config.yaml, then run `nao sync -p powerbi`."
                )
            metrics[name] = Metric(model, measure)
    return metrics


def _model_id(model: SemanticModel) -> str:
    return model.name.lower().replace("-", "_")


def _compile_measure(compiler: MeasureCompiler, metric: Metric) -> Value:
    before = set(compiler.bases)
    try:
        value = compiler.measure(metric.measure.name)
    except UnsupportedDax as error:
        raise UnsupportedDax(f"nao cannot translate the measure `{metric.measure.name}`: {error}.") from error
    if not (set(compiler.bases) - before) and not value.sql.find(exp.Column):
        raise UnsupportedDax(f"nao cannot translate the measure `{metric.measure.name}`: it reads no data.")
    return value


def _describe_metric(name: str, metric: Metric) -> MetricInfo:
    compiler = MeasureCompiler(metric.model)
    value = compiler.measure(metric.measure.name)
    if not compiler.bases:
        raise UnsupportedDax("it reads no data")
    if value.type == "boolean":
        raise UnsupportedDax("it returns TRUE or FALSE")
    dimensions = [
        dimension
        for dimension, column in _visible_dimensions(metric.model).items()
        if _applies(compiler, Dimension(dimension, column, None))
    ]
    if _applies(compiler, Dimension(METRIC_TIME, None, None)):
        dimensions.append(METRIC_TIME)
    return MetricInfo(
        name=name,
        label=metric.measure.name,
        description=metric.measure.description or None,
        type="powerbi",
        expr=metric.measure.formula,
        input_metrics=[],
        semantic_models=[metric.model.name],
        dimensions=sorted(dimensions),
    )


def _applies(compiler: MeasureCompiler, dimension: Dimension) -> bool:
    try:
        for base in compiler.bases:
            _dimension_value(compiler, dimension, base)
    except UnsupportedDax:
        return False
    return not _is_replaced(compiler, dimension)


def _visible_dimensions(model: SemanticModel) -> dict[str, ModelColumn]:
    compiler = MeasureCompiler(model)
    dimensions = {}
    for table in model.tables.values():
        if table.is_auto_date_table:
            continue
        for column in table.columns.values():
            if not column.hidden and _compiles(lambda column=column: compiler.column(column)):
                dimensions[f"{table.id}__{column.id}"] = column
    return dimensions


def _compiles(build: Callable[[], Value]) -> bool:
    try:
        build()
    except UnsupportedDax:
        return False
    return True


def _dimension(model: SemanticModel, name: str) -> Dimension:
    columns = {
        f"{table.id}__{column.id}": column for table in model.tables.values() for column in table.columns.values()
    }
    if name == METRIC_TIME:
        return Dimension(name, None, "day")
    if name in columns:
        return Dimension(name, columns[name], None)
    base, _, grain = name.rpartition("__")
    if grain in GRAINS and base == METRIC_TIME:
        return Dimension(name, None, grain)
    if grain in GRAINS and base in columns:
        if columns[base].type != "date":
            raise SemanticQueryError(f"`{base}` is not a date, so it has no `{grain}` granularity.")
        return Dimension(name, columns[base], grain)
    close = difflib.get_close_matches(name, [*columns, METRIC_TIME], n=5, cutoff=0.4)
    hint = f" Did you mean {', '.join(f'`{match}`' for match in close)}?" if close else ""
    raise SemanticQueryError(f"Unknown dimension `{name}`.{hint}")


def _dimension_value(compiler: MeasureCompiler, dimension: Dimension, base: str) -> Value:
    column = dimension.column or compiler.model.time_column(base)
    if column is None:
        raise UnsupportedDax(
            f"`{base}` has no single date column for `{METRIC_TIME}`. Use one of its date dimensions instead."
        )
    value = compiler.column(column)
    for table in sorted(value.tables | {column.table}):
        compiler.model.path(base, table)
    return Value(value.sql, value.type, tables=value.tables | {column.table})


def _is_replaced(compiler: MeasureCompiler, dimension: Dimension) -> bool:
    """A filter on the date column of a calendar table replaces the filters on that whole table."""
    model = compiler.model
    replaced = compiler.replaced_columns
    replaced_calendars = {table for table, name in replaced if model.is_calendar_date(table, name)}
    if dimension.column is not None:
        column = dimension.column
        return column.table in replaced_calendars or (column.table, column.name) in replaced
    for base in compiler.bases:
        column = model.time_column(base)
        if column is not None and (column.table, column.name) in replaced:
            return True
        if any(link.from_table == base and link.to_table in replaced_calendars for link in model.relationships):
            return True
    return False


def _truncate(sql: exp.Expr, grain: str, dialect: str) -> exp.Expr:
    if grain == "day":
        return exp.cast(sql.copy(), "date")
    template = TRUNCATIONS.get((dialect, grain), DEFAULT_TRUNCATION.format(grain=grain))
    return sqlglot.parse_one(template, read=dialect).transform(
        lambda node: sql.copy() if isinstance(node, exp.Column) and node.name == "x" else node
    )


def _is_not_null(name: str) -> exp.Expr:
    return exp.not_(exp.Is(this=exp.column(name, quoted=True), expression=exp.null()))
