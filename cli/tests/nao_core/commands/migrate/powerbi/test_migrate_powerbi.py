import base64
import csv
import json
from functools import partial
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

from nao_core.commands.migrate.powerbi.migrate_powerbi import ReportSource, export_report, parse_source
from nao_core.commands.sync.providers.powerbi.client import PowerBIClient

WORKSPACE_ID = "11111111-2222-3333-4444-555555555555"
REPORT_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
REPORT_URL = f"https://app.powerbi.com/groups/{WORKSPACE_ID}/reports/{REPORT_ID}"
ORDERS_TMDL = """table orders
\tmeasure 'Net Revenue' = SUM(orders[amount])
\tmeasure 'Order Count' = COUNTROWS(orders)
\tmeasure 'Average Order Value' = DIVIDE([Net Revenue], [Order Count])
\tmeasure Unused = 1
\tcolumn 'Order Size' = IF(orders[amount] >= 30, "Large", "Small")
\tcolumn amount
\t\tdataType: double
\tcolumn order_date
\t\tdataType: dateTime
\t\tvariation Variation
\t\t\tisDefault
\t\t\trelationship: 0f1e2d3c
\t\t\tdefaultHierarchy: LocalDateTable_1a2b.'Date Hierarchy'
\tpartition orders = m
\t\tsource = #table({"amount"}, {{10}})
"""
# Power BI generates one hidden table like this per date column.
DATE_TABLE_TMDL = """table LocalDateTable_1a2b
\tcolumn Year = YEAR([Date])
\thierarchy 'Date Hierarchy'
\t\tlineageTag: 4d5e
\t\tlevel Year
\t\t\tlineageTag: 6f7a
\t\t\tcolumn: Year
"""
DATE_YEAR = {
    "HierarchyLevel": {
        "Expression": {
            "Hierarchy": {
                "Expression": {
                    "PropertyVariationSource": {
                        "Expression": {"SourceRef": {"Entity": "orders"}},
                        "Name": "Variation",
                        "Property": "order_date",
                    }
                },
                "Hierarchy": "Date Hierarchy",
            }
        },
        "Level": "Year",
    }
}


def amount_sum(table: str) -> dict:
    return {"Aggregation": {"Expression": column("amount", {"Entity": table}), "Function": 0}}


def column(name: str, source: dict | None = None) -> dict:
    return {"Column": {"Expression": {"SourceRef": source or {"Entity": "orders"}}, "Property": name}}


def measure(name: str, schema: str | None = None) -> dict:
    source = {"Entity": "orders", **({"Schema": schema} if schema else {})}
    return {"Measure": {"Expression": {"SourceRef": source}, "Property": name}}


def where(condition: dict) -> dict:
    return {"Version": 2, "From": [{"Name": "o", "Entity": "orders", "Type": 0}], "Where": [{"Condition": condition}]}


def status_in(value: str) -> dict:
    return {
        "In": {"Expressions": [column("status", {"Source": "o"})], "Values": [[{"Literal": {"Value": f"'{value}'"}}]]}
    }


def visual(name: str, visual_type: str, y: int, buckets: dict, **extra) -> dict:
    query = {
        "queryState": {
            role: {"projections": [{"field": field} for field in fields]} for role, fields in buckets.items()
        }
    }
    return {
        "name": name,
        "position": {"x": 0, "y": y, "width": 100, "height": 100},
        "visual": {"visualType": visual_type, "query": query, **extra.pop("visual", {})},
        **extra,
    }


def report_files() -> dict[str, str]:
    net_revenue_filter = {
        "name": "chart_revenue",
        "type": "Advanced",
        "field": measure("Net Revenue"),
        "filter": where(
            {
                "Comparison": {
                    "ComparisonKind": 1,
                    "Left": measure("Net Revenue"),
                    "Right": {"Literal": {"Value": "100D"}},
                }
            }
        ),
    }
    top_sizes_filter = {
        "name": "top_sizes",
        "type": "TopN",
        "field": column("Order Size"),
        "filter": {
            "From": [
                {"Name": "subquery", "Expression": {"Subquery": {"Query": {"Top": 10}}}, "Type": 2},
                {"Name": "o", "Entity": "orders", "Type": 0},
            ],
            "Where": [
                {
                    "Condition": {
                        "In": {
                            "Expressions": [column("Order Size", {"Source": "o"})],
                            "Table": {"SourceRef": {"Source": "subquery"}},
                        }
                    }
                }
            ],
        },
    }
    visuals = [
        visual(
            "trend",
            "lineChart",
            600,
            {"Category": [DATE_YEAR], "Y": [amount_sum("orders"), amount_sum("refunds")]},
            filterConfig={"filters": [top_sizes_filter]},
        ),
        visual(
            "chart",
            "columnChart",
            0,
            {"Category": [column("Order Size")], "Y": [measure("Average Order Value")]},
            filterConfig={"filters": [net_revenue_filter]},
        ),
        visual(
            "status_slicer",
            "slicer",
            300,
            {"Values": [column("status")]},
            visual={"objects": {"general": [{"properties": {"filter": {"filter": where(status_in("completed"))}}}]}},
        ),
        visual("card", "card", 400, {"Values": [measure("Orders per Customer", schema="extension")]}),
        visual("hidden_card", "card", 500, {"Values": [measure("Order Count")]}, isHidden=True),
    ]
    files = {
        "definition.pbir": "{}",
        "definition/report.json": {
            "filterConfig": {
                "filters": [
                    {
                        "name": "no_pending",
                        "type": "Categorical",
                        "filter": where({"Not": {"Expression": status_in("return_pending")}}),
                    }
                ]
            }
        },
        "definition/reportExtensions.json": {
            "entities": [
                {
                    "name": "orders",
                    "measures": [{"name": "Orders per Customer", "expression": "DIVIDE([Order Count], 2)"}],
                }
            ]
        },
        "definition/pages/pages.json": {"pageOrder": ["overview"]},
        "definition/pages/overview/page.json": {"name": "overview", "displayName": "Overview"},
        **{f"definition/pages/overview/visuals/{item['name']}/visual.json": item for item in visuals},
    }
    return {path: content if isinstance(content, str) else json.dumps(content) for path, content in files.items()}


def definition(files: dict[str, str]) -> dict:
    parts = [
        {"path": path, "payload": base64.b64encode(content.encode()).decode(), "payloadType": "InlineBase64"}
        for path, content in files.items()
    ]
    return {"definition": {"parts": parts}}


def test_export_report_returns_the_model_context_and_each_visual_data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    (tmp_path / "nao_config.yaml").write_text(
        "project_name: example\npowerbi:\n  tenant_id: tenant\n  client_id: client\n  client_secret: secret\n"
    )
    monkeypatch.chdir(tmp_path)
    queries: list[str] = []
    rate_limited = iter([True])

    def route(request: httpx.Request) -> httpx.Response:
        if request.url.host == "login.microsoftonline.com":
            scope = dict(httpx.QueryParams(request.content.decode()))["scope"]
            return httpx.Response(200, json={"access_token": "powerbi" if "analysis" in scope else "fabric"})
        path = request.url.path
        if request.url.host == "api.fabric.microsoft.com":
            assert request.headers["Authorization"] == "Bearer fabric"
            model = {
                "definition/tables/orders.tmdl": ORDERS_TMDL,
                "definition/tables/LocalDateTable_1a2b.tmdl": DATE_TABLE_TMDL,
            }
            return httpx.Response(200, json=definition(report_files() if "/reports/" in path else model))

        assert request.headers["Authorization"] == "Bearer powerbi"
        if path.endswith(f"/reports/{REPORT_ID}"):
            return httpx.Response(200, json={"name": "Jaffle Shop Sales", "datasetId": "model-1"})
        if next(rate_limited, False):
            return httpx.Response(429, headers={"Retry-After": "0"})
        query = json.loads(request.content)["queries"][0]["query"]
        queries.append(query)
        if '"Orders per Customer", [Orders per Customer]' in query:
            details = [
                {"code": "DetailsMessage", "detail": {"type": 1, "value": "The measure <oii>Order Count</oii> failed."}}
            ]
            error = {"code": "DatasetExecuteQueriesError", "pbi.error": {"details": details}}
            return httpx.Response(400, json={"error": error})
        rows = [
            {"orders[Order Size]": "Large", "[Average Order Value]": 40},
            {"orders[Order Size]": "Small", "[Average Order Value]": 2.5},
        ]
        return httpx.Response(200, json={"results": [{"tables": [{"rows": rows}]}]})

    client = partial(PowerBIClient, transport=httpx.MockTransport(route), sleep=lambda _: None)
    with patch("nao_core.commands.migrate.powerbi.migrate_powerbi.PowerBIClient", client):
        result = export_report(REPORT_URL, None, None, tmp_path / "assets")

    assert result["success"], result["errors"]
    assert result["source"]["report_name"] == "Jaffle Shop Sales"
    assert sorted(item["name"] for item in result["measures"]) == [
        "Average Order Value",
        "Net Revenue",
        "Order Count",
        "Orders per Customer",
    ]
    assert [item["name"] for item in result["calculated_columns"]] == ["Order Size"]
    assert "#table" in result["tables"][0]["source"]

    chart, card, trend = result["visual_data"]
    assert len(queries) == 3
    assert "NOT 'orders'[status] IN {\"return_pending\"}" in chart["dax_query"]
    assert "'orders'[status] IN {\"completed\"}" in chart["dax_query"]
    assert chart["unapplied_filters"] == [
        "Advanced filter chart_revenue: it filters on the result of a measure or aggregation"
    ]
    with open(chart["data_path"], newline="") as file:
        assert list(csv.DictReader(file)) == [
            {"orders[Order Size]": "Large", "[Average Order Value]": "40"},
            {"orders[Order Size]": "Small", "[Average Order Value]": "2.5"},
        ]
    assert chart["column_sums"] == {"[Average Order Value]": 42.5}
    assert chart["rows"][1] == {"orders[Order Size]": "Small", "[Average Order Value]": 2.5}
    assert "MEASURE 'orders'[Orders per Customer] = DIVIDE([Order Count], 2)" in card["dax_query"]
    assert card["errors"] == ["Power BI API returned 400: DatasetExecuteQueriesError - The measure Order Count failed."]

    assert "    'LocalDateTable_1a2b'[Year],\n" in trend["dax_query"]
    assert "\"Sum of amount\", SUM('orders'[amount])" in trend["dax_query"]
    assert "\"Sum of amount (refunds)\", SUM('refunds'[amount])" in trend["dax_query"]
    assert trend["unapplied_filters"] == [
        "TopN filter top_sizes: it combines several fields or has an unsupported condition"
    ]
    trend_visual = result["report"]["pages"][0]["visuals"][-1]
    assert trend_visual["fields"]["Category"] == [
        {
            "kind": "hierarchy_level",
            "table": "orders",
            "hierarchy": "Date Hierarchy",
            "name": "Year",
            "date_column": "order_date",
        }
    ]
    assert '"Top": 10' in json.dumps(trend_visual["filters"])


@pytest.mark.parametrize(
    "report, workspace_id, expected",
    [
        (
            f"{REPORT_URL}/ReportSection2?experience=power-bi",
            None,
            ReportSource(WORKSPACE_ID, REPORT_ID, "ReportSection2"),
        ),
        (REPORT_ID, WORKSPACE_ID, ReportSource(WORKSPACE_ID, REPORT_ID, None)),
        (f"https://app.powerbi.com/groups/me/reports/{REPORT_ID}", None, "My workspace"),
        (REPORT_ID, None, "--workspace-id"),
        ("Jaffle Shop Sales", WORKSPACE_ID, "neither a Power BI report URL nor a report ID"),
    ],
)
def test_parse_source_reads_a_report_url_or_id(report: str, workspace_id: str | None, expected):
    if isinstance(expected, ReportSource):
        assert parse_source(report, workspace_id, None) == expected
        return
    with pytest.raises(ValueError, match=expected):
        parse_source(report, workspace_id, None)
