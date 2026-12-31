"""Power BI sync provider: writes each semantic model's TMDL definition as agent context."""

import shutil
from pathlib import Path, PurePosixPath
from typing import Any

from rich.markup import escape

from nao_core.commands.sync.markers import with_generated_marker
from nao_core.config import NaoConfig
from nao_core.config.powerbi import PowerBIConfig, PowerBISemanticModel
from nao_core.semantic_layer import SemanticLayerError
from nao_core.semantic_layer.powerbi import PowerBISemanticLayer
from nao_core.semantic_layer.powerbi.tmdl import tmdl_objects
from nao_core.ui import UI

from ..base import SyncProvider, SyncResult
from .client import PowerBIClient, PowerBIError

README_FILENAME = "README.md"
QUERYABLE_FILENAME = "queryable.md"

# Cultures hold translations and Q&A linguistic metadata: large, and no help to write SQL.
SKIPPED_FOLDERS = {"cultures"}

DAX_OBJECT_KINDS = {"measure": "measure", "column": "calculated column"}


class PowerBISyncProvider(SyncProvider):
    """Provider for syncing Power BI semantic models into `semantics/powerbi/`."""

    @property
    def name(self) -> str:
        return "Power BI"

    @property
    def emoji(self) -> str:
        return "📊"

    @property
    def default_output_dir(self) -> str:
        return "semantics/powerbi"

    def get_items(self, config: NaoConfig) -> list[PowerBIConfig]:
        return [config.powerbi] if config.powerbi and config.powerbi.semantic_models else []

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

        config: PowerBIConfig = items[0]
        UI.print(f"\n[bold cyan]{self.emoji} Syncing {self.name}[/bold cyan]")
        UI.print(f"[dim]Location:[/dim] {output_path.absolute()}\n")

        output_path.mkdir(parents=True, exist_ok=True)
        failed: list[str] = []
        with PowerBIClient(config) as client:
            for model in config.semantic_models:
                try:
                    file_count = sync_semantic_model(client, model, output_path / model.name)
                except (PowerBIError, OSError) as error:
                    failed.append(f"{model.name} ({error})")
                    UI.print(f"  [bold red]✗[/bold red] {escape(model.name)}: {escape(str(error))}")
                    continue
                UI.print(f"  [green]✓ {escape(model.name)}[/green] [dim]— {file_count} definition files[/dim]")

        remove_unconfigured_models(output_path, {model.name for model in config.semantic_models})
        readme = render_readme(config.semantic_models, render_dax_index(output_path, config.semantic_models))
        (output_path / README_FILENAME).write_text(readme, encoding="utf-8")
        write_queryable_index(output_path)

        synced = len(config.semantic_models) - len(failed)
        return SyncResult(
            provider_name=self.name,
            items_synced=synced,
            summary=f"{synced} semantic models synced",
            error=f"Failed to sync Power BI semantic models: {', '.join(failed)}" if failed else None,
        )


def write_queryable_index(output_path: Path) -> None:
    """Lists the measures nao can translate to SQL by itself, and why it refuses the others."""
    try:
        layer = PowerBISemanticLayer.load(output_path, None)
    except SemanticLayerError:
        return
    metrics, refused = layer.list_metrics(), layer.list_refused()
    (output_path / QUERYABLE_FILENAME).write_text(render_queryable_index(layer), encoding="utf-8")
    UI.print(f"  [dim]{len(metrics)} of {len(metrics) + len(refused)} measures can be translated to SQL by nao[/dim]")


def render_queryable_index(layer: PowerBISemanticLayer) -> str:
    metrics = [
        f"| `{metric.name}` | {table_cell(metric.label)} | {table_cell(metric.description)} "
        f"| {', '.join(f'`{table}`' for table in groupable_tables(metric.dimensions))} |"
        for metric in layer.list_metrics()
    ]
    dimensions = [
        f"| `{dimension.name}` | {dimension.type} | {table_cell(dimension.description)} |"
        for dimension in layer.list_dimensions()
    ]
    refused = [f"- `{item.measure}` (`{item.model}`): {item.reason}" for item in layer.list_refused()]
    return with_generated_marker(
        "# Power BI measures nao can calculate\n"
        "\n"
        "nao translates these DAX measures to SQL with fixed rules. Query them by name with `execute_semantic_query`. "
        "When that tool is not available, use the DAX definitions listed in `README.md` instead.\n"
        "\n"
        "## Measures\n"
        "\n"
        "Group or filter a measure by the dimensions of the tables in its last column. `metric_time` is the date of "
        "the rows the measure reads.\n"
        "\n"
        "| Metric | Power BI measure | Description | Dimension tables |\n"
        "| --- | --- | --- | --- |\n" + "\n".join(metrics) + "\n"
        "\n"
        "## Dimensions\n"
        "\n"
        "Named `table__column`. Time dimensions accept a granularity suffix: `__day`, `__week`, `__month`, "
        "`__quarter`, `__year`.\n"
        "\n"
        "| Dimension | Type | Description |\n"
        "| --- | --- | --- |\n" + "\n".join(dimensions) + "\n"
        "\n"
        "## Context only\n"
        "\n"
        "nao refuses to translate these measures, because its SQL could give another number than Power BI:\n"
        "\n" + ("\n".join(refused) or "_None._") + "\n"
    )


def groupable_tables(dimensions: list[str]) -> list[str]:
    return sorted({dimension.split("__")[0] for dimension in dimensions})


def table_cell(value: str | None) -> str:
    return " ".join((value or "").split()).replace("|", "\\|")


def sync_semantic_model(client: PowerBIClient, model: PowerBISemanticModel, target: Path) -> int:
    """Replace the model folder with its current TMDL files, keeping the previous ones if the export is empty."""
    files = {
        relative: content
        for path, content in client.get_definition(model.workspace_id, model.semantic_model_id).items()
        if (relative := context_path(path)) is not None
    }
    if not files:
        raise PowerBIError(
            "Fabric returned no TMDL definition. This happens for some Direct Lake models; check the model "
            "opens in Power BI and that the service principal is Contributor on its workspace."
        )

    replace_model_folder(target, files)
    return len(files)


def replace_model_folder(target: Path, files: dict[Path, str]) -> None:
    """Write the files to a temporary folder and swap it in once complete, so a failed write keeps the previous ones."""
    staging = target.with_name(f"{target.name}.tmp")
    if staging.exists():
        shutil.rmtree(staging)
    try:
        for relative, content in files.items():
            file_path = staging / relative
            file_path.parent.mkdir(parents=True, exist_ok=True)
            file_path.write_text(render_definition(file_path.stem, content), encoding="utf-8")
        if target.exists():
            shutil.rmtree(target)
        staging.rename(target)
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def render_definition(title: str, tmdl: str) -> str:
    return with_generated_marker(f"# {title}\n\n```tmdl\n{tmdl.rstrip()}\n```\n")


def context_path(definition_path: str) -> Path | None:
    """Where a TMDL definition part lands in the model folder as markdown, or None when the agent has no use for it."""
    path = PurePosixPath(definition_path)
    if path.parts[:1] != ("definition",) or path.suffix != ".tmdl" or ".." in path.parts:
        return None
    relative = path.parts[1:]
    if relative[0] in SKIPPED_FOLDERS:
        return None
    return Path(*relative).with_suffix(".md")


def remove_unconfigured_models(output_path: Path, configured: set[str]) -> None:
    for folder in output_path.iterdir():
        if folder.is_dir() and folder.name not in configured:
            shutil.rmtree(folder)


def render_dax_index(output_path: Path, models: list[PowerBISemanticModel]) -> str:
    """Lists each table file's measures and calculated columns, read back from disk so a failed export keeps its entries."""
    entries = []
    for model in models:
        for table_file in sorted((output_path / model.name / "tables").glob("*.md")):
            objects = dax_objects(table_file.read_text(encoding="utf-8"))
            if objects:
                entries.append(f"- `{table_file.relative_to(output_path).as_posix()}`")
                entries.extend(
                    f"  - {kind} `{name}`{f': {description}' if description else ''}"
                    for kind, name, description in objects
                )
    return "\n".join(entries) or "_No measures or calculated columns._"


def dax_objects(tmdl: str) -> list[tuple[str, str, str]]:
    """The measures and calculated columns of a TMDL table as (kind, name, description from its `///` lines)."""
    return [
        (DAX_OBJECT_KINDS[item.kind], item.name, item.description)
        for item in tmdl_objects(tmdl)
        if item.kind in DAX_OBJECT_KINDS and item.calculated
    ]


def render_readme(models: list[PowerBISemanticModel], dax_index: str) -> str:
    model_list = "\n".join(f"- `{model.name}/`" for model in models)
    return with_generated_marker(
        "# Power BI semantic models\n"
        "\n"
        "Synced from Power BI by `nao sync`. Each file holds a part of the model in TMDL (Tabular Model "
        "Definition Language). These are the business definitions people see in Power BI reports.\n"
        "\n"
        f"{model_list}\n"
        "\n"
        "Each model folder holds:\n"
        "\n"
        "- `tables/<table>.md` — one Power BI table: its columns, its DAX measures and calculated columns, "
        "with their descriptions (`///` lines above an object). The `partition` block shows the warehouse "
        "table or query that feeds it.\n"
        "- `relationships.md` — how tables join, `fromColumn` to `toColumn`, many-to-one unless stated otherwise.\n"
        "- `expressions.md` — shared Power Query parameters and sources, e.g. the warehouse server and database.\n"
        "- `model.md`, `database.md` — model-wide settings.\n"
        "\n"
        "## Measures and calculated columns\n"
        "\n"
        "Every DAX measure and calculated column, by the file that defines it. Find the one the user names here, "
        "then read its file for the full definition.\n"
        "\n"
        f"{dax_index}\n"
        "\n"
        "## How to use them\n"
        "\n"
        "Queries still run in SQL on the warehouse. Use DAX measures and calculated columns as the source of "
        "truth for what a metric or category means, and translate their logic to SQL:\n"
        "\n"
        "- `SUM`, `COUNTROWS`, `DISTINCTCOUNT` become `SUM`, `COUNT(*)`, `COUNT(DISTINCT ...)`.\n"
        "- `CALCULATE(<expr>, <filter>)` becomes the aggregate with the filter in `WHERE` or `CASE WHEN`.\n"
        "- `SWITCH` / `IF` calculated columns become `CASE WHEN` expressions.\n"
        "- `RELATED(table[column])` means joining along `relationships.md`.\n"
        "\n"
        "Map a Power BI table to its warehouse table through its `partition` source before writing SQL. When a "
        "measure relies on DAX features with no direct SQL equivalent (time intelligence, filter context), say "
        "how you translated it.\n"
    )
