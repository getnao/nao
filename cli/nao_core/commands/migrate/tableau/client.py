from typing import Any
from uuid import uuid4
from xml.etree import ElementTree

import httpx

from nao_core.config import TableauConfig

from .utils import normalize

MAX_SINGLE_UPLOAD_BYTES = 64 * 1024 * 1024
UPLOAD_CHUNK_BYTES = 32 * 1024 * 1024
PERSONAL_SPACE_PUBLISH_API_VERSION = "3.29"


class AmbiguousWorkbookPublishError(ValueError):
    pass


class PersonalSpacePublishError(ValueError):
    pass


class TableauClient:
    def __init__(
        self,
        config: TableauConfig,
        timeout: float = 60.0,
        transport: httpx.BaseTransport | None = None,
    ):
        self._config = config
        self._client = httpx.Client(
            base_url=config.server,
            timeout=timeout,
            follow_redirects=False,
            transport=transport,
        )
        self._token = ""
        self._site_id = ""

    def __enter__(self) -> "TableauClient":
        self.sign_in()
        return self

    def __exit__(self, *_: object) -> None:
        try:
            self.sign_out()
        except Exception:
            pass
        finally:
            self._client.close()

    def sign_in(self) -> None:
        response = self._client.post(
            self._api_path("auth/signin"),
            json={
                "credentials": {
                    "personalAccessTokenName": self._config.pat_name,
                    "personalAccessTokenSecret": self._config.pat_value,
                    "site": {"contentUrl": self._config.site_name},
                }
            },
            headers={"Accept": "application/json"},
        )
        raise_for_tableau_status(response)
        payload = parse_json_response(response)
        credentials = payload.get("credentials")
        site = credentials.get("site") if isinstance(credentials, dict) else None
        if not isinstance(credentials, dict) or not isinstance(site, dict):
            raise ValueError("Tableau sign-in returned no credentials or site identifier.")
        self._token = credentials.get("token", "")
        self._site_id = site.get("id", "")
        if not self._token or not self._site_id:
            raise ValueError("Tableau sign-in returned incomplete authentication metadata.")

    def sign_out(self) -> None:
        if not self._token:
            return
        response = self._client.post(
            self._api_path("auth/signout"),
            headers=self._headers(),
        )
        raise_for_tableau_status(response)
        self._token = ""

    def find_workbook(
        self,
        name: str,
        project_name: str | None = None,
    ) -> dict[str, str]:
        matches = [workbook for workbook in self.list_workbooks() if normalize(workbook["name"]) == normalize(name)]
        for workbook in matches:
            if not workbook.get("project_id"):
                workbook["project_name"] = "Personal Space"
        matches = [
            workbook
            for workbook in matches
            if project_name is None or normalize(workbook.get("project_name", "")) == normalize(project_name)
        ]
        if not matches:
            scope = f' in project "{project_name}"' if project_name else ""
            raise ValueError(f'No Tableau workbook named "{name}" was found{scope}.')
        if len(matches) > 1:
            projects = ", ".join(sorted({workbook.get("project_name", "unknown project") for workbook in matches}))
            raise ValueError(
                f'Multiple Tableau workbooks named "{name}" were found. '
                f"Choose a project with --project. Available projects: {projects}."
            )
        return matches[0]

    def list_workbooks(self) -> list[dict[str, str]]:
        workbooks: list[dict[str, str]] = []
        page_number = 1

        while True:
            response = self._client.get(
                self._site_path("workbooks"),
                params={"pageNumber": page_number, "pageSize": 1000},
                headers={**self._headers(), "Accept": "application/json"},
            )
            raise_for_tableau_status(response)
            payload = parse_json_response(response)
            workbook_items = payload.get("workbooks", {}).get("workbook", [])
            if not isinstance(workbook_items, list):
                raise ValueError("Tableau API returned an invalid workbook list.")
            for workbook in workbook_items:
                if not isinstance(workbook, dict):
                    continue
                project = workbook.get("project", {})
                workbooks.append(
                    {
                        "id": workbook.get("id", ""),
                        "name": workbook.get("name", ""),
                        "content_url": workbook.get("contentUrl", ""),
                        "project_id": project.get("id", ""),
                        "project_name": project.get("name", ""),
                    }
                )
            if not has_next_page(payload, page_number):
                return workbooks
            page_number += 1

    def get_personal_space_id(self, api_version: str | None = None) -> str:
        response = self._client.get(
            self._site_path("personalSpace", api_version),
            headers={**self._headers(), "Accept": "application/json"},
        )
        raise_for_tableau_status(response)
        personal_space = parse_json_response(response).get("personalSpace")
        if not isinstance(personal_space, dict):
            raise ValueError("Tableau returned no Personal Space metadata.")
        if personal_space.get("readOnly") is True:
            raise ValueError("Tableau Personal Space is read-only and cannot accept a temporary workbook.")
        project_id = personal_space.get("luid")
        if not isinstance(project_id, str) or not project_id:
            raise ValueError("Tableau returned no Personal Space project identifier.")
        return project_id

    def list_views(self, workbook_id: str) -> list[dict[str, str]]:
        views: list[dict[str, str]] = []
        page_number = 1

        while True:
            response = self._client.get(
                self._site_path(f"workbooks/{workbook_id}/views"),
                params={"pageNumber": page_number, "pageSize": 1000},
                headers={**self._headers(), "Accept": "application/json"},
            )
            raise_for_tableau_status(response)
            payload = parse_json_response(response)
            view_items = payload.get("views", {}).get("view", [])
            if not isinstance(view_items, list):
                raise ValueError("Tableau API returned an invalid view list.")
            for view in view_items:
                if not isinstance(view, dict):
                    continue
                view_id = view.get("id")
                name = view.get("name")
                if view_id and name:
                    views.append(
                        {
                            "id": view_id,
                            "name": name,
                            "content_url": view.get("contentUrl", ""),
                        }
                    )
            if not has_next_page(payload, page_number):
                return views
            page_number += 1

    def download_workbook(
        self,
        workbook_id: str,
        include_extract: bool = False,
    ) -> bytes:
        response = self._client.get(
            self._site_path(f"workbooks/{workbook_id}/content"),
            params={"includeExtract": str(include_extract).lower()},
            headers=self._headers(),
        )
        raise_for_tableau_status(response)
        return response.content

    def publish_workbook_copy(
        self,
        content: bytes,
        name: str,
        project_id: str,
        visible_views: list[str],
        personal_space_id: str | None = None,
    ) -> dict[str, object]:
        if not content:
            raise ValueError("Cannot publish an empty Tableau workbook.")
        if not name.strip():
            raise ValueError("Temporary Tableau workbook name cannot be empty.")
        if not project_id.strip() and not personal_space_id:
            raise ValueError("Temporary Tableau workbook project identifier cannot be empty.")

        request_payload = workbook_publish_payload(name, project_id, visible_views, personal_space_id)
        api_version = PERSONAL_SPACE_PUBLISH_API_VERSION if personal_space_id else None
        upload_session_id = (
            self._upload_workbook_chunks(content, api_version) if len(content) > MAX_SINGLE_UPLOAD_BYTES else None
        )
        try:
            response = self._publish_workbook(
                request_payload,
                content=None if upload_session_id else content,
                upload_session_id=upload_session_id,
                packaged=is_zip(content),
                api_version=api_version,
                personal_space=bool(personal_space_id),
            )
        except httpx.RequestError as error:
            raise AmbiguousWorkbookPublishError(
                f'Tableau may have published temporary workbook "{name}", but the response was not received: {error}'
            ) from error

        try:
            return published_workbook(parse_json_response(response))
        except ValueError as error:
            raise AmbiguousWorkbookPublishError(
                f'Tableau accepted temporary workbook "{name}", but returned incomplete publication metadata: {error}'
            ) from error

    def delete_workbook(self, workbook_id: str) -> None:
        response = self._client.delete(
            self._site_path(f"workbooks/{workbook_id}"),
            headers=self._headers(),
        )
        raise_for_tableau_status(response)

    def download_view_data(self, view_id: str) -> bytes:
        response = self._client.get(
            self._site_path(f"views/{view_id}/data"),
            headers=self._headers(),
        )
        raise_for_tableau_status(response)
        return response.content

    def download_view_image(self, view_id: str) -> bytes:
        response = self._client.get(
            self._site_path(f"views/{view_id}/image"),
            headers=self._headers(),
        )
        raise_for_tableau_status(response)
        return response.content

    def _publish_workbook(
        self,
        request_payload: bytes,
        content: bytes | None = None,
        upload_session_id: str | None = None,
        packaged: bool = False,
        api_version: str | None = None,
        personal_space: bool = False,
    ) -> httpx.Response:
        file_part = (
            ("tableau_workbook", "temporary.twbx" if packaged else "temporary.twb", content) if content else None
        )
        body, content_type = mixed_multipart(request_payload, file_part)
        params = {"overwrite": "false", "asJob": "false"}
        if upload_session_id:
            params.update(
                {
                    "uploadSessionId": upload_session_id,
                    "workbookType": "twbx" if packaged else "twb",
                }
            )
        response = self._client.post(
            self._site_path("workbooks", api_version),
            params=params,
            content=body,
            headers={
                **self._headers(),
                "Accept": "application/json",
                "Content-Type": content_type,
            },
        )
        try:
            raise_for_tableau_status(response)
        except ValueError as error:
            if response.status_code >= 500:
                raise AmbiguousWorkbookPublishError(
                    f"Tableau may have published the temporary workbook before returning this error: {error}"
                ) from error
            if personal_space and (response.status_code in {403, 404, 405} or "personal space" in str(error).lower()):
                raise PersonalSpacePublishError(str(error)) from error
            raise
        return response

    def _upload_workbook_chunks(self, content: bytes, api_version: str | None = None) -> str:
        response = self._client.post(
            self._site_path("fileUploads", api_version),
            headers={**self._headers(), "Accept": "application/json"},
        )
        raise_for_tableau_status(response)
        file_upload = parse_json_response(response).get("fileUpload")
        upload_session_id = file_upload.get("uploadSessionId") if isinstance(file_upload, dict) else None
        if not isinstance(upload_session_id, str) or not upload_session_id:
            raise ValueError("Tableau file upload returned no upload session identifier.")

        filename = "temporary.twbx" if is_zip(content) else "temporary.twb"
        for offset in range(0, len(content), UPLOAD_CHUNK_BYTES):
            chunk = content[offset : offset + UPLOAD_CHUNK_BYTES]
            body, content_type = mixed_multipart(
                b"",
                ("tableau_file", filename, chunk),
            )
            response = self._client.put(
                self._site_path(f"fileUploads/{upload_session_id}", api_version),
                content=body,
                headers={
                    **self._headers(),
                    "Accept": "application/json",
                    "Content-Type": content_type,
                },
            )
            raise_for_tableau_status(response)

        return upload_session_id

    def _api_path(self, path: str, api_version: str | None = None) -> str:
        return f"/api/{api_version or self._config.api_version}/{path}"

    def _site_path(self, path: str, api_version: str | None = None) -> str:
        return self._api_path(f"sites/{self._site_id}/{path}", api_version)

    def _headers(self) -> dict[str, str]:
        if not self._token:
            raise ValueError("Tableau client is not signed in.")
        return {"X-Tableau-Auth": self._token}


def workbook_publish_payload(
    name: str,
    project_id: str,
    visible_views: list[str],
    personal_space_id: str | None = None,
) -> bytes:
    request = ElementTree.Element("tsRequest")
    workbook = ElementTree.SubElement(request, "workbook", {"name": name, "showTabs": "true"})
    views = ElementTree.SubElement(workbook, "views")
    for view_name in dict.fromkeys(visible_views):
        ElementTree.SubElement(views, "view", {"name": view_name, "hidden": "false"})
    if personal_space_id:
        ElementTree.SubElement(workbook, "location", {"id": personal_space_id, "type": "PersonalSpace"})
    else:
        ElementTree.SubElement(workbook, "project", {"id": project_id})
    return ElementTree.tostring(request, encoding="utf-8")


def mixed_multipart(
    request_payload: bytes,
    file_part: tuple[str, str, bytes] | None = None,
) -> tuple[bytes, str]:
    boundary = f"nao-{uuid4().hex}"
    parts = [
        (
            'Content-Disposition: name="request_payload"',
            "Content-Type: text/xml",
            request_payload,
        )
    ]
    if file_part:
        field_name, filename, content = file_part
        parts.append(
            (
                f'Content-Disposition: name="{field_name}"; filename="{filename}"',
                "Content-Type: application/octet-stream",
                content,
            )
        )

    body = bytearray()
    for disposition, content_type, content in parts:
        body.extend(f"--{boundary}\r\n{disposition}\r\n{content_type}\r\n\r\n".encode())
        body.extend(content)
        body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())
    return bytes(body), f"multipart/mixed; boundary={boundary}"


def published_workbook(payload: dict[str, Any]) -> dict[str, object]:
    workbook = payload.get("workbook")
    workbook_id = workbook.get("id") if isinstance(workbook, dict) else None
    if not isinstance(workbook_id, str) or not workbook_id:
        raise ValueError("Tableau workbook publication returned no workbook identifier.")

    views = workbook.get("views", {}) if isinstance(workbook, dict) else {}
    view_items = views.get("view", []) if isinstance(views, dict) else []
    if isinstance(view_items, dict):
        view_items = [view_items]
    view_ids = [
        view_id
        for view in view_items
        if isinstance(view, dict) and isinstance((view_id := view.get("id")), str) and view_id
    ]
    published_views = [
        {
            "id": view["id"],
            "name": view["name"],
            "content_url": view.get("contentUrl", ""),
        }
        for view in view_items
        if isinstance(view, dict)
        and isinstance(view.get("id"), str)
        and view["id"]
        and isinstance(view.get("name"), str)
        and view["name"]
    ]
    return {
        "id": workbook_id,
        "view_ids": view_ids,
        "views": published_views,
    }


def is_zip(content: bytes) -> bool:
    return content.startswith(b"PK\x03\x04")


def raise_for_tableau_status(response: httpx.Response) -> None:
    if response.is_success:
        return

    summary = ""
    detail = ""
    try:
        payload = response.json()
        error = payload.get("error", {})
        if isinstance(error, dict):
            summary = error.get("summary", "")
            detail = error.get("detail", "")
    except (AttributeError, ValueError):
        pass

    message = ": ".join(
        part
        for part in (
            f"Tableau API request failed with status {response.status_code}",
            summary,
            detail,
        )
        if part
    )
    raise ValueError(message)


def parse_json_response(response: httpx.Response) -> dict[str, Any]:
    try:
        payload = response.json()
    except ValueError as error:
        raise ValueError("Tableau API returned invalid JSON.") from error
    if not isinstance(payload, dict):
        raise ValueError("Tableau API returned invalid JSON.")
    return payload


def has_next_page(payload: dict[str, Any], page_number: int) -> bool:
    pagination = payload.get("pagination", {})
    if not isinstance(pagination, dict):
        return False
    total = integer_value(pagination.get("totalAvailable"))
    page_size = integer_value(pagination.get("pageSize")) or 1000
    return total is not None and page_number * page_size < total


def integer_value(value: object) -> int | None:
    try:
        return int(str(value))
    except ValueError:
        return None
