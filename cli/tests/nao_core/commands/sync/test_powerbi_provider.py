import base64
from collections.abc import Callable
from functools import partial
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

from nao_core.commands.sync.providers.powerbi.client import PowerBIClient, PowerBIError
from nao_core.commands.sync.providers.powerbi.provider import PowerBISyncProvider, context_path
from nao_core.config.powerbi import PowerBIConfig, PowerBISemanticModel

DEFINITION_URL = "/v1/workspaces/ws-1/semanticModels/sm-1/getDefinition"
SALES_TMDL = (
    "table Sales\n"
    "\t/// Revenue before refunds.\n"
    "\tmeasure 'Total Revenue' = SUM(Sales[amount])\n"
    "\tcolumn amount\n"
    "\t\tdataType: double\n"
    '\tcolumn \'Size Band\' = IF(Sales[amount] >= 30, "Large", "Small")\n'
)


SALES_MODEL = PowerBISemanticModel(name="sales", workspace_id="ws-1", semantic_model_id="sm-1")
FINANCE_MODEL = PowerBISemanticModel(name="finance", workspace_id="ws-1", semantic_model_id="sm-2")


def powerbi_config(models: list[PowerBISemanticModel]) -> PowerBIConfig:
    return PowerBIConfig(tenant_id="tenant", client_id="client", client_secret="secret", semantic_models=models)


def definition(files: dict[str, str]) -> dict:
    parts = [
        {"path": path, "payload": base64.b64encode(content.encode()).decode(), "payloadType": "InlineBase64"}
        for path, content in files.items()
    ]
    return {"definition": {"parts": parts}}


def sync_against(
    tmp_path: Path,
    respond: Callable[[httpx.Request], httpx.Response],
    models: list[PowerBISemanticModel] | None = None,
):
    def route(request: httpx.Request) -> httpx.Response:
        if request.url.host == "login.microsoftonline.com":
            return httpx.Response(200, json={"access_token": "token"})
        assert request.headers["Authorization"] == "Bearer token"
        return respond(request)

    client = partial(PowerBIClient, transport=httpx.MockTransport(route), sleep=lambda _: None)
    with patch("nao_core.commands.sync.providers.powerbi.provider.PowerBIClient", client):
        return PowerBISyncProvider().sync([powerbi_config(models or [SALES_MODEL])], tmp_path)


def test_sync_follows_the_export_operation_and_writes_the_tmdl_files(tmp_path: Path):
    (tmp_path / "removed_model").mkdir()
    statuses = iter(["Running", "Succeeded"])
    files = {
        "definition/tables/Sales.tmdl": SALES_TMDL,
        "definition/relationships.tmdl": "relationship r1\n",
        "definition/cultures/en-US.tmdl": "culture en-US\n",
        "definition.pbism": "{}",
        "diagramLayout.json": "{}",
    }

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == DEFINITION_URL:
            assert request.url.params["format"] == "TMDL"
            return httpx.Response(202, headers={"x-ms-operation-id": "op-1", "Retry-After": "1"})
        if request.url.path == "/v1/operations/op-1":
            return httpx.Response(200, json={"status": next(statuses)})
        assert request.url.path == "/v1/operations/op-1/result"
        return httpx.Response(200, json=definition(files))

    result = sync_against(tmp_path, respond)

    assert result.success and result.items_synced == 1
    model_files = sorted(str(path.relative_to(tmp_path / "sales")) for path in (tmp_path / "sales").rglob("*.*"))
    assert model_files == ["relationships.md", "tables/Sales.md"]
    sales_doc = (tmp_path / "sales" / "tables" / "Sales.md").read_text()
    assert sales_doc.startswith("---\ntype: generated\n")
    assert f"```tmdl\n{SALES_TMDL}```" in sales_doc
    assert not (tmp_path / "removed_model").exists()
    readme = (tmp_path / "README.md").read_text()
    assert "`sales/`" in readme
    assert (
        "- `sales/tables/Sales.md`\n"
        "  - measure `Total Revenue`: Revenue before refunds.\n"
        "  - calculated column `Size Band`\n"
    ) in readme
    queryable = (tmp_path / "queryable.md").read_text()
    assert "- `Total Revenue` (`sales`): `Sales` has no direct warehouse table: the table has no source" in queryable


def failed_export(request: httpx.Request) -> httpx.Response:
    if request.url.path == DEFINITION_URL:
        return httpx.Response(202, headers={"x-ms-operation-id": "op-1"})
    return httpx.Response(200, json={"status": "Failed", "error": {"errorCode": "ItemHasProtectedLabel"}})


@pytest.mark.parametrize(
    "respond, expected_error",
    [
        (lambda _: httpx.Response(200, json=definition({"definition.pbism": "{}"})), "no TMDL definition"),
        (
            lambda _: httpx.Response(
                403, json={"errorCode": "InsufficientPrivileges", "message": "No access to the item"}
            ),
            "InsufficientPrivileges - No access to the item",
        ),
        (
            lambda _: httpx.Response(
                403, json={"errorCode": "ItemHasProtectedLabel", "message": "Item has a protected label"}
            ),
            "encrypted sensitivity label",
        ),
        (failed_export, "encrypted sensitivity label"),
        (
            lambda _: httpx.Response(
                200,
                json=definition(
                    {"definition/tables/Sales.tmdl": "table New\n", f"definition/tables/{'x' * 300}.tmdl": "table X\n"}
                ),
            ),
            "File name too long",
        ),
    ],
)
def test_sync_keeps_the_previous_files_when_the_export_fails(tmp_path: Path, respond, expected_error):
    previous = tmp_path / "sales" / "tables" / "Sales.md"
    previous.parent.mkdir(parents=True)
    previous.write_text(SALES_TMDL)

    result = sync_against(tmp_path, respond)

    assert result.error and expected_error in result.error
    assert previous.read_text() == SALES_TMDL
    assert {path.name for path in tmp_path.iterdir()} == {"sales", "README.md", "queryable.md"}


def test_sync_continues_with_the_next_model_when_a_request_fails(tmp_path: Path):
    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == DEFINITION_URL:
            raise httpx.ReadTimeout("The read operation timed out", request=request)
        return httpx.Response(200, json=definition({"definition/tables/Sales.tmdl": SALES_TMDL}))

    result = sync_against(tmp_path, respond, [SALES_MODEL, FINANCE_MODEL])

    assert result.items_synced == 1
    assert result.error and "sales (Request to api.fabric.microsoft.com failed: The read operation" in result.error
    assert "- `finance/tables/Sales.md`\n  - measure `Total Revenue`" in (tmp_path / "README.md").read_text()


@pytest.mark.parametrize(
    "definition_path, expected",
    [
        ("definition/tables/Sales.tmdl", Path("tables/Sales.md")),
        ("definition/model.tmdl", Path("model.md")),
        ("definition/cultures/en-US.tmdl", None),
        ("definition/../../escape.tmdl", None),
        ("definition.pbism", None),
    ],
)
def test_context_path_keeps_only_tmdl_parts_inside_the_model_folder(definition_path, expected):
    assert context_path(definition_path) == expected


@pytest.mark.parametrize(
    "body",
    [
        {"error": {"code": "TooLarge", "message": "More than 100000 rows"}},
        {"results": [{"error": {"code": "TooLarge", "message": "More than 100000 rows"}, "tables": [{"rows": []}]}]},
        {
            "results": [
                {"tables": [{"rows": [{"[x]": 1}], "error": {"code": "TooLarge", "message": "More than 100000 rows"}}]}
            ]
        },
    ],
)
def test_execute_dax_rejects_a_partial_result_returned_with_a_success_status(body: dict):
    def route(request: httpx.Request) -> httpx.Response:
        is_sign_in = request.url.host == "login.microsoftonline.com"
        return httpx.Response(200, json={"access_token": "token"} if is_sign_in else body)

    with PowerBIClient(powerbi_config([SALES_MODEL]), transport=httpx.MockTransport(route)) as client:
        with pytest.raises(PowerBIError, match="incomplete result: TooLarge - More than 100000 rows"):
            client.execute_dax("ws-1", "sm-1", "EVALUATE orders")
