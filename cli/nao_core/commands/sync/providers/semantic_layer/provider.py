"""Semantic layer sync provider: copies the engine artifact and documents every metric and dimension."""

import json
import shutil
from pathlib import Path
from typing import Any

from rich.markup import escape

from nao_core.config import NaoConfig
from nao_core.config.semantic_layer import SemanticLayerConfig, SemanticLayerType
from nao_core.semantic_layer import (
    METRICFLOW_DIALECTS,
    SYNCED_DEFINITIONS_RELATIVE_PATHS,
    DimensionInfo,
    MetricFlowSemanticLayer,
    MetricInfo,
    OssieSemanticLayer,
    SemanticLayerError,
    UnsupportedItem,
)
from nao_core.ui import UI

from ..base import SyncProvider, SyncResult

METRICS_DIR = "metrics"
DIMENSIONS_FILENAME = "dimensions.md"
README_FILENAME = "README.md"
UNSUPPORTED_FILENAME = "unsupported.md"


class SemanticLayerSyncProvider(SyncProvider):
    """Provider for syncing the semantic layer definitions into `semantics/`."""

    def __init__(self) -> None:
        self._database_type: str | None = None

    @property
    def name(self) -> str:
        return "Semantic layer"

    @property
    def emoji(self) -> str:
        return "📐"

    @property
    def default_output_dir(self) -> str:
        return "semantics"

    def get_items(self, config: NaoConfig) -> list[SemanticLayerConfig]:
        return [config.semantic_layer] if config.semantic_layer else []

    def pre_sync(self, config: NaoConfig, output_path: Path) -> None:
        """Whether nao can run an Ossie metric depends on the database that will run it."""
        self._database_type = _query_database_type(config)

    def sync(
        self,
        items: list[Any],
        output_path: Path,
        project_path: Path | None = None,
        *,
        threads: int = 1,
    ) -> SyncResult:
        if not items:
            return SyncResult(provider_name=self.name, items_synced=0)

        semantic_layer: SemanticLayerConfig = items[0]
        base_path = project_path or Path.cwd()

        UI.print(f"\n[bold cyan]{self.emoji} Syncing {self.name}[/bold cyan]")
        UI.print(f"[dim]Location:[/dim] {output_path.absolute()}\n")

        try:
            metrics, dimensions, unsupported = sync_semantic_layer(
                semantic_layer, base_path, output_path, self._database_type
            )
        except SemanticLayerError as error:
            UI.print(f"  [yellow]⚠[/yellow] {escape(str(error))}")
            return SyncResult(provider_name=self.name, items_synced=0, error=str(error))

        summary = f"{len(metrics)} metrics, {len(dimensions)} dimensions"
        UI.print(f"  [green]✓[/green] {summary}")
        if unsupported:
            summary += f", {len(unsupported)} not supported"
            UI.print(f"  [yellow]⚠[/yellow] {len(unsupported)} not supported, see {UNSUPPORTED_FILENAME}:")
            for item in unsupported:
                UI.print(f"    {item.kind} {escape(item.name)}: {escape(item.reason)}")
        return SyncResult(provider_name=self.name, items_synced=len(metrics), summary=summary)


def sync_semantic_layer(
    semantic_layer: SemanticLayerConfig,
    project_path: Path,
    output_path: Path,
    database_type: str | None = None,
) -> tuple[list[MetricInfo], list[DimensionInfo], list[UnsupportedItem]]:
    """Copy the definitions under `.meta/` and regenerate the metric and dimension docs."""
    source_manifest = semantic_layer.resolve_manifest_path(project_path)
    engine = _load_engine(semantic_layer, source_manifest, database_type)
    metrics = engine.list_metrics()
    dimensions = engine.list_dimensions()

    output_path.mkdir(parents=True, exist_ok=True)
    manifest_copy = project_path / SYNCED_DEFINITIONS_RELATIVE_PATHS[semantic_layer.type]
    manifest_copy.parent.mkdir(parents=True, exist_ok=True)
    if source_manifest.resolve() != manifest_copy.resolve():
        shutil.copy2(source_manifest, manifest_copy)

    _write_metric_docs(output_path / METRICS_DIR, metrics)
    (output_path / DIMENSIONS_FILENAME).write_text(render_dimensions_index(dimensions), encoding="utf-8")
    unsupported_path = output_path / UNSUPPORTED_FILENAME
    if isinstance(engine, OssieSemanticLayer):
        unsupported = engine.list_unsupported()
        readme = render_ossie_readme(semantic_layer, engine.instructions, len(metrics), len(dimensions))
        unsupported_path.write_text(render_unsupported(unsupported), encoding="utf-8")
    else:
        unsupported = []
        readme = render_readme(semantic_layer, len(metrics), len(dimensions))
        unsupported_path.unlink(missing_ok=True)
    (output_path / README_FILENAME).write_text(readme, encoding="utf-8")
    return metrics, dimensions, unsupported


def _query_database_type(config: NaoConfig) -> str | None:
    """The type of the database `semantic_layer.database` names, or of the only one configured."""
    name = config.semantic_layer.database if config.semantic_layer else None
    candidates = [database for database in config.databases if name is None or database.name == name]
    return candidates[0].type if len(candidates) == 1 else None


def _load_engine(
    semantic_layer: SemanticLayerConfig, source_path: Path, database_type: str | None
) -> MetricFlowSemanticLayer | OssieSemanticLayer:
    if semantic_layer.type == SemanticLayerType.OSSIE:
        if database_type is None:
            raise SemanticLayerError("`semantic_layer.database` must name the database that runs the Ossie metrics.")
        return OssieSemanticLayer.load(source_path, database_type)
    if not source_path.is_file():
        raise SemanticLayerError(
            f"Semantic manifest not found at {source_path}. Run `dbt parse` and check `semantic_layer.manifest_path`."
        )
    # Listing MetricFlow metrics does not render SQL, so any dialect works; DuckDB is always available.
    return MetricFlowSemanticLayer.load(source_path, METRICFLOW_DIALECTS["duckdb"])


def _write_metric_docs(metrics_dir: Path, metrics: list[MetricInfo]) -> None:
    if metrics_dir.exists():
        shutil.rmtree(metrics_dir)
    metrics_dir.mkdir(parents=True)
    for metric in metrics:
        (metrics_dir / f"{metric.name}.md").write_text(render_metric_doc(metric), encoding="utf-8")


def render_metric_doc(metric: MetricInfo) -> str:
    lines = [f"# {metric.name}", ""]
    if metric.label and metric.label != metric.name:
        lines.append(f"**Label:** {metric.label}  ")
    lines.append(f"**Type:** {metric.type}  ")
    if metric.description:
        lines.append(f"**Description:** {metric.description}  ")
    if metric.expr:
        lines.append(f"**Expression:** `{metric.expr}`  ")
    if metric.input_metrics:
        lines.append(f"**Input metrics:** {', '.join(f'`{name}`' for name in metric.input_metrics)}  ")
    if metric.semantic_models:
        lines.append(f"**Semantic models:** {', '.join(f'`{name}`' for name in metric.semantic_models)}  ")

    if metric.meta:
        lines += ["", "## Meta", "", *_meta_bullets(metric.meta)]

    lines += ["", "## Dimensions", ""]
    has_metric_time = "metric_time" in metric.dimensions
    if has_metric_time:
        lines.append(
            "Group by or filter this metric with any of the dimensions below. `metric_time` accepts a granularity "
            "suffix: `metric_time__day`, `metric_time__week`, `metric_time__month`, `metric_time__quarter`, "
            "`metric_time__year`."
        )
    else:
        lines.append(
            "Group by or filter this metric with any of the dimensions below. It has no `metric_time`: use a time "
            f"dimension of `../{DIMENSIONS_FILENAME}` with a granularity suffix, such as `__month`."
        )
    lines.append("")
    lines += [f"- `{dimension}`" for dimension in metric.dimensions]

    lines += ["", "## Query", ""]
    if has_metric_time:
        lines.append("Over time:")
        lines.append("```json")
        lines.append(
            f'{{"metrics": ["{metric.name}"], "group_by": ["metric_time__month"], "order_by": ["metric_time__month"]}}'
        )
        lines.append("```")
        lines.append("")
    lines.append("Broken down, filtered and ranked (see `../README.md` for every parameter):")
    lines.append("```json")
    lines.append(json.dumps(_filtered_query_example(metric)))
    lines.append("```")
    return "\n".join(lines) + "\n"


def _meta_bullets(meta: dict[str, Any], depth: int = 0) -> list[str]:
    indent = "  " * depth
    lines = []
    for key in sorted(meta):
        value = meta[key]
        if isinstance(value, dict) and value:
            lines += [f"{indent}- `{key}`:", *_meta_bullets(value, depth + 1)]
        elif _is_list_of_structures(value):
            lines += [f"{indent}- `{key}`:", *(f"{indent}  - {_meta_value(item)}" for item in value)]
        else:
            lines.append(f"{indent}- `{key}`: {_meta_value(value)}")
    return lines


def _is_list_of_structures(value: Any) -> bool:
    return isinstance(value, list) and any(isinstance(item, (dict, list)) for item in value)


def _meta_value(value: Any) -> str:
    if isinstance(value, (dict, list)):
        return json.dumps(value, sort_keys=True, ensure_ascii=False)
    return " ".join(str(value).split())


def _filtered_query_example(metric: MetricInfo) -> dict[str, Any]:
    """A query using one of the metric's own dimensions, so the example is copy-pasteable."""
    dimension = next((name for name in metric.dimensions if name != "metric_time"), None)
    if not metric.dimensions:
        return {"metrics": [metric.name]}
    if dimension is None:
        return {
            "metrics": [metric.name],
            "group_by": ["metric_time__year"],
            "order_by": [f"-{metric.name}"],
            "limit": 10,
        }
    return {
        "metrics": [metric.name],
        "group_by": [dimension],
        "where": [f"{{{{ Dimension('{dimension}') }}}} IS NOT NULL"],
        "order_by": [f"-{metric.name}"],
        "limit": 10,
    }


def render_dimensions_index(dimensions: list[DimensionInfo]) -> str:
    lines = [
        "# Dimensions",
        "",
        "Every dimension exposed by the semantic layer, named `entity__dimension` as expected by "
        "`execute_semantic_query`. Time dimensions accept a granularity suffix (e.g. `booking__ds__month`).",
        "",
        "| Dimension | Type | Granularity | Semantic model | Description |",
        "| --- | --- | --- | --- | --- |",
    ]
    for dimension in dimensions:
        lines.append(
            "| "
            + " | ".join(
                [
                    f"`{dimension.name}`",
                    dimension.type,
                    dimension.granularity or "",
                    f"`{dimension.semantic_model}`" if dimension.semantic_model else "",
                    _escape_table_cell(dimension.description),
                ]
            )
            + " |"
        )
    return "\n".join(lines) + "\n"


def render_readme(semantic_layer: SemanticLayerConfig, metric_count: int, dimension_count: int) -> str:
    return (
        "# Semantic layer\n"
        "\n"
        f"Synced from the {semantic_layer.type.value} manifest at `{semantic_layer.manifest_path}` by `nao sync`. "
        "Do not edit generated files, they are rewritten on every sync.\n"
        "\n"
        f"- `{METRICS_DIR}/<metric>.md` — one file per metric ({metric_count} metrics): definition, type and the "
        "dimensions it can be grouped or filtered by.\n"
        f"- `{DIMENSIONS_FILENAME}` — index of every dimension ({dimension_count} dimensions).\n"
        "\n"
        "Query metrics with the `execute_semantic_query` tool: nao compiles the governed definition to SQL with "
        "MetricFlow and runs it on the configured database.\n"
        "\n"
        "## Query parameters\n"
        "\n"
        f"The examples below use illustrative names; the metrics and dimensions of this project are the ones "
        f"listed in `{METRICS_DIR}/` and `{DIMENSIONS_FILENAME}`.\n"
        "\n"
        "| Parameter | Meaning | Example |\n"
        "| --- | --- | --- |\n"
        '| `metrics` | Metric names to compute (required, one or more). | `["revenue", "orders"]` |\n'
        "| `group_by` | Dimensions or entities to break down by, as `entity__dimension`. Time dimensions take a "
        "granularity suffix: `day`, `week`, `month`, `quarter`, `year`. `metric_time` is the metric's own time "
        'axis and works for every metric. | `["metric_time__month", "customer__region"]` |\n'
        "| `where` | SQL filters, ANDed together. Wrap every model field in a template so MetricFlow resolves the "
        "joins: `Dimension('entity__dimension')`, `TimeDimension('metric_time', 'day')`, `Entity('entity')`, "
        "`Metric('metric', group_by=['entity'])`. Bare column names are not resolved and fail. | "
        "`[\"{{ Dimension('order__status') }} = 'completed'\", \"{{ TimeDimension('metric_time', 'day') }} >= "
        "'2024-01-01'\"]` |\n"
        "| `order_by` | Metrics or `group_by` items to sort by; prefix with `-` for descending. | "
        '`["-revenue", "metric_time__month"]` |\n'
        "| `limit` | Maximum number of rows. | `10` |\n"
        "| `start_time`, `end_time` | Inclusive ISO dates bounding `metric_time`. Simpler than a `where` for plain "
        'date ranges; combine with `where` for anything else. | `"2024-01-01"`, `"2024-12-31"` |\n'
        "\n"
        "Filter on a metric to keep only entities above a threshold, e.g. customers who spent more than 100: "
        '`{"metrics": ["revenue"], "group_by": ["customer__name"], '
        "\"where\": [\"{{ Metric('revenue', group_by=['customer']) }} > 100\"]}`.\n"
        "\n"
        "Only metrics are queryable: measures are building blocks and are exposed as metrics either explicitly or "
        "with `create_metric: true` in the semantic model.\n"
    )


def render_ossie_readme(
    semantic_layer: SemanticLayerConfig, instructions: str | None, metric_count: int, dimension_count: int
) -> str:
    lines = [
        "# Semantic layer",
        "",
        f"Synced from the Apache Ossie model at `{semantic_layer.manifest_path}` by `nao sync`. Do not edit generated "
        "files, they are rewritten on every sync.",
        "",
        f"- `{METRICS_DIR}/<metric>.md` — one file per metric ({metric_count} metrics): definition and the dimensions "
        "it can be grouped or filtered by.",
        f"- `{DIMENSIONS_FILENAME}` — index of every dimension ({dimension_count} dimensions).",
        f"- `{UNSUPPORTED_FILENAME}` — the metrics and dimensions `execute_semantic_query` refuses, with the reason.",
        "",
    ]
    if instructions:
        lines += ["## Instructions of the model", "", instructions.strip(), ""]
    lines += [
        "## Query parameters",
        "",
        "Query metrics with the `execute_semantic_query` tool. The names below are illustrative.",
        "",
        "| Parameter | Meaning | Example |",
        "| --- | --- | --- |",
        "| `metrics` | Metric names to compute (required). A metric declared on a dataset is named "
        '`dataset__metric`. | `["revenue", "orders__order_count"]` |',
        "| `group_by` | Dimensions to break down by, as `dataset__field`. Time dimensions take a granularity suffix: "
        "`day`, `week`, `month`, `quarter`, `year`. `metric_time` is the date of the metric's own dataset, for the "
        'metrics that list it. | `["orders__order_date__month", "customers__region"]` |',
        "| `where` | SQL filters, ANDed together and applied before aggregation. Wrap every field in "
        "`Dimension('dataset__field')` or `TimeDimension('dataset__field', 'month')`; bare column names fail. | "
        "`[\"{{ Dimension('orders__status') }} = 'completed'\"]` |",
        '| `order_by` | Metrics or `group_by` items to sort by; prefix with `-` for descending. | `["-revenue"]` |',
        "| `limit` | Maximum number of rows. | `10` |",
        "| `start_time`, `end_time` | Inclusive ISO dates bounding `metric_time`, for the metrics that list it. | "
        '`"2024-01-01"`, `"2024-12-31"` |',
        "",
        "Every dimension and filter must apply to every metric of the query. Query metrics that share no dimension "
        "separately.",
    ]
    return "\n".join(lines) + "\n"


def render_unsupported(items: list[UnsupportedItem]) -> str:
    lines = ["# Not supported", ""]
    if not items:
        return "\n".join([*lines, "nao can query every metric and dimension of the model."]) + "\n"
    lines += [
        "`execute_semantic_query` refuses these parts of the Ossie model.",
        "",
        "| Name | Kind | Reason | Definition |",
        "| --- | --- | --- | --- |",
    ]
    for item in items:
        definition = _escape_table_cell(item.definition)
        lines.append(f"| `{item.name}` | {item.kind} | {_escape_table_cell(item.reason)} | `{definition}` |")
    return "\n".join(lines) + "\n"


def _escape_table_cell(value: str | None) -> str:
    if not value:
        return ""
    return " ".join(value.split()).replace("|", "\\|")
