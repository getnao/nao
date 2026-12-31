import json

import pytest

from nao_core.commands.migrate.powerbi.report import conditions, parse_field, parse_report

STATUS = {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "status"}}
AMOUNT = {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "amount"}}
ORDER_DATE = {"Column": {"Expression": {"SourceRef": {"Source": "o"}}, "Property": "order_date"}}


def literal(value: str) -> dict:
    return {"Literal": {"Value": value}}


def field(name: str) -> dict:
    return {"kind": "column", "table": "orders", "name": name}


@pytest.mark.parametrize(
    "condition, expected",
    [
        (
            {"In": {"Expressions": [STATUS], "Values": [[literal("'it''s'")], [literal("null")]]}},
            {"operator": "in", "field": field("status"), "values": ["it's", None]},
        ),
        (
            {"Not": {"Expression": {"In": {"Expressions": [STATUS], "Values": [[literal("'returned'")]]}}}},
            {"operator": "not_in", "field": field("status"), "values": ["returned"]},
        ),
        (
            {"Comparison": {"ComparisonKind": 2, "Left": AMOUNT, "Right": literal("12L")}},
            {"operator": ">=", "field": field("amount"), "values": [12]},
        ),
        (
            {"In": {"Expressions": [AMOUNT], "Values": [[literal("9007199254740993L")]]}},
            {"operator": "in", "field": field("amount"), "values": [9007199254740993]},
        ),
        (
            {"Not": {"Expression": {"Comparison": {"ComparisonKind": 0, "Left": AMOUNT, "Right": literal("1.5D")}}}},
            {"operator": "!=", "field": field("amount"), "values": [1.5]},
        ),
        (
            {
                "Between": {
                    "Expression": ORDER_DATE,
                    "LowerBound": literal("datetime'2018-01-01T00:00:00'"),
                    "UpperBound": literal("datetime'2018-03-31T00:00:00'"),
                }
            },
            {
                "operator": "between",
                "field": field("order_date"),
                "values": ["2018-01-01T00:00:00", "2018-03-31T00:00:00"],
            },
        ),
        (
            {"Not": {"Expression": {"StartsWith": {"Left": STATUS, "Right": literal("'ret'")}}}},
            {"operator": "not_starts_with", "field": field("status"), "values": ["ret"]},
        ),
        (
            {
                "Or": {
                    "Left": {"Comparison": {"ComparisonKind": 3, "Left": AMOUNT, "Right": literal("5L")}},
                    "Right": {"Comparison": {"ComparisonKind": 1, "Left": AMOUNT, "Right": literal("50L")}},
                }
            },
            {
                "operator": "or",
                "conditions": [
                    {"operator": "<", "field": field("amount"), "values": [5]},
                    {"operator": ">", "field": field("amount"), "values": [50]},
                ],
            },
        ),
    ],
)
def test_conditions_decode_power_bi_filter_expressions(condition: dict, expected: dict):
    semantic_filter = {"From": [{"Name": "o", "Entity": "orders"}], "Where": [{"Condition": condition}]}

    assert conditions(semantic_filter) == [expected]


@pytest.mark.parametrize(
    "expression",
    [
        {"Column": {"Expression": {"TransformTableRef": {"Source": "t"}}, "Property": "amount"}},
        {
            "Aggregation": {
                "Expression": {"Arithmetic": {"Left": AMOUNT, "Right": AMOUNT, "Operator": 2}},
                "Function": 0,
            }
        },
    ],
)
def test_parse_field_keeps_the_expressions_it_cannot_read(expression: dict):
    assert parse_field(expression) == {"kind": "unsupported", "raw": expression}


def test_parse_report_rejects_the_legacy_format():
    with pytest.raises(ValueError, match="PBIR-Legacy"):
        parse_report({"report.json": "{}", "definition.pbir": "{}"})


def test_parse_report_orders_pages_and_lists_them_when_the_page_is_unknown():
    files = {
        "definition/pages/pages.json": json.dumps({"pageOrder": ["trends", "overview", "detail"]}),
        "definition/pages/overview/page.json": json.dumps({"name": "overview", "displayName": "Overview"}),
        "definition/pages/trends/page.json": json.dumps({"name": "trends", "displayName": "Trends"}),
        "definition/pages/detail/page.json": json.dumps(
            {"name": "detail", "displayName": "Detail", "type": "Drillthrough"}
        ),
    }

    report = parse_report(files)

    assert [page["name"] for page in report["pages"]] == ["trends", "overview"]
    assert report["special_pages"] == [{"name": "detail", "display_name": "Detail", "type": "Drillthrough"}]
    assert [page["name"] for page in parse_report(files, "Overview")["pages"]] == ["overview"]
    with pytest.raises(ValueError, match='Available pages: "Trends", "Overview"'):
        parse_report(files, "Missing")
