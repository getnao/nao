from collections.abc import Callable
from unittest.mock import patch

import httpx
import pytest

from nao_core.commands.migrate.tableau import client as tableau_client
from nao_core.commands.migrate.tableau.client import (
    AmbiguousWorkbookPublishError,
    PersonalSpacePublishError,
    TableauClient,
    raise_for_tableau_status,
    workbook_publish_payload,
)
from nao_core.config import TableauConfig


def test_config_allows_empty_default_site() -> None:
    config = TableauConfig(
        server="https://tableau.example.com",
        pat_name="name",
        pat_value="value",
    )

    assert config.site_name == ""


def test_list_views_reads_every_page() -> None:
    requested_pages: list[int] = []

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.headers["X-Tableau-Auth"] == "token"
        assert request.headers["Accept"] == "application/json"
        page_number = int(request.url.params["pageNumber"])
        requested_pages.append(page_number)
        return httpx.Response(
            200,
            json={
                "pagination": {"pageNumber": page_number, "pageSize": 1, "totalAvailable": 2},
                "views": {"view": [{"id": f"view-{page_number}", "name": f"View {page_number}"}]},
            },
            request=request,
        )

    client = TableauClient(_tableau_config(api_version="3.21"), transport=_signed_in_transport(respond))

    with client:
        assert client.list_views("workbook-id") == [
            {"id": "view-1", "name": "View 1", "content_url": ""},
            {"id": "view-2", "name": "View 2", "content_url": ""},
        ]

    assert requested_pages == [1, 2]


def test_list_workbooks_reads_json() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "pagination": {"pageNumber": 1, "pageSize": 1000, "totalAvailable": 1},
                "workbooks": {
                    "workbook": [
                        {
                            "id": "workbook-id",
                            "name": "Sales",
                            "contentUrl": "sales",
                            "project": {"id": "project-id", "name": "Analytics"},
                        }
                    ]
                },
            },
            request=request,
        )

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with client:
        assert client.list_workbooks() == [
            {
                "id": "workbook-id",
                "name": "Sales",
                "content_url": "sales",
                "project_id": "project-id",
                "project_name": "Analytics",
            }
        ]


def test_get_personal_space_id_uses_version_override() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/3.29/sites/site-id/personalSpace"
        return httpx.Response(
            200,
            json={
                "personalSpace": {
                    "luid": "personal-space-id",
                    "readOnly": False,
                }
            },
            request=request,
        )

    client = TableauClient(_tableau_config(api_version="3.21"), transport=_signed_in_transport(respond))

    with client:
        assert client.get_personal_space_id("3.29") == "personal-space-id"


def test_publish_workbook_copy_uses_single_request_for_small_workbook() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert "/api/3.21/" in request.url.path
        assert request.url.path.endswith("/workbooks")
        assert request.url.params["overwrite"] == "false"
        assert request.url.params["asJob"] == "false"
        assert "uploadSessionId" not in request.url.params
        assert request.headers["Content-Type"].startswith("multipart/mixed; boundary=")
        assert b'name="Temporary &amp; Safe"' in request.content
        assert b'name="Profit &amp; Loss" hidden="false"' in request.content
        assert b'filename="temporary.twb"' in request.content
        assert b"<workbook />" in request.content
        return httpx.Response(
            201,
            json={
                "workbook": {
                    "id": "temporary-id",
                    "views": {
                        "view": {
                            "id": "view-id",
                            "name": "Profit & Loss",
                            "contentUrl": "temporary/profit",
                        }
                    },
                }
            },
            request=request,
        )

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with client:
        result = client.publish_workbook_copy(
            b"<workbook />",
            "Temporary & Safe",
            "project-id",
            ["Profit & Loss"],
        )

    assert result == {
        "id": "temporary-id",
        "view_ids": ["view-id"],
        "views": [
            {
                "id": "view-id",
                "name": "Profit & Loss",
                "content_url": "temporary/profit",
            }
        ],
    }


def test_workbook_publish_payload_uses_personal_space_location() -> None:
    payload = workbook_publish_payload(
        "Temporary",
        "",
        ["Hidden"],
        personal_space_id="personal-space-id",
    )

    assert b'<location id="personal-space-id" type="PersonalSpace"' in payload
    assert b"<project" not in payload


def test_personal_space_publish_rejection_is_actionable() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            json={
                "error": {
                    "summary": "Forbidden",
                    "detail": "Personal Space publishing is disabled",
                }
            },
            request=request,
        )

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with client, pytest.raises(PersonalSpacePublishError, match="Personal Space publishing is disabled"):
        client.publish_workbook_copy(
            b"<workbook />",
            "Temporary",
            "",
            ["Hidden"],
            personal_space_id="personal-space-id",
        )


def test_publish_workbook_copy_marks_lost_response_as_ambiguous() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("Response timed out", request=request)

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with client, pytest.raises(AmbiguousWorkbookPublishError, match="may have published"):
        client.publish_workbook_copy(
            b"<workbook />",
            "Temporary",
            "project-id",
            ["Hidden"],
        )


@pytest.mark.parametrize("status_code", [502, 504])
def test_publish_workbook_copy_marks_server_failure_as_ambiguous(status_code: int) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, request=request)

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with client, pytest.raises(AmbiguousWorkbookPublishError, match="may have published"):
        client.publish_workbook_copy(
            b"<workbook />",
            "Temporary",
            "project-id",
            ["Hidden"],
        )


def test_publish_workbook_copy_marks_incomplete_success_as_ambiguous() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        return httpx.Response(201, json={"workbook": {}}, request=request)

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with client, pytest.raises(AmbiguousWorkbookPublishError, match="incomplete publication metadata"):
        client.publish_workbook_copy(
            b"<workbook />",
            "Temporary",
            "project-id",
            ["Hidden"],
        )


def test_publish_workbook_copy_uploads_large_workbook_in_chunks() -> None:
    content = b"PK\x03\x04abcdefgh"
    uploaded_chunks: list[bytes] = []

    def respond(request: httpx.Request) -> httpx.Response:
        assert "/api/3.29/" in request.url.path
        if request.method == "POST" and request.url.path.endswith("/fileUploads"):
            return httpx.Response(
                201,
                json={"fileUpload": {"uploadSessionId": "upload-id", "fileSize": "0"}},
                request=request,
            )
        if request.method == "PUT" and request.url.path.endswith("/fileUploads/upload-id"):
            uploaded_chunks.append(request.content)
            assert "sequenceID" not in request.url.params
            assert b'name="request_payload"' in request.content
            assert b'name="tableau_file"; filename="temporary.twbx"' in request.content
            return httpx.Response(
                200,
                json={"fileUpload": {"uploadSessionId": "upload-id"}},
                request=request,
            )

        assert request.method == "POST"
        assert request.url.path.endswith("/workbooks")
        assert request.url.params["uploadSessionId"] == "upload-id"
        assert request.url.params["workbookType"] == "twbx"
        assert request.url.params["overwrite"] == "false"
        assert request.url.params["asJob"] == "false"
        assert content not in request.content
        assert b'name="Hidden" hidden="false"' in request.content
        return httpx.Response(
            201,
            json={
                "workbook": {
                    "id": "temporary-id",
                    "views": {
                        "view": [
                            {"id": "hidden-view-id", "name": "Hidden"},
                            {"id": ""},
                        ]
                    },
                }
            },
            request=request,
        )

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with (
        patch.object(tableau_client, "MAX_SINGLE_UPLOAD_BYTES", 4),
        patch.object(tableau_client, "UPLOAD_CHUNK_BYTES", 3),
        client,
    ):
        result = client.publish_workbook_copy(
            content,
            "Temporary",
            "",
            ["Hidden"],
            personal_space_id="personal-space-id",
        )

    assert result == {
        "id": "temporary-id",
        "view_ids": ["hidden-view-id"],
        "views": [
            {
                "id": "hidden-view-id",
                "name": "Hidden",
                "content_url": "",
            }
        ],
    }
    assert len(uploaded_chunks) == 4
    for request_body, chunk in zip(uploaded_chunks, [content[:3], content[3:6], content[6:9], content[9:]]):
        assert chunk in request_body


def test_delete_workbook_uses_authenticated_site_request() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        assert request.method == "DELETE"
        assert request.url.path.endswith("/sites/site-id/workbooks/temporary-id")
        assert request.headers["X-Tableau-Auth"] == "token"
        return httpx.Response(204, request=request)

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with client:
        client.delete_workbook("temporary-id")


def test_tableau_json_error_is_sanitized() -> None:
    response = httpx.Response(
        401,
        json={"error": {"summary": "Signin Error", "detail": "Invalid personal access token."}},
        request=httpx.Request("POST", "https://tableau.example.com/api/3.21/auth/signin"),
    )

    with pytest.raises(
        ValueError,
        match="Tableau API request failed with status 401: Signin Error: Invalid personal access token",
    ):
        raise_for_tableau_status(response)


def test_authenticated_requests_do_not_follow_redirects() -> None:
    requested_hosts: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requested_hosts.append(request.url.host)
        return httpx.Response(
            302,
            headers={"Location": "https://attacker.example/steal"},
            request=request,
        )

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with client:
        with pytest.raises(ValueError, match="Tableau API request failed with status 302"):
            client.download_view_data("view-id")

    assert "attacker.example" not in requested_hosts


def test_find_workbook_uses_consistent_name_normalization() -> None:
    client = TableauClient(_tableau_config(api_version="3.21"))
    workbook = {
        "id": "workbook-id",
        "name": "Sales_Overview",
        "content_url": "sales-overview",
        "project_id": "project-id",
        "project_name": "Executive-Dashboards",
    }

    try:
        with patch.object(client, "list_workbooks", return_value=[workbook]):
            assert client.find_workbook("Sales Overview", "Executive Dashboards") == workbook
    finally:
        client._client.close()


def test_find_workbook_labels_personal_space_without_requiring_write_access() -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/workbooks"):
            return httpx.Response(
                200,
                json={
                    "pagination": {"pageNumber": 1, "pageSize": 1000, "totalAvailable": 1},
                    "workbooks": {
                        "workbook": [
                            {
                                "id": "workbook-id",
                                "name": "Private Sales",
                                "contentUrl": "private-sales",
                            }
                        ]
                    },
                },
                request=request,
            )
        raise AssertionError(f"Unexpected Tableau request: {request.url}")

    client = TableauClient(_tableau_config(), transport=_signed_in_transport(respond))

    with client:
        assert client.find_workbook("Private Sales", "Personal Space") == {
            "id": "workbook-id",
            "name": "Private Sales",
            "content_url": "private-sales",
            "project_id": "",
            "project_name": "Personal Space",
        }


def test_find_workbook_filters_project_before_personal_space_write_check() -> None:
    client = TableauClient(_tableau_config())
    personal_workbook = {
        "id": "personal-id",
        "name": "Sales",
        "content_url": "personal-sales",
        "project_id": "",
        "project_name": "",
    }
    project_workbook = {
        "id": "project-id",
        "name": "Sales",
        "content_url": "project-sales",
        "project_id": "finance-id",
        "project_name": "Finance",
    }

    try:
        with (
            patch.object(client, "list_workbooks", return_value=[personal_workbook, project_workbook]),
            patch.object(client, "get_personal_space_id") as get_personal_space_id,
        ):
            assert client.find_workbook("Sales", "Finance") == project_workbook
            get_personal_space_id.assert_not_called()
    finally:
        client._client.close()


def _tableau_config(**overrides: str) -> TableauConfig:
    return TableauConfig(
        server="https://tableau.example.com",
        site_name="site",
        pat_name="name",
        pat_value="value",
        **overrides,
    )


def _signed_in_transport(respond_to_api: Callable[[httpx.Request], httpx.Response]) -> httpx.MockTransport:
    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/auth/signin"):
            assert request.headers["Accept"] == "application/json"
            assert request.headers["Content-Type"] == "application/json"
            return httpx.Response(
                200,
                json={"credentials": {"token": "token", "site": {"id": "site-id"}}},
                request=request,
            )
        if request.url.path.endswith("/auth/signout"):
            return httpx.Response(204, request=request)
        return respond_to_api(request)

    return httpx.MockTransport(respond)
