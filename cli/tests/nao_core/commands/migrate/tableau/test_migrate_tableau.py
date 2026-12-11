from pathlib import Path
from unittest.mock import MagicMock, call, patch

import pytest

from nao_core.commands.migrate.tableau.migrate_tableau import (
    HIDDEN_WORKSHEET_OPT_IN_ERROR,
    create_assets_directory,
    default_assets_directory,
    delete_temporary_workbook,
    export_asset,
    export_selected_worksheet_assets,
    export_workbook,
    export_worksheet_assets,
    load_tableau_config,
    tableau_export_workbook,
)

HIDDEN_WORKBOOK = b"""
<workbook>
  <worksheets><worksheet name="Hidden" /></worksheets>
  <windows><window class="worksheet" name="Hidden" hidden="true" /></windows>
</workbook>
"""


def test_local_workbook_returns_unsupported_failure(tmp_path: Path) -> None:
    workbook = tmp_path / "local.twb"
    workbook.write_text("<workbook />", encoding="utf-8")

    assert export_workbook(workbook) == {
        "version": "1",
        "success": False,
        "errors": [
            (
                "Local Tableau workbook migration is unsupported because worksheet CSV and image assets "
                "require a published Tableau workbook. Pass its Tableau Cloud workbook name instead."
            )
        ],
    }


def test_load_tableau_config_from_nao_config(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (tmp_path / "nao_config.yaml").write_text(
        """
project_name: example
tableau:
  server: https://tableau.example.com
  pat_name: name
  pat_value: value
""".lstrip()
    )
    monkeypatch.chdir(tmp_path)

    config = load_tableau_config()

    assert config.server == "https://tableau.example.com"
    assert config.site_name == ""
    assert config.pat_name == "name"
    assert config.pat_value == "value"
    assert config.api_version == "3.21"


def test_tableau_export_uses_interactions_key(tmp_path: Path) -> None:
    client = MagicMock()
    client.find_workbook.return_value = {"id": "workbook-id", "name": "Sales"}
    client.download_workbook.return_value = b"<workbook />"
    client.list_views.return_value = []
    parsed_workbook = {
        "worksheets": ["Sales", "Profit"],
        "dashboards": [{"name": "Overview", "worksheets": ["Sales"]}],
    }

    with (
        patch("nao_core.commands.migrate.tableau.migrate_tableau.tempfile.mkdtemp", return_value=str(tmp_path)),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.load_tableau_config"),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.TableauClient") as client_class,
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.parse_workbook",
            return_value=parsed_workbook,
        ) as parse_workbook,
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.parse_filters",
            return_value={"controls": []},
        ) as parse_filters,
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_worksheet_assets",
            return_value=[],
        ) as export_worksheet_assets,
    ):
        client_class.return_value.__enter__.return_value = client
        result = tableau_export_workbook("Sales", None, "Overview")

    assert result["workbook"] == parsed_workbook
    assert result["interactions"] == {"controls": []}
    assert result["assets_directory"] == str(tmp_path)
    assert "definition" not in result
    parse_workbook.assert_called_once_with(b"<workbook />", "Overview")
    parse_filters.assert_called_once_with(b"<workbook />", "Overview")
    export_worksheet_assets.assert_called_once_with(client, ["Sales"], [], tmp_path)


def test_hidden_worksheets_require_explicit_export_opt_in(tmp_path: Path) -> None:
    client = MagicMock()

    with patch(
        "nao_core.commands.migrate.tableau.migrate_tableau.export_worksheet_assets",
        return_value=[{"worksheet": "Visible", "success": True}],
    ):
        assets = export_selected_worksheet_assets(
            client,
            {"id": "workbook-id", "project_id": "project-id"},
            {
                "worksheets": ["Hidden", "Visible"],
                "hidden_worksheets": ["Hidden"],
                "dashboards": [],
            },
            None,
            [{"id": "visible-id", "name": "Visible"}],
            tmp_path,
        )

    assert assets == [
        {
            "worksheet": "Hidden",
            "success": False,
            "errors": [HIDDEN_WORKSHEET_OPT_IN_ERROR],
        },
        {"worksheet": "Visible", "success": True},
    ]
    client.download_workbook.assert_not_called()
    client.publish_workbook_copy.assert_not_called()
    client.delete_workbook.assert_not_called()


def test_tableau_export_uses_temporary_copy_for_hidden_worksheets(tmp_path: Path) -> None:
    client = MagicMock()
    client.find_workbook.return_value = {
        "id": "workbook-id",
        "name": "Sales",
        "project_id": "project-id",
    }
    client.download_workbook.side_effect = [b"<workbook />", HIDDEN_WORKBOOK]
    original_views = [{"id": "visible-id", "name": "Visible"}]
    temporary_views = [{"id": "hidden-id", "name": "Hidden"}]
    client.list_views.return_value = original_views
    client.publish_workbook_copy.return_value = {
        "id": "temporary-id",
        "view_ids": ["hidden-id"],
        "views": temporary_views,
    }
    parsed_workbook = {
        "worksheets": ["Hidden", "Visible"],
        "hidden_worksheets": ["Hidden"],
        "dashboards": [],
    }

    with (
        patch("nao_core.commands.migrate.tableau.migrate_tableau.tempfile.mkdtemp", return_value=str(tmp_path)),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.load_tableau_config"),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.TableauClient") as client_class,
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.parse_workbook",
            return_value=parsed_workbook,
        ),
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.parse_filters",
            return_value={"controls": []},
        ),
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_worksheet_assets",
            side_effect=[
                [{"worksheet": "Visible"}],
                [{"worksheet": "Hidden"}],
            ],
        ) as export_worksheet_assets,
    ):
        client_class.return_value.__enter__.return_value = client
        result = tableau_export_workbook("Sales", None, export_hidden_worksheets=True)

    assert result["worksheet_assets"] == [
        {"worksheet": "Hidden"},
        {"worksheet": "Visible"},
    ]
    client.download_workbook.assert_has_calls(
        [
            call("workbook-id"),
            call("workbook-id", include_extract=True),
        ]
    )
    publish_arguments = client.publish_workbook_copy.call_args.args
    assert b'hidden="true"' not in publish_arguments[0]
    assert publish_arguments[1].startswith("nao-hidden-export-")
    assert publish_arguments[2:] == ("project-id", ["Hidden"])
    assert client.publish_workbook_copy.call_args.kwargs == {"personal_space_id": None}
    export_worksheet_assets.assert_has_calls(
        [
            call(client, ["Visible"], original_views, tmp_path),
            call(client, ["Hidden"], temporary_views, tmp_path),
        ]
    )
    client.delete_workbook.assert_called_once_with("temporary-id")


def test_hidden_worksheet_export_deletes_temporary_copy_after_failure(tmp_path: Path) -> None:
    client = MagicMock()
    client.download_workbook.return_value = HIDDEN_WORKBOOK
    client.publish_workbook_copy.return_value = {
        "id": "temporary-id",
        "views": [{"id": "hidden-id", "name": "Hidden"}],
    }

    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_worksheet_assets",
            side_effect=[[], RuntimeError("Export failed")],
        ),
        pytest.raises(RuntimeError, match="Export failed"),
    ):
        export_selected_worksheet_assets(
            client,
            {"id": "workbook-id", "project_id": "project-id"},
            {
                "worksheets": ["Hidden"],
                "hidden_worksheets": ["Hidden"],
                "dashboards": [],
            },
            None,
            [],
            tmp_path,
            export_hidden_worksheets=True,
        )

    client.delete_workbook.assert_called_once_with("temporary-id")


def test_temporary_workbook_cleanup_error_identifies_resource() -> None:
    client = MagicMock()
    client.delete_workbook.side_effect = ValueError("Delete forbidden")

    with pytest.raises(RuntimeError) as error:
        delete_temporary_workbook(
            client,
            "temporary-name",
            "temporary-id",
            "Analytics",
        )

    message = str(error.value)
    assert "temporary-name" in message
    assert "temporary-id" in message
    assert "Analytics" in message
    assert "Delete forbidden" in message


def test_cleanup_error_also_reports_hidden_export_failure(tmp_path: Path) -> None:
    client = MagicMock()
    client.download_workbook.return_value = HIDDEN_WORKBOOK
    client.publish_workbook_copy.return_value = {
        "id": "temporary-id",
        "views": [{"id": "hidden-id", "name": "Hidden"}],
    }
    client.delete_workbook.side_effect = ValueError("Delete forbidden")

    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_worksheet_assets",
            side_effect=[[], RuntimeError("Export failed")],
        ),
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.uuid4",
            return_value=MagicMock(hex="fixed"),
        ),
        pytest.raises(RuntimeError) as error,
    ):
        export_selected_worksheet_assets(
            client,
            {
                "id": "workbook-id",
                "project_id": "project-id",
                "project_name": "Analytics",
            },
            {
                "worksheets": ["Hidden"],
                "hidden_worksheets": ["Hidden"],
                "dashboards": [],
            },
            None,
            [],
            tmp_path,
            export_hidden_worksheets=True,
        )

    message = str(error.value)
    assert "nao-hidden-export-fixed" in message
    assert "temporary-id" in message
    assert "Analytics" in message
    assert "Delete forbidden" in message
    assert "Export failed" in message


def test_assets_directory_is_explicit_and_not_overwritten(tmp_path: Path) -> None:
    assets_directory = tmp_path / "assets"

    assert create_assets_directory(assets_directory) == assets_directory
    assert assets_directory.is_dir()
    with pytest.raises(FileExistsError):
        create_assets_directory(assets_directory)


def test_assets_directory_defaults_next_to_output(tmp_path: Path) -> None:
    output = tmp_path / "migration.json"

    assert default_assets_directory("Sales", output) == tmp_path / "migration-assets"


def test_export_worksheet_assets_writes_data_and_image(tmp_path: Path) -> None:
    client = MagicMock()
    client.download_view_data.return_value = b"region,sales\nEast,10\n"
    client.download_view_image.return_value = b"png"

    assets = export_worksheet_assets(
        client,
        ["Sales by Region"],
        [{"id": "view-id", "name": "Sales by Region"}],
        tmp_path,
    )

    assert assets == [
        {
            "worksheet": "Sales by Region",
            "view_id": "view-id",
            "success": True,
            "errors": [],
            "data_path": str(tmp_path / "sales-by-region-view-id.csv"),
            "image_path": str(tmp_path / "sales-by-region-view-id.png"),
        }
    ]
    assert (tmp_path / "sales-by-region-view-id.csv").read_bytes() == b"region,sales\nEast,10\n"
    assert (tmp_path / "sales-by-region-view-id.png").read_bytes() == b"png"


def test_export_worksheet_assets_reports_missing_and_duplicate_views(tmp_path: Path) -> None:
    assets = export_worksheet_assets(
        MagicMock(),
        ["Missing", "Duplicate"],
        [
            {"id": "view-1", "name": "Duplicate"},
            {"id": "view-2", "name": "Duplicate"},
        ],
        tmp_path,
    )

    assert assets == [
        {
            "worksheet": "Missing",
            "success": False,
            "errors": ["No published Tableau view matched this worksheet."],
        },
        {
            "worksheet": "Duplicate",
            "success": False,
            "errors": ["Multiple published Tableau views matched this worksheet."],
        },
    ]


def test_export_asset_collects_errors(tmp_path: Path) -> None:
    asset: dict[str, object] = {"errors": []}

    export_asset(asset, "data_path", tmp_path / "data.csv", failed_download)

    assert asset == {"errors": ["Download failed"]}


def failed_download() -> bytes:
    raise ValueError("Download failed")
