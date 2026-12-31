"""A thin Fabric REST client that exports Power BI semantic models as TMDL files."""

from __future__ import annotations

import base64
import time
from collections.abc import Callable
from typing import Any

import httpx

from nao_core.config.powerbi import PowerBIConfig

FABRIC_API = "https://api.fabric.microsoft.com/v1"
FABRIC_SCOPE = "https://api.fabric.microsoft.com/.default"
TOKEN_URL = "https://login.microsoftonline.com/{tenant_id}/oauth2/v2.0/token"

# getDefinition is a long-running operation. Polling is bounded so an export that never
# completes fails the sync instead of hanging it.
MAX_POLLS = 60
DEFAULT_RETRY_AFTER_SECONDS = 5

# Fabric error codes whose own message doesn't tell the user how to fix them.
ACTIONABLE_ERRORS = {
    "ItemHasProtectedLabel": (
        "The semantic model has an encrypted sensitivity label. Fabric only exports it for a service principal "
        "with the label's OWNER, EXPORT, or EDIT and EDITRIGHTSDATA usage rights in Microsoft Purview: ask your "
        "security admin to grant them, or apply a label without encryption."
    ),
}


class PowerBIError(Exception):
    """Raised when a semantic model cannot be read from Fabric."""


class PowerBIClient:
    """Signs in a service principal and reads semantic model definitions from the Fabric REST API."""

    def __init__(
        self,
        config: PowerBIConfig,
        *,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self._sleep = sleep
        self._client = httpx.Client(timeout=60.0, transport=transport)
        self._client.headers["Authorization"] = f"Bearer {self._fetch_token(config)}"

    def __enter__(self) -> "PowerBIClient":
        return self

    def __exit__(self, *_: object) -> None:
        self._client.close()

    def get_definition(self, workspace_id: str, semantic_model_id: str) -> dict[str, str]:
        """Return the decoded definition files of a semantic model, keyed by their path in the definition."""
        response = self._request(
            "POST",
            f"{FABRIC_API}/workspaces/{workspace_id}/semanticModels/{semantic_model_id}/getDefinition",
            params={"format": "TMDL"},
        )
        _raise_for_error(response)
        if response.status_code == 202:
            response = self._wait_for_result(response)

        parts = ((response.json() or {}).get("definition") or {}).get("parts") or []
        return {
            part["path"]: base64.b64decode(part["payload"]).decode("utf-8")
            for part in parts
            if part.get("payloadType") == "InlineBase64" and part.get("path") and part.get("payload")
        }

    def _request(self, method: str, url: str, **options: Any) -> httpx.Response:
        try:
            return self._client.request(method, url, **options)
        except httpx.RequestError as error:
            reason = str(error) or type(error).__name__
            raise PowerBIError(f"Request to {httpx.URL(url).host} failed: {reason}") from error

    def _fetch_token(self, config: PowerBIConfig) -> str:
        response = self._request(
            "POST",
            TOKEN_URL.format(tenant_id=config.tenant_id),
            data={
                "grant_type": "client_credentials",
                "client_id": config.client_id,
                "client_secret": config.client_secret,
                "scope": FABRIC_SCOPE,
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
                raise _fabric_error([error.get("errorCode")], f"Fabric could not export the semantic model: {detail}")
            retry_after = state.headers.get("Retry-After")

        raise PowerBIError(f"Fabric did not finish exporting the semantic model after {MAX_POLLS} status checks.")


def _raise_for_error(response: httpx.Response) -> None:
    if response.is_success:
        return
    error_codes = [_json_body(response).get("errorCode"), response.headers.get("x-ms-public-api-error-code")]
    raise _fabric_error(error_codes, f"Fabric API returned {response.status_code}: {_error_detail(response)}")


def _fabric_error(error_codes: list[str | None], fallback: str) -> PowerBIError:
    message = next((ACTIONABLE_ERRORS[code] for code in error_codes if code in ACTIONABLE_ERRORS), fallback)
    return PowerBIError(message)


def _error_detail(response: httpx.Response) -> str:
    """Fabric reports `errorCode`/`message`, Entra ID reports `error`/`error_description`."""
    body = _json_body(response)
    code = body.get("errorCode") or body.get("error")
    message = body.get("message") or body.get("error_description")
    return " - ".join(str(value) for value in (code, message) if value) or response.text or response.reason_phrase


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
