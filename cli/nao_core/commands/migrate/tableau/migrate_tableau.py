import json
import re
import shutil
import sys
import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from time import sleep
from typing import Annotated, cast
from uuid import uuid4

import httpx
from cyclopts import Parameter
from rich.markup import escape

from nao_core.config import NaoConfig, TableauConfig, resolve_project_path
from nao_core.tracking import track_command
from nao_core.ui import UI, ask_confirm

from .client import (
    PERSONAL_SPACE_PUBLISH_API_VERSION,
    AmbiguousWorkbookPublishError,
    PersonalSpacePublishError,
    TableauClient,
)
from .filters import parse_filters
from .utils import normalize
from .workbook import parse_workbook, unhide_worksheets

TEMPORARY_RECOVERY_ATTEMPTS = 3
TEMPORARY_RECOVERY_DELAY_SECONDS = 1.0


@dataclass(frozen=True)
class TemporaryDestination:
    name: str
    project_id: str
    personal_space_id: str | None = None


class OriginalProjectConfirmationRequired(ValueError):
    def __init__(
        self,
        workbook_name: str,
        project_name: str,
        hidden_worksheet_count: int,
        personal_space_error: str,
        original_project_available: bool,
    ):
        self.workbook_name = workbook_name
        self.project_name = project_name
        self.hidden_worksheet_count = hidden_worksheet_count
        self.personal_space_error = personal_space_error
        self.original_project_available = original_project_available
        worksheet_label = f"{hidden_worksheet_count} hidden worksheet"
        if hidden_worksheet_count != 1:
            worksheet_label += "s"
        if original_project_available:
            message = (
                f"Tableau Personal Space is unavailable. To export {worksheet_label}, nao can temporarily publish "
                f'a visible copy of "{workbook_name}" in its original project, "{project_name}". People who can '
                "access that project may briefly see or export the copy. The original workbook will not be changed "
                "or overwritten, and nao will delete the copy after export. User confirmation is required."
            )
        else:
            message = (
                f"Tableau Personal Space is unavailable and no standard original project exists for "
                f'"{workbook_name}". Unhide and republish the {worksheet_label} before retrying.'
            )
        super().__init__(f"{message} Personal Space error: {personal_space_error}")


def export_workbook(
    workbook: str | Path,
    project: str | None = None,
    dashboard: str | None = None,
    assets_dir: Path | None = None,
    allow_original_project: bool = False,
) -> dict[str, object]:
    try:
        path = Path(workbook)
        if path.exists():
            if path.suffix.lower() not in {".twb", ".twbx"}:
                raise ValueError(f"Workbook {path} is not a valid Tableau workbook")
            raise ValueError(
                "Local Tableau workbook migration is unsupported because worksheet CSV and image assets "
                "require a published Tableau workbook. Pass its Tableau Cloud workbook name instead."
            )
        if path.suffix.lower() in {".twb", ".twbx"}:
            raise ValueError(f"Workbook {path} does not exist")
        return tableau_export_workbook(
            str(workbook),
            project,
            dashboard,
            assets_dir,
            allow_original_project=allow_original_project,
        )
    except OriginalProjectConfirmationRequired as error:
        return confirmation_required_result(error)
    except (ValueError, RuntimeError, httpx.HTTPError, OSError) as error:
        return {
            "version": "1",
            "success": False,
            "errors": [str(error)],
        }


def tableau_export_workbook(
    workbook_name: str,
    project_name: str | None,
    dashboard_name: str | None = None,
    assets_dir: Path | None = None,
    allow_original_project: bool = False,
) -> dict[str, object]:
    assets_directory = create_assets_directory(assets_dir)
    try:
        with TableauClient(load_tableau_config()) as client:
            workbook = client.find_workbook(workbook_name, project_name)
            workbook_bytes = client.download_workbook(workbook["id"])
            parsed_workbook = parse_workbook(workbook_bytes, dashboard_name)
            interactions = parse_filters(workbook_bytes, dashboard_name)
            views = client.list_views(workbook["id"])
            assets = export_selected_worksheet_assets(
                client,
                workbook,
                parsed_workbook,
                dashboard_name,
                views,
                assets_directory,
                allow_original_project=allow_original_project,
            )
            write_filter_state_sidecars(assets, interactions)

        return {
            "version": "1",
            "success": True,
            "source": {
                "type": "tableau",
                "workbook_id": workbook["id"],
                "workbook_name": workbook["name"],
                "project_id": workbook.get("project_id"),
                "project_name": workbook.get("project_name"),
            },
            "assets_directory": str(assets_directory),
            "workbook": parsed_workbook,
            "interactions": interactions,
            "worksheet_assets": assets,
            "errors": [],
        }
    except Exception:
        shutil.rmtree(assets_directory, ignore_errors=True)
        raise


def load_tableau_config() -> TableauConfig:
    config = NaoConfig.load(resolve_project_path(), drop_invalid_optional_sections=True)
    if config.tableau is None:
        raise ValueError("Tableau is not configured. Run `nao migrate tableau configure` from your nao project.")
    return config.tableau


def create_assets_directory(assets_dir: Path | None) -> Path:
    if assets_dir is None:
        return Path(tempfile.mkdtemp(prefix="nao-tableau-migration-"))

    directory = assets_dir.expanduser().resolve()
    directory.mkdir(parents=True, exist_ok=False)
    return directory


def selected_worksheet_names(
    parsed_workbook: dict[str, object],
    dashboard_name: str | None,
) -> list[str]:
    if dashboard_name is None:
        return cast(list[str], parsed_workbook["worksheets"])

    return [
        worksheet
        for dashboard in cast(list[dict[str, object]], parsed_workbook["dashboards"])
        for worksheet in cast(list[str], dashboard["worksheets"])
    ]


def worksheet_filter_state(
    interactions: dict[str, object],
    worksheet_name: str,
) -> dict[str, object]:
    filters = [
        dict(filter_definition)
        for filter_definition in cast(
            list[dict[str, object]],
            interactions.get("filters", []),
        )
        if filter_definition.get("worksheet") == worksheet_name
    ]

    parameters = [
        {
            "field": parameter.get("field"),
            "caption": parameter.get("caption"),
            "current_value": parameter.get("current_value"),
            "default_value": parameter.get("default_value"),
        }
        for parameter in cast(
            list[dict[str, object]],
            interactions.get("parameters", []),
        )
        if worksheet_name
        in cast(
            list[str],
            parameter.get("target_worksheets", []),
        )
    ]

    return {
        "version": "1",
        "worksheet": worksheet_name,
        "source": "saved_workbook_state",
        "filters": filters,
        "parameters": parameters,
    }


def write_filter_state_sidecars(
    assets: list[dict[str, object]],
    interactions: dict[str, object],
) -> None:
    for asset in assets:
        data_path = asset.get("data_path")
        if not data_path:
            continue

        path = Path(str(data_path)).with_suffix(".filters.json")
        state = worksheet_filter_state(interactions, str(asset["worksheet"]))

        try:
            path.write_text(
                f"{json.dumps(state, indent=2, ensure_ascii=False)}\n",
                encoding="utf-8",
            )
            asset["filter_state_path"] = str(path)
        except OSError as error:
            cast(list[str], asset["errors"]).append(str(error))
            asset["success"] = False


def export_selected_worksheet_assets(
    client: TableauClient,
    workbook: dict[str, str],
    parsed_workbook: dict[str, object],
    dashboard_name: str | None,
    published_views: list[dict[str, str]],
    directory: Path,
    allow_original_project: bool = False,
) -> list[dict[str, object]]:
    selected = selected_worksheet_names(parsed_workbook, dashboard_name)
    hidden_names = set(cast(list[str], parsed_workbook.get("hidden_worksheets", [])))
    temporary_worksheets = [
        worksheet
        for worksheet in selected
        if worksheet in hidden_names or len(matching_views(worksheet, published_views)) != 1
    ]
    visible = [worksheet for worksheet in selected if worksheet not in temporary_worksheets]
    assets = export_worksheet_assets(client, visible, published_views, directory)

    if temporary_worksheets:
        destination = resolve_temporary_destination(
            client,
            workbook,
            len(temporary_worksheets),
            allow_original_project=allow_original_project,
        )
        hidden_worksheets = [worksheet for worksheet in temporary_worksheets if worksheet in hidden_names]
        content = unhide_worksheets(
            client.download_workbook(workbook["id"], include_extract=True),
            hidden_worksheets,
        )
        temporary_name = f"nao-hidden-export-{uuid4().hex}"
        try:
            try:
                temporary_workbook = client.publish_workbook_copy(
                    content,
                    temporary_name,
                    destination.project_id,
                    temporary_worksheets,
                    personal_space_id=destination.personal_space_id,
                )
            except PersonalSpacePublishError as error:
                destination = resolve_original_project_destination(
                    workbook,
                    len(temporary_worksheets),
                    allow_original_project,
                    str(error),
                )
                temporary_workbook = client.publish_workbook_copy(
                    content,
                    temporary_name,
                    destination.project_id,
                    temporary_worksheets,
                )
        except AmbiguousWorkbookPublishError as error:
            recover_ambiguous_temporary_workbook(
                client,
                temporary_name,
                destination.project_id,
                destination.name,
                destination.personal_space_id,
                error,
            )
            raise
        temporary_id = str(temporary_workbook["id"])
        export_error: Exception | None = None
        try:
            temporary_views = temporary_workbook.get("views")
            views = (
                cast(list[dict[str, str]], temporary_views)
                if isinstance(temporary_views, list) and temporary_views
                else client.list_views(temporary_id)
            )
            assets.extend(export_worksheet_assets(client, temporary_worksheets, views, directory))
        except Exception as error:
            export_error = error
            raise
        finally:
            try:
                delete_temporary_workbook(
                    client,
                    temporary_name,
                    temporary_id,
                    destination.name,
                )
            except RuntimeError as cleanup_error:
                if export_error is None:
                    raise
                raise RuntimeError(
                    f"{cleanup_error} Hidden worksheet export also failed: {export_error}"
                ) from cleanup_error

    positions = {worksheet: position for position, worksheet in enumerate(selected)}
    return sorted(assets, key=lambda asset: positions[str(asset["worksheet"])])


def resolve_temporary_destination(
    client: TableauClient,
    workbook: dict[str, str],
    hidden_worksheet_count: int,
    allow_original_project: bool,
) -> TemporaryDestination:
    try:
        personal_space_id = client.get_personal_space_id(PERSONAL_SPACE_PUBLISH_API_VERSION)
        return TemporaryDestination(
            name="Personal Space",
            project_id="",
            personal_space_id=personal_space_id,
        )
    except ValueError as error:
        return resolve_original_project_destination(
            workbook,
            hidden_worksheet_count,
            allow_original_project,
            str(error),
        )


def resolve_original_project_destination(
    workbook: dict[str, str],
    hidden_worksheet_count: int,
    allow_original_project: bool,
    personal_space_error: str,
) -> TemporaryDestination:
    project_id = workbook.get("project_id", "")
    project_name = workbook.get("project_name") or "unknown project"
    if allow_original_project and project_id:
        return TemporaryDestination(
            name=project_name,
            project_id=project_id,
        )
    raise OriginalProjectConfirmationRequired(
        workbook_name=workbook.get("name") or workbook["id"],
        project_name=project_name,
        hidden_worksheet_count=hidden_worksheet_count,
        personal_space_error=personal_space_error,
        original_project_available=bool(project_id),
    )


def confirmation_required_result(
    error: OriginalProjectConfirmationRequired,
) -> dict[str, object]:
    error_code = (
        "original_project_confirmation_required" if error.original_project_available else "personal_space_unavailable"
    )
    return {
        "version": "1",
        "success": False,
        "error_code": error_code,
        "confirmation": {
            "workbook_name": error.workbook_name,
            "project_name": error.project_name,
            "hidden_worksheet_count": error.hidden_worksheet_count,
            "personal_space_error": error.personal_space_error,
            "original_project_available": error.original_project_available,
            "original_workbook_unchanged": True,
            "temporary_copy_deleted_after_export": True,
        },
        "errors": [str(error)],
    }


def delete_temporary_workbook(
    client: TableauClient,
    workbook_name: str,
    workbook_id: str,
    project_name: str,
) -> None:
    try:
        client.delete_workbook(workbook_id)
    except Exception as error:
        raise RuntimeError(
            f'Failed to delete temporary Tableau workbook "{workbook_name}" '
            f'(ID: {workbook_id}) from project "{project_name}": {error}'
        ) from error


def recover_ambiguous_temporary_workbook(
    client: TableauClient,
    workbook_name: str,
    project_id: str,
    project_name: str,
    personal_space_id: str | None,
    publish_error: Exception,
) -> None:
    last_lookup_error: Exception | None = None
    for attempt in range(TEMPORARY_RECOVERY_ATTEMPTS):
        try:
            matches = [
                workbook
                for workbook in client.list_workbooks()
                if workbook.get("name") == workbook_name
                and (not workbook.get("project_id") if personal_space_id else workbook.get("project_id") == project_id)
            ]
            last_lookup_error = None
        except Exception as error:
            matches = []
            last_lookup_error = error

        if len(matches) == 1:
            try:
                delete_temporary_workbook(
                    client,
                    workbook_name,
                    matches[0]["id"],
                    project_name,
                )
                return
            except RuntimeError as cleanup_error:
                raise RuntimeError(
                    f"{cleanup_error} Publication outcome was ambiguous: {publish_error}"
                ) from cleanup_error
        if len(matches) > 1:
            raise RuntimeError(
                f'Found multiple temporary Tableau workbooks named "{workbook_name}" in project "{project_name}" '
                f"after an ambiguous publication. Delete them manually. Publication error: {publish_error}"
            )
        if attempt + 1 < TEMPORARY_RECOVERY_ATTEMPTS:
            sleep(TEMPORARY_RECOVERY_DELAY_SECONDS)

    lookup_detail = f" Recovery lookup error: {last_lookup_error}" if last_lookup_error else ""
    raise RuntimeError(
        f'Could not confirm cleanup for temporary Tableau workbook "{workbook_name}" '
        f'in project "{project_name}" after an ambiguous publication. Check Tableau and delete it manually. '
        f"Publication error: {publish_error}.{lookup_detail}"
    )


def export_worksheet_assets(
    client: TableauClient,
    worksheet_names: list[str],
    views: list[dict[str, str]],
    directory: Path,
) -> list[dict[str, object]]:
    assets: list[dict[str, object]] = []

    for worksheet_name in worksheet_names:
        matches = matching_views(worksheet_name, views)
        if len(matches) != 1:
            reason = (
                "No published Tableau view matched this worksheet."
                if not matches
                else "Multiple published Tableau views matched this worksheet."
            )
            assets.append(
                {
                    "worksheet": worksheet_name,
                    "success": False,
                    "errors": [reason],
                }
            )
            continue

        view = matches[0]
        asset: dict[str, object] = {
            "worksheet": worksheet_name,
            "view_id": view["id"],
            "success": True,
            "errors": [],
        }
        filename = f"{safe_filename(worksheet_name)}-{safe_filename(view['id'])}"
        export_asset(
            asset,
            "data_path",
            directory / f"{filename}.csv",
            lambda: client.download_view_data(view["id"]),
        )
        export_asset(
            asset,
            "image_path",
            directory / f"{filename}.png",
            lambda: client.download_view_image(view["id"]),
        )
        asset["success"] = "data_path" in asset and "image_path" in asset
        assets.append(asset)

    return assets


def matching_views(
    worksheet_name: str,
    views: list[dict[str, str]],
) -> list[dict[str, str]]:
    exact_matches = [view for view in views if view["name"] == worksheet_name]
    return exact_matches or [view for view in views if normalize(view["name"]) == normalize(worksheet_name)]


def export_asset(
    asset: dict[str, object],
    path_key: str,
    path: Path,
    download: Callable[[], bytes],
) -> None:
    try:
        data = download()
        if not data:
            raise ValueError("Tableau returned an empty response.")
        path.write_bytes(data)
        asset[path_key] = str(path)
    except (ValueError, httpx.HTTPError, OSError) as error:
        cast(list[str], asset["errors"]).append(str(error))


def safe_filename(value: str) -> str:
    filename = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return filename or "worksheet"


@track_command("migrate-tableau")
def tableau(
    workbook: str,
    output: Annotated[Path | None, Parameter(name=["-o", "--output"])] = None,
    dashboard: Annotated[str | None, Parameter(name="--dashboard")] = None,
    assets_dir: Annotated[Path | None, Parameter(name="--assets-dir")] = None,
    project: Annotated[str | None, Parameter(name="--project")] = None,
    yes: Annotated[bool, Parameter(name=["-y", "--yes"])] = False,
) -> None:
    assets_dir = assets_dir or default_assets_directory(workbook, output)
    existing_paths = []
    if output is not None and output.exists():
        existing_paths.append(f"output file {escape(str(output))}")
    if assets_dir is not None and assets_dir.exists():
        existing_paths.append(f"assets directory {escape(str(assets_dir))}")
    if existing_paths:
        UI.error(
            f"Migration output already exists: {'; '.join(existing_paths)}. "
            "Choose new paths or remove the existing paths before retrying."
        )
        raise SystemExit(1)

    export_result = export_workbook(
        workbook,
        project,
        dashboard,
        assets_dir,
        allow_original_project=yes,
    )
    if export_result.get("error_code") == "original_project_confirmation_required" and not yes and is_interactive():
        confirmation = cast(dict[str, object], export_result["confirmation"])
        if confirm_original_project_publication(confirmation):
            export_result = export_workbook(
                workbook,
                project,
                dashboard,
                assets_dir,
                allow_original_project=True,
            )
        else:
            export_result = {
                "version": "1",
                "success": False,
                "error_code": "migration_cancelled",
                "errors": ["Tableau migration cancelled by the user."],
            }

    result = json.dumps(export_result, indent=2)
    if output is None:
        print(result)
        return

    if not export_result.get("success"):
        for error in cast(list[object], export_result.get("errors", [])):
            UI.error(escape(str(error)))
    for asset in cast(list[dict[str, object]], export_result.get("worksheet_assets", [])):
        if not asset.get("success"):
            worksheet = escape(str(asset.get("worksheet", "unknown worksheet")))
            for error in cast(list[object], asset.get("errors", [])):
                UI.error(f'Worksheet "{worksheet}": {escape(str(error))}')

    output.parent.mkdir(parents=True, exist_ok=True)
    try:
        with output.open("x", encoding="utf-8") as output_file:
            output_file.write(f"{result}\n")
    except FileExistsError:
        UI.error(
            f"Output file already exists: {escape(str(output))}. Choose another path or remove it before retrying."
        )
        raise SystemExit(1) from None


def is_interactive() -> bool:
    return sys.stdin.isatty() and sys.stdout.isatty()


def confirm_original_project_publication(confirmation: dict[str, object]) -> bool:
    workbook_name = str(confirmation["workbook_name"])
    project_name = str(confirmation["project_name"])
    hidden_count = int(cast(int, confirmation["hidden_worksheet_count"]))
    worksheet_label = f"{hidden_count} hidden worksheet"
    if hidden_count != 1:
        worksheet_label += "s"

    UI.warn("Tableau Personal Space is unavailable.")
    UI.print(
        f'To export {worksheet_label} accurately, nao can publish a temporary visible copy of "{workbook_name}" '
        f'in its original Tableau project, "{project_name}".'
    )
    UI.print(
        "People who can access that project may briefly see or export the temporary copy. "
        "The original workbook will not be changed or overwritten. nao will delete the copy after export "
        "and report its name and ID if cleanup fails."
    )
    return ask_confirm("Continue with temporary publication in the original project?", default=False)


def default_assets_directory(workbook: str, output: Path | None) -> Path | None:
    if output is not None:
        return output.parent / f"{output.stem}-assets"
    return None
