import json
import re
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

import httpx
from cyclopts import Parameter

from nao_core.commands.sync.providers.powerbi.client import PowerBIClient, PowerBIError
from nao_core.config import NaoConfig, resolve_project_path
from nao_core.config.powerbi import PowerBIConfig
from nao_core.tracking import track_command

from .model import ModelContext, describe_model
from .reference_data import export_visual_data
from .report import parse_report

GUID = r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}"
REPORT_URL = re.compile(rf"/groups/({GUID}|me)/reports/({GUID})(?:/([^/?#]+))?")
NOT_CONFIGURED = (
    "Power BI is not configured. Add a `powerbi` section with tenant_id, client_id and client_secret to "
    "nao_config.yaml, using ${{ env('...') }} references to keep the secrets in .env."
)


@dataclass(frozen=True)
class ReportSource:
    workspace_id: str
    report_id: str
    page: str | None


@track_command("migrate-powerbi")
def powerbi(
    report: Annotated[str, Parameter(help="Power BI report URL, or report ID with --workspace-id.")],
    workspace_id: Annotated[str | None, Parameter(name="--workspace-id")] = None,
    page: Annotated[str | None, Parameter(name="--page", help="Export only this page (name or display name).")] = None,
    output: Annotated[Path | None, Parameter(name=["-o", "--output"])] = None,
    assets_dir: Annotated[Path | None, Parameter(name="--assets-dir")] = None,
) -> None:
    """Export a Power BI report, the DAX measures it uses and each visual's data as migration JSON."""
    if assets_dir is None and output is not None:
        assets_dir = output.parent / f"{output.stem}-assets"
    result = json.dumps(export_report(report, workspace_id, page, assets_dir), indent=2, ensure_ascii=False)
    if output is None:
        print(result)
        return

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(f"{result}\n", encoding="utf-8")


def export_report(report: str, workspace_id: str | None, page: str | None, assets_dir: Path | None) -> dict[str, Any]:
    try:
        source = parse_source(report, workspace_id, page)
        return powerbi_export_report(source, load_powerbi_config(), assets_dir)
    except (ValueError, PowerBIError, httpx.HTTPError, OSError) as error:
        return {"version": "1", "success": False, "errors": [str(error)]}


def parse_source(report: str, workspace_id: str | None, page: str | None) -> ReportSource:
    if match := REPORT_URL.search(report):
        url_workspace, report_id, url_page = match.groups()
        if url_workspace == "me":
            raise ValueError("Reports in 'My workspace' are private to their owner. Move the report to a workspace.")
        return ReportSource(url_workspace, report_id, page or url_page)
    if not re.fullmatch(GUID, report):
        raise ValueError(f"'{report}' is neither a Power BI report URL nor a report ID.")
    if workspace_id is None:
        raise ValueError("Pass --workspace-id with a report ID, or pass the report URL instead.")
    return ReportSource(workspace_id, report, page)


def load_powerbi_config() -> PowerBIConfig:
    config = NaoConfig.load(resolve_project_path(), drop_invalid_optional_sections=True)
    if config.powerbi is None:
        raise ValueError(NOT_CONFIGURED)
    return config.powerbi


def powerbi_export_report(source: ReportSource, config: PowerBIConfig, assets_dir: Path | None) -> dict[str, Any]:
    directory = create_assets_directory(assets_dir)
    try:
        with PowerBIClient(config) as client:
            details = client.get_report(source.workspace_id, source.report_id)
            report = parse_report(client.get_report_definition(source.workspace_id, source.report_id), source.page)
            model_workspace_id = details.get("datasetWorkspaceId") or source.workspace_id
            model_id = details["datasetId"]
            warnings: list[str] = []
            try:
                model = describe_model(client.get_definition(model_workspace_id, model_id), report)
            except PowerBIError as error:
                warnings.append(f"Could not read the semantic model, so its measure definitions are missing: {error}")
                model = ModelContext()
            visual_data = export_visual_data(
                client, model_workspace_id, model_id, report, model.hierarchy_columns, directory
            )

        return {
            "version": "1",
            "success": True,
            "source": {
                "type": "powerbi",
                "workspace_id": source.workspace_id,
                "report_id": source.report_id,
                "report_name": details.get("name"),
                "web_url": details.get("webUrl"),
                "semantic_model_id": model_id,
                "semantic_model_workspace_id": model_workspace_id,
            },
            "assets_directory": str(directory),
            "report": {key: report[key] for key in ("filters", "pages", "special_pages")},
            **model.manifest(),
            "visual_data": visual_data,
            "warnings": warnings,
            "errors": [],
        }
    except Exception:
        shutil.rmtree(directory, ignore_errors=True)
        raise


def create_assets_directory(assets_dir: Path | None) -> Path:
    if assets_dir is None:
        return Path(tempfile.mkdtemp(prefix="nao-powerbi-migration-"))

    directory = assets_dir.expanduser().resolve()
    directory.mkdir(parents=True, exist_ok=False)
    return directory
