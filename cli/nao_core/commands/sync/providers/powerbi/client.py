"""A thin client for the Fabric and Power BI REST APIs: definition exports, report details and DAX queries."""

from __future__ import annotations

import base64
import re
import time
from collections.abc import Callable
from pathlib import PurePosixPath
from typing import Any

import httpx

from nao_core.config.powerbi import PowerBIConfig

FABRIC_API = "https://api.fabric.microsoft.com/v1"
FABRIC_SCOPE = "https://api.fabric.microsoft.com/.default"
POWERBI_API = "https://api.powerbi.com/v1.0/myorg"
POWERBI_SCOPE = "https://analysis.windows.net/powerbi/api/.default"
TOKEN_URL = "https://login.microsoftonline.com/{tenant_id}/oauth2/v2.0/token"

# getDefinition is a long-running operation. Polling is bounded so an export that never
# completes fails the sync instead of hanging it.
MAX_POLLS = 60
DEFAULT_RETRY_AFTER_SECONDS = 5

# Fabric error codes whose own message doesn't tell the user how to fix them.
ACTIONABLE_ERRORS = {
    "ItemHasProtectedLabel": (
        "The item has an encrypted sensitivity label. Fabric only exports it for a service principal "
        "with the label's OWNER, EXPORT, or EDIT and EDITRIGHTSDATA usage rights in Microsoft Purview: ask your "
        "security admin to grant them, or apply a label without encryption."
    ),
}

EXECUTE_QUERIES_ACCESS_HINT = (
    "Power BI refused the DAX query. Check that the tenant setting 'Dataset Execute Queries REST API' is enabled, "
    "that the service principal has Build permission on the semantic model (Contributor on its workspace gives it), "
    "and that the model has no row-level security, which blocks service principals."
)

OII_TAGS = re.compile(r"</?oii>")


class PowerBIError(Exception):
    """Raised when Fabric or Power BI refuses or fails a request."""


class PowerBIClient:
    """Signs in a service principal and reads definitions, report details and query results."""

    def __init__(
        self,
        config: PowerBIConfig,
        *,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self._config = config
        self._sleep = sleep
        self._client = httpx.Client(timeout=60.0, transport=transport)
        self._client.headers["Authorization"] = f"Bearer {self._fetch_token(FABRIC_SCOPE)}"
        self._powerbi_token: str | None = None

    def __enter__(self) -> "PowerBIClient":
        return self

    def __exit__(self, *_: object) -> None:
        self._client.close()

    def get_definition(self, workspace_id: str, semantic_model_id: str) -> dict[str, str]:
        """Return the decoded definition files of a semantic model, keyed by their path in the definition."""
        parts = self._definition_parts(f"semanticModels/{semantic_model_id}", workspace_id, {"format": "TMDL"})
        return {path: payload.decode("utf-8") for path, payload in parts.items()}

    def get_report_definition(self, workspace_id: str, report_id: str) -> dict[str, str]:
        """Return the decoded JSON files of a report definition, skipping static resources such as images."""
        parts = self._definition_parts(f"reports/{report_id}", workspace_id, {})
        return {path: payload.decode("utf-8") for path, payload in parts.items() if is_report_definition_file(path)}

    def get_report(self, workspace_id: str, report_id: str) -> dict:
        """Report details from Power BI, including the ID and workspace of its semantic model."""
        return self._powerbi("GET", f"/groups/{workspace_id}/reports/{report_id}").json()

    def execute_dax(self, workspace_id: str, semantic_model_id: str, query: str) -> list[dict]:
        """Rows returned by a DAX query, keyed by column name as Power BI returns them (`table[column]`, `[label]`)."""
        response = self._powerbi(
            "POST",
            f"/groups/{workspace_id}/datasets/{semantic_model_id}/executeQueries",
            json={"queries": [{"query": query}], "serializerSettings": {"includeNulls": True}},
            access_hint=EXECUTE_QUERIES_ACCESS_HINT,
        )
        body = response.json()
        result = (body.get("results") or [{}])[0]
        table = (result.get("tables") or [{}])[0]
        if error := body.get("error") or result.get("error") or table.get("error"):
            raise PowerBIError(f"Power BI returned an incomplete result: {_powerbi_error_detail(error)}")
        return table.get("rows") or []

    def _definition_parts(self, item_path: str, workspace_id: str, params: dict[str, str]) -> dict[str, bytes]:
        response = self._request(
            "POST", f"{FABRIC_API}/workspaces/{workspace_id}/{item_path}/getDefinition", params=params
        )
        _raise_for_error(response)
        if response.status_code == 202:
            response = self._wait_for_result(response)

        parts = ((response.json() or {}).get("definition") or {}).get("parts") or []
        return {
            part["path"]: base64.b64decode(part["payload"])
            for part in parts
            if part.get("payloadType") == "InlineBase64" and part.get("path") and part.get("payload")
        }

    def _request(self, method: str, url: str, **options: Any) -> httpx.Response:
        try:
            return self._client.request(method, url, **options)
        except httpx.RequestError as error:
            reason = str(error) or type(error).__name__
            raise PowerBIError(f"Request to {httpx.URL(url).host} failed: {reason}") from error

    def _powerbi(self, method: str, path: str, *, access_hint: str | None = None, **kwargs) -> httpx.Response:
        if self._powerbi_token is None:
            self._powerbi_token = self._fetch_token(POWERBI_SCOPE)
        headers = {"Authorization": f"Bearer {self._powerbi_token}"}
        response = self._request(method, f"{POWERBI_API}{path}", headers=headers, **kwargs)
        if response.status_code == 429:
            self._sleep(_seconds(response.headers.get("Retry-After")))
            response = self._request(method, f"{POWERBI_API}{path}", headers=headers, **kwargs)
        if access_hint and response.status_code in (401, 403):
            raise PowerBIError(f"{access_hint} ({_error_detail(response)})")
        _raise_for_error(response, "Power BI API")
        return response

    def _fetch_token(self, scope: str) -> str:
        response = self._request(
            "POST",
            TOKEN_URL.format(tenant_id=self._config.tenant_id),
            data={
                "grant_type": "client_credentials",
                "client_id": self._config.client_id,
                "client_secret": self._config.client_secret,
                "scope": scope,
            },
        )
        if not response.is_success:
            raise PowerBIError(f"Could not sign in the Power BI service principal: {_error_detail(response)}")
        return response.json()["access_token"]

    def _wait_for_result(self, accepted: httpx.Response) -> httpx.Response:
        operation_id = accepted.headers.get("x-ms-operation-id")
        if not operation_id:
            raise PowerBIError("Fabric accepted the export but returned no operation ID to follow.")

        retry_after = accepted.headers.get("Retry-After")
        for _ in range(MAX_POLLS):
            self._sleep(_seconds(retry_after))
            state = self._request("GET", f"{FABRIC_API}/operations/{operation_id}")
            _raise_for_error(state)
            status = state.json().get("status")
            if status == "Succeeded":
                result = self._request("GET", f"{FABRIC_API}/operations/{operation_id}/result")
                _raise_for_error(result)
                return result
            if status == "Failed":
                error = state.json().get("error") or {}
                detail = error.get("message") or error.get("errorCode") or "unknown error"
                raise _fabric_error([error.get("errorCode")], f"Fabric could not export the definition: {detail}")
            retry_after = state.headers.get("Retry-After")

        raise PowerBIError(f"Fabric did not finish exporting the definition after {MAX_POLLS} status checks.")


def is_report_definition_file(path: str) -> bool:
    parts = PurePosixPath(path).parts
    return path in {"definition.pbir", "report.json"} or (parts[:1] == ("definition",) and path.endswith(".json"))


def _raise_for_error(response: httpx.Response, api: str = "Fabric API") -> None:
    if response.is_success:
        return
    error_codes = [_json_body(response).get("errorCode"), response.headers.get("x-ms-public-api-error-code")]
    raise _fabric_error(error_codes, f"{api} returned {response.status_code}: {_error_detail(response)}")


def _fabric_error(error_codes: list[str | None], fallback: str) -> PowerBIError:
    message = next((ACTIONABLE_ERRORS[code] for code in error_codes if code in ACTIONABLE_ERRORS), fallback)
    return PowerBIError(message)


def _error_detail(response: httpx.Response) -> str:
    """Fabric reports `errorCode`/`message`, Entra ID `error`/`error_description`, Power BI a nested `error` object."""
    body = _json_body(response)
    nested = body.get("error")
    if isinstance(nested, dict):
        detail = _powerbi_error_detail(nested)
    else:
        detail = _join_detail(body.get("errorCode") or nested, body.get("message") or body.get("error_description"))
    return detail or response.text or response.reason_phrase


def _powerbi_error_detail(error: dict) -> str:
    details = (error.get("pbi.error") or {}).get("details") or []
    messages = [item["detail"]["value"] for item in details if item.get("code") == "DetailsMessage"]
    return _join_detail(error.get("code"), " ".join(messages) or error.get("message"))


def _join_detail(code: str | None, message: str | None) -> str:
    return OII_TAGS.sub("", " - ".join(str(value) for value in (code, message) if value))


def _json_body(response: httpx.Response) -> dict:
    try:
        body = response.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


def _seconds(retry_after: str | None) -> float:
    try:
        return max(float(retry_after), 0) if retry_after else DEFAULT_RETRY_AFTER_SECONDS
    except ValueError:
        return DEFAULT_RETRY_AFTER_SECONDS
