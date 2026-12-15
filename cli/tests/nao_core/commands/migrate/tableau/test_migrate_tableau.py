import json
from pathlib import Path
from unittest.mock import MagicMock, call, patch

import pytest

from nao_core.commands.migrate.tableau.client import (
    AmbiguousWorkbookPublishError,
    PersonalSpacePublishError,
)
from nao_core.commands.migrate.tableau.migrate_tableau import (
    OriginalProjectConfirmationRequired,
    TemporaryDestination,
    confirmation_required_result,
    create_assets_directory,
    default_assets_directory,
    delete_temporary_workbook,
    export_asset,
    export_selected_worksheet_assets,
    export_workbook,
    export_worksheet_assets,
    load_tableau_config,
    resolve_temporary_destination,
    tableau,
    tableau_export_workbook,
    write_filter_state_sidecars,
)

HIDDEN_WORKBOOK = b"""
<workbook>
  <worksheets><worksheet name="Hidden" /></worksheets>
  <windows><window class="worksheet" name="Hidden" hidden="true" /></windows>
</workbook>
"""
MIXED_WORKBOOK = b"""
<workbook>
  <worksheets>
    <worksheet name="Hidden" />
    <worksheet name="Unpublished" />
  </worksheets>
  <windows>
    <window class="worksheet" name="Hidden" hidden="true" />
  </windows>
</workbook>
"""


def confirmation_result() -> dict[str, object]:
    return confirmation_required_result(
        OriginalProjectConfirmationRequired(
            workbook_name="Sales",
            project_name="Analytics",
            hidden_worksheet_count=2,
            personal_space_error="Personal Space is read-only",
            original_project_available=True,
        )
    )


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


def test_cleanup_failure_returns_structured_error() -> None:
    message = (
        'Failed to delete temporary Tableau workbook "nao-hidden-export-fixed" '
        '(ID: temporary-id) from project "Analytics": Delete forbidden'
    )

    with patch(
        "nao_core.commands.migrate.tableau.migrate_tableau.tableau_export_workbook",
        side_effect=RuntimeError(message),
    ):
        assert export_workbook("Sales") == {
            "version": "1",
            "success": False,
            "errors": [message],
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
    published_views = [{"id": "sales-id", "name": "Sales"}]
    client.list_views.return_value = published_views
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
    export_worksheet_assets.assert_called_once_with(client, ["Sales"], published_views, tmp_path)


def test_temporary_destination_prefers_personal_space() -> None:
    client = MagicMock()
    client.get_personal_space_id.return_value = "personal-space-id"

    assert resolve_temporary_destination(
        client,
        {
            "id": "workbook-id",
            "name": "Sales",
            "project_id": "project-id",
            "project_name": "Analytics",
        },
        hidden_worksheet_count=2,
        allow_original_project=False,
    ) == TemporaryDestination(
        name="Personal Space",
        project_id="",
        personal_space_id="personal-space-id",
    )
    client.get_personal_space_id.assert_called_once_with("3.29")


def test_temporary_destination_requires_confirmation_for_original_project() -> None:
    client = MagicMock()
    client.get_personal_space_id.side_effect = ValueError("Personal Space is read-only")

    with pytest.raises(OriginalProjectConfirmationRequired) as error:
        resolve_temporary_destination(
            client,
            {
                "id": "workbook-id",
                "name": "Sales",
                "project_id": "project-id",
                "project_name": "Analytics",
            },
            hidden_worksheet_count=2,
            allow_original_project=False,
        )

    assert error.value.workbook_name == "Sales"
    assert error.value.project_name == "Analytics"
    assert error.value.hidden_worksheet_count == 2
    assert error.value.personal_space_error == "Personal Space is read-only"
    assert error.value.original_project_available is True


def test_temporary_destination_uses_original_project_after_confirmation() -> None:
    client = MagicMock()
    client.get_personal_space_id.side_effect = ValueError("Personal Space is read-only")

    assert resolve_temporary_destination(
        client,
        {
            "id": "workbook-id",
            "name": "Sales",
            "project_id": "project-id",
            "project_name": "Analytics",
        },
        hidden_worksheet_count=2,
        allow_original_project=True,
    ) == TemporaryDestination(
        name="Analytics",
        project_id="project-id",
    )


def test_temporary_destination_cannot_fallback_without_original_project() -> None:
    client = MagicMock()
    client.get_personal_space_id.side_effect = ValueError("Personal Space is read-only")

    with pytest.raises(OriginalProjectConfirmationRequired) as error:
        resolve_temporary_destination(
            client,
            {
                "id": "workbook-id",
                "name": "Private Sales",
                "project_id": "",
                "project_name": "Personal Space",
            },
            hidden_worksheet_count=1,
            allow_original_project=True,
        )

    assert error.value.original_project_available is False
    assert "no standard original project exists" in str(error.value)


def test_confirmation_result_is_structured_for_agents() -> None:
    result = confirmation_result()

    assert result["error_code"] == "original_project_confirmation_required"
    assert result["confirmation"] == {
        "workbook_name": "Sales",
        "project_name": "Analytics",
        "hidden_worksheet_count": 2,
        "personal_space_error": "Personal Space is read-only",
        "original_project_available": True,
        "original_workbook_unchanged": True,
        "temporary_copy_deleted_after_export": True,
    }


def test_export_workbook_returns_confirmation_result() -> None:
    with patch(
        "nao_core.commands.migrate.tableau.migrate_tableau.tableau_export_workbook",
        side_effect=OriginalProjectConfirmationRequired(
            workbook_name="Sales",
            project_name="Analytics",
            hidden_worksheet_count=2,
            personal_space_error="Personal Space is read-only",
            original_project_available=True,
        ),
    ):
        result = export_workbook("Sales")

    assert result["error_code"] == "original_project_confirmation_required"


def test_noninteractive_command_returns_confirmation_without_prompt(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_workbook",
            return_value=confirmation_result(),
        ),
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.is_interactive",
            return_value=False,
        ),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.confirm_original_project_publication") as confirm,
    ):
        tableau("Sales")

    assert json.loads(capsys.readouterr().out)["error_code"] == "original_project_confirmation_required"
    confirm.assert_not_called()


def test_interactive_command_retries_after_confirmation(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_workbook",
            side_effect=[confirmation_result(), {"version": "1", "success": True}],
        ) as export_workbook,
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.is_interactive",
            return_value=True,
        ),
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.confirm_original_project_publication",
            return_value=True,
        ),
    ):
        tableau("Sales")

    assert json.loads(capsys.readouterr().out)["success"] is True
    assert export_workbook.call_args_list[0].kwargs["allow_original_project"] is False
    assert export_workbook.call_args_list[1].kwargs["allow_original_project"] is True


def test_yes_preapproves_original_project_for_agent(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_workbook",
            return_value={"version": "1", "success": True},
        ) as export_workbook,
        patch("nao_core.commands.migrate.tableau.migrate_tableau.is_interactive") as is_interactive,
    ):
        tableau("Sales", yes=True)

    assert json.loads(capsys.readouterr().out)["success"] is True
    assert export_workbook.call_args.kwargs["allow_original_project"] is True
    is_interactive.assert_not_called()


def test_tableau_prints_errors_when_writing_output(tmp_path: Path) -> None:
    output = tmp_path / "migration.json"
    export_result = {
        "version": "1",
        "success": False,
        "errors": ["First failure", "Second failure"],
    }

    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_workbook",
            return_value=export_result,
        ),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.UI.error") as print_error,
    ):
        tableau("Sales", output=output)

    print_error.assert_has_calls([call("First failure"), call("Second failure")])
    assert json.loads(output.read_text(encoding="utf-8")) == export_result


def test_tableau_prints_worksheet_errors_when_writing_output(tmp_path: Path) -> None:
    output = tmp_path / "migration.json"
    export_result = {
        "version": "1",
        "success": True,
        "errors": [],
        "worksheet_assets": [
            {
                "worksheet": "Revenue",
                "success": False,
                "errors": ["Image download failed", "CSV download failed"],
            },
            {
                "worksheet": "Orders",
                "success": True,
                "errors": [],
            },
        ],
    }

    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_workbook",
            return_value=export_result,
        ),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.UI.error") as print_error,
    ):
        tableau("Sales", output=output)

    print_error.assert_has_calls(
        [
            call('Worksheet "Revenue": Image download failed'),
            call('Worksheet "Revenue": CSV download failed'),
        ]
    )
    assert print_error.call_count == 2
    assert json.loads(output.read_text(encoding="utf-8")) == export_result


def test_tableau_escapes_rich_markup_in_errors(tmp_path: Path) -> None:
    output = tmp_path / "migration.json"
    export_result = {
        "version": "1",
        "success": False,
        "errors": ["Top-level [/failure]"],
        "worksheet_assets": [
            {
                "worksheet": "Sales [/forecast]",
                "success": False,
                "errors": ["Image [/failure]"],
            }
        ],
    }

    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_workbook",
            return_value=export_result,
        ),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.UI.error") as print_error,
    ):
        tableau("Sales", output=output)

    print_error.assert_has_calls(
        [
            call(r"Top-level \[/failure]"),
            call(r'Worksheet "Sales \[/forecast]": Image \[/failure]'),
        ]
    )
    assert json.loads(output.read_text(encoding="utf-8")) == export_result


def test_tableau_does_not_overwrite_existing_output(tmp_path: Path) -> None:
    output = tmp_path / "migration.json"
    assets_directory = tmp_path / "migration-assets"
    output.write_text("original result\n", encoding="utf-8")
    assets_directory.mkdir()

    with (
        patch("nao_core.commands.migrate.tableau.migrate_tableau.export_workbook") as export_workbook,
        patch("nao_core.commands.migrate.tableau.migrate_tableau.UI.error") as print_error,
        pytest.raises(SystemExit) as exit_error,
    ):
        tableau("Sales", output=output)

    assert exit_error.value.code == 1
    export_workbook.assert_not_called()
    assert output.read_text(encoding="utf-8") == "original result\n"
    print_error.assert_called_once_with(
        f"Migration output already exists: output file {output}; assets directory {assets_directory}. "
        "Choose new paths or remove the existing paths before retrying."
    )


def test_tableau_does_not_export_into_existing_assets_directory(tmp_path: Path) -> None:
    output = tmp_path / "migration.json"
    assets_directory = tmp_path / "migration-assets"
    assets_directory.mkdir()

    with (
        patch("nao_core.commands.migrate.tableau.migrate_tableau.export_workbook") as export_workbook,
        patch("nao_core.commands.migrate.tableau.migrate_tableau.UI.error") as print_error,
        pytest.raises(SystemExit) as exit_error,
    ):
        tableau("Sales", output=output)

    assert exit_error.value.code == 1
    export_workbook.assert_not_called()
    assert not output.exists()
    print_error.assert_called_once_with(
        f"Migration output already exists: assets directory {assets_directory}. "
        "Choose new paths or remove the existing paths before retrying."
    )


def test_tableau_exits_if_output_appears_during_export(tmp_path: Path) -> None:
    output = tmp_path / "migration.json"
    output.write_text("other process result\n", encoding="utf-8")

    with (
        patch.object(Path, "exists", return_value=False),
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.export_workbook",
            return_value={"version": "1", "success": True, "errors": []},
        ),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.UI.error") as print_error,
        pytest.raises(SystemExit) as exit_error,
    ):
        tableau("Sales", output=output)

    assert exit_error.value.code == 1
    assert output.read_text(encoding="utf-8") == "other process result\n"
    print_error.assert_called_once_with(
        f"Output file already exists: {output}. Choose another path or remove it before retrying."
    )


def test_tableau_export_uses_temporary_copy_for_hidden_worksheets(tmp_path: Path) -> None:
    client = MagicMock()
    client.find_workbook.return_value = {
        "id": "workbook-id",
        "name": "Sales",
        "project_id": "project-id",
    }
    client.download_workbook.side_effect = [b"<workbook />", MIXED_WORKBOOK]
    client.get_personal_space_id.return_value = "personal-space-id"
    original_views = [{"id": "visible-id", "name": "Visible"}]
    temporary_views = [
        {"id": "hidden-id", "name": "Hidden"},
        {"id": "unpublished-id", "name": "Unpublished"},
    ]
    client.list_views.return_value = original_views
    client.publish_workbook_copy.return_value = {
        "id": "temporary-id",
        "view_ids": ["hidden-id"],
        "views": temporary_views,
    }
    parsed_workbook = {
        "worksheets": ["Hidden", "Unpublished", "Visible"],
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
                [
                    {
                        "worksheet": "Visible",
                        "success": True,
                        "errors": [],
                        "data_path": str(tmp_path / "visible.csv"),
                    }
                ],
                [
                    {
                        "worksheet": "Hidden",
                        "success": True,
                        "errors": [],
                        "data_path": str(tmp_path / "hidden.csv"),
                    },
                    {
                        "worksheet": "Unpublished",
                        "success": True,
                        "errors": [],
                        "data_path": str(tmp_path / "unpublished.csv"),
                    },
                ],
            ],
        ) as export_worksheet_assets,
    ):
        client_class.return_value.__enter__.return_value = client
        result = tableau_export_workbook("Sales", None)

    assert result["worksheet_assets"] == [
        {
            "worksheet": "Hidden",
            "success": True,
            "errors": [],
            "data_path": str(tmp_path / "hidden.csv"),
            "filter_state_path": str(tmp_path / "hidden.filters.json"),
        },
        {
            "worksheet": "Unpublished",
            "success": True,
            "errors": [],
            "data_path": str(tmp_path / "unpublished.csv"),
            "filter_state_path": str(tmp_path / "unpublished.filters.json"),
        },
        {
            "worksheet": "Visible",
            "success": True,
            "errors": [],
            "data_path": str(tmp_path / "visible.csv"),
            "filter_state_path": str(tmp_path / "visible.filters.json"),
        },
    ]
    assert (tmp_path / "hidden.filters.json").is_file()
    assert (tmp_path / "visible.filters.json").is_file()
    client.download_workbook.assert_has_calls(
        [
            call("workbook-id"),
            call("workbook-id", include_extract=True),
        ]
    )
    publish_arguments = client.publish_workbook_copy.call_args.args
    assert b'hidden="true"' not in publish_arguments[0]
    assert publish_arguments[1].startswith("nao-hidden-export-")
    assert publish_arguments[2:] == ("", ["Hidden", "Unpublished"])
    assert client.publish_workbook_copy.call_args.kwargs == {"personal_space_id": "personal-space-id"}
    client.get_personal_space_id.assert_called_once_with("3.29")
    export_worksheet_assets.assert_has_calls(
        [
            call(client, ["Visible"], original_views, tmp_path),
            call(client, ["Hidden", "Unpublished"], temporary_views, tmp_path),
        ]
    )
    client.delete_workbook.assert_called_once_with("temporary-id")


def test_personal_space_publish_failure_requires_original_project_confirmation(
    tmp_path: Path,
) -> None:
    client = MagicMock()
    client.get_personal_space_id.return_value = "personal-space-id"
    client.download_workbook.return_value = HIDDEN_WORKBOOK
    client.publish_workbook_copy.side_effect = PersonalSpacePublishError("Personal Space publishing is disabled")

    with pytest.raises(OriginalProjectConfirmationRequired) as error:
        export_selected_worksheet_assets(
            client,
            {
                "id": "workbook-id",
                "name": "Sales",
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
        )

    assert error.value.personal_space_error == "Personal Space publishing is disabled"
    client.delete_workbook.assert_not_called()


def test_approved_fallback_retries_publish_in_original_project(tmp_path: Path) -> None:
    client = MagicMock()
    client.get_personal_space_id.return_value = "personal-space-id"
    client.download_workbook.return_value = HIDDEN_WORKBOOK
    client.publish_workbook_copy.side_effect = [
        PersonalSpacePublishError("Personal Space publishing is disabled"),
        {
            "id": "temporary-id",
            "views": [{"id": "hidden-id", "name": "Hidden"}],
        },
    ]

    with patch(
        "nao_core.commands.migrate.tableau.migrate_tableau.export_worksheet_assets",
        side_effect=[[], [{"worksheet": "Hidden"}]],
    ):
        assets = export_selected_worksheet_assets(
            client,
            {
                "id": "workbook-id",
                "name": "Sales",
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
            allow_original_project=True,
        )

    assert assets == [{"worksheet": "Hidden"}]
    assert client.publish_workbook_copy.call_args_list[0].args[2] == ""
    assert client.publish_workbook_copy.call_args_list[1].args[2] == "project-id"
    client.delete_workbook.assert_called_once_with("temporary-id")


def test_hidden_worksheet_export_deletes_temporary_copy_after_failure(tmp_path: Path) -> None:
    client = MagicMock()
    client.download_workbook.return_value = HIDDEN_WORKBOOK
    client.get_personal_space_id.return_value = "personal-space-id"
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
        )

    client.delete_workbook.assert_called_once_with("temporary-id")


def test_ambiguous_publish_recovers_temporary_copy_by_name(tmp_path: Path) -> None:
    client = MagicMock()
    client.download_workbook.return_value = HIDDEN_WORKBOOK
    client.get_personal_space_id.return_value = "personal-space-id"
    client.publish_workbook_copy.side_effect = AmbiguousWorkbookPublishError("Response timed out")
    client.list_workbooks.return_value = [
        {
            "id": "recovered-id",
            "name": "nao-hidden-export-fixed",
            "project_id": "",
        }
    ]

    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.uuid4",
            return_value=MagicMock(hex="fixed"),
        ),
        pytest.raises(AmbiguousWorkbookPublishError, match="Response timed out"),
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
        )

    client.delete_workbook.assert_called_once_with("recovered-id")


def test_ambiguous_publish_without_match_requires_manual_cleanup(tmp_path: Path) -> None:
    client = MagicMock()
    client.download_workbook.return_value = HIDDEN_WORKBOOK
    client.get_personal_space_id.return_value = "personal-space-id"
    client.publish_workbook_copy.side_effect = AmbiguousWorkbookPublishError("Response timed out")
    client.list_workbooks.return_value = []

    with (
        patch(
            "nao_core.commands.migrate.tableau.migrate_tableau.uuid4",
            return_value=MagicMock(hex="fixed"),
        ),
        patch("nao_core.commands.migrate.tableau.migrate_tableau.sleep"),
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
        )

    message = str(error.value)
    assert "nao-hidden-export-fixed" in message
    assert "Personal Space" in message
    assert "Response timed out" in message
    assert "delete it manually" in message
    assert client.list_workbooks.call_count == 3
    client.delete_workbook.assert_not_called()


def test_explicit_publish_failure_does_not_delete_by_name(tmp_path: Path) -> None:
    client = MagicMock()
    client.download_workbook.return_value = HIDDEN_WORKBOOK
    client.get_personal_space_id.return_value = "personal-space-id"
    client.publish_workbook_copy.side_effect = ValueError("409 Conflict")

    with pytest.raises(ValueError, match="409 Conflict"):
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
        )

    client.list_workbooks.assert_not_called()
    client.delete_workbook.assert_not_called()


def test_hidden_export_requires_writable_personal_space(tmp_path: Path) -> None:
    client = MagicMock()
    client.download_workbook.return_value = HIDDEN_WORKBOOK
    client.get_personal_space_id.side_effect = ValueError("404 Personal Space not found")

    with pytest.raises(ValueError, match="Personal Space is unavailable") as error:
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
        )

    assert "404 Personal Space not found" in str(error.value)
    client.publish_workbook_copy.assert_not_called()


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
    client.get_personal_space_id.return_value = "personal-space-id"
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
        )

    message = str(error.value)
    assert "nao-hidden-export-fixed" in message
    assert "temporary-id" in message
    assert "Personal Space" in message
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


def test_assets_directory_is_temporary_without_output() -> None:
    assert default_assets_directory("Sales", None) is None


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


def test_write_filter_state_sidecars_records_each_worksheets_saved_state(tmp_path: Path) -> None:
    orders_filter = {
        "worksheet": "Orders",
        "field": "[status]",
        "mode": "include",
        "values": ["shipped"],
    }
    revenue_filter = {
        "worksheet": "Revenue",
        "field": "[status]",
        "mode": "include",
        "values": ["completed"],
    }
    assets: list[dict[str, object]] = [
        {
            "worksheet": worksheet,
            "success": True,
            "errors": [],
            "data_path": str(tmp_path / f"{worksheet.lower()}.csv"),
        }
        for worksheet in ["Orders", "Revenue", "Customers"]
    ]

    write_filter_state_sidecars(
        assets,
        {
            "filters": [orders_filter, revenue_filter],
            "parameters": [
                {
                    "field": "[Parameter 1]",
                    "caption": "Revenue threshold",
                    "current_value": "50",
                    "default_value": "25",
                    "target_worksheets": ["Revenue"],
                }
            ],
        },
    )

    orders_state = json.loads((tmp_path / "orders.filters.json").read_text(encoding="utf-8"))
    revenue_state = json.loads((tmp_path / "revenue.filters.json").read_text(encoding="utf-8"))
    customers_state = json.loads((tmp_path / "customers.filters.json").read_text(encoding="utf-8"))

    assert orders_state == {
        "version": "1",
        "worksheet": "Orders",
        "source": "saved_workbook_state",
        "filters": [orders_filter],
        "parameters": [],
    }
    assert revenue_state == {
        "version": "1",
        "worksheet": "Revenue",
        "source": "saved_workbook_state",
        "filters": [revenue_filter],
        "parameters": [
            {
                "field": "[Parameter 1]",
                "caption": "Revenue threshold",
                "current_value": "50",
                "default_value": "25",
            }
        ],
    }
    assert customers_state == {
        "version": "1",
        "worksheet": "Customers",
        "source": "saved_workbook_state",
        "filters": [],
        "parameters": [],
    }
    assert [asset["filter_state_path"] for asset in assets] == [
        str(tmp_path / "orders.filters.json"),
        str(tmp_path / "revenue.filters.json"),
        str(tmp_path / "customers.filters.json"),
    ]


def test_write_filter_state_sidecars_marks_write_failure(tmp_path: Path) -> None:
    asset: dict[str, object] = {
        "worksheet": "Orders",
        "success": True,
        "errors": [],
        "data_path": str(tmp_path / "orders.csv"),
    }

    with patch.object(Path, "write_text", side_effect=OSError("Disk full")):
        write_filter_state_sidecars([asset], {})

    assert asset == {
        "worksheet": "Orders",
        "success": False,
        "errors": ["Disk full"],
        "data_path": str(tmp_path / "orders.csv"),
    }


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
