import pytest

from nao_core.commands.migrate.powerbi.reference_data import build_query

ORDER_DATE = {"kind": "column", "table": "orders", "name": "order_date"}
STATUS = {"kind": "column", "table": "orders", "name": "status"}
MONTH_LEVEL = {"kind": "hierarchy_level", "table": "Dates", "hierarchy": "Calendar", "name": "Month"}
AMOUNT_SUM = {"kind": "aggregation", "function": "Sum", "table": "orders", "name": "amount"}
UNKNOWN_DATE_LEVEL = {
    "kind": "hierarchy_level",
    "table": "orders",
    "hierarchy": "Date Hierarchy",
    "name": "Year",
    "date_column": "order_date",
}
UNSUPPORTED_FIELD = {"kind": "unsupported", "raw": {}}
HIERARCHY_COLUMNS = {("Dates", None, "Calendar", "Month"): ("Dates", "Month Name")}


def query_for(conditions: list[dict], fields: dict | None = None):
    visual = {"fields": fields or {"Y": [AMOUNT_SUM]}}
    return build_query(visual, [{"name": "f", "type": "Advanced", "conditions": conditions}], HIERARCHY_COLUMNS)


def test_build_query_groups_by_hierarchy_columns_and_aggregates_values():
    query = query_for([], {"Category": [MONTH_LEVEL], "Y": [AMOUNT_SUM]})

    assert query.text == (
        "EVALUATE\nTOPN(5001, SUMMARIZECOLUMNS(\n"
        "    'Dates'[Month Name],\n"
        "    \"Sum of amount\", SUM('orders'[amount])\n"
        "))\nORDER BY 'Dates'[Month Name]"
    )


@pytest.mark.parametrize(
    "conditions, expected_filter",
    [
        (
            [{"operator": "between", "field": ORDER_DATE, "values": ["2018-01-01T00:00:00", "2018-03-31T12:30:00"]}],
            "FILTER(ALL('orders'[order_date]), ('orders'[order_date] >= DATE(2018, 1, 1) + TIME(0, 0, 0) "
            "&& 'orders'[order_date] <= DATE(2018, 3, 31) + TIME(12, 30, 0)))",
        ),
        (
            [{"operator": "not_starts_with", "field": STATUS, "values": ['say "hi"']}],
            'FILTER(ALL(\'orders\'[status]), (NOT (LEFT(\'orders\'[status], LEN("say ""hi""")) = "say ""hi""")))',
        ),
        (
            [
                {
                    "operator": "or",
                    "conditions": [
                        {"operator": "in", "field": STATUS, "values": ["placed", None]},
                        {"operator": "!=", "field": STATUS, "values": ["returned"]},
                    ],
                }
            ],
            "FILTER(ALL('orders'[status]), "
            "(('orders'[status] IN {\"placed\", BLANK()}) || ('orders'[status] <> \"returned\")))",
        ),
    ],
)
def test_build_query_translates_filter_conditions_to_dax(conditions: list[dict], expected_filter: str):
    query = query_for(conditions)

    assert f"    {expected_filter},\n" in query.text
    assert query.unapplied_filters == []


@pytest.mark.parametrize(
    "conditions, reason",
    [
        (
            [
                {"operator": "in", "field": STATUS, "values": ["placed"]},
                {"operator": ">", "field": ORDER_DATE, "values": [1]},
            ],
            "it combines several fields or has an unsupported condition",
        ),
        ([{"operator": "unsupported", "raw": {}}], "it combines several fields or has an unsupported condition"),
        (
            [{"operator": "=", "field": UNSUPPORTED_FIELD, "values": [1]}],
            "it combines several fields or has an unsupported condition",
        ),
        (
            [{"operator": "=", "field": UNKNOWN_DATE_LEVEL, "values": [2018]}],
            "The semantic model has no Year level for the date hierarchy of orders[order_date].",
        ),
    ],
)
def test_build_query_lists_filters_it_cannot_translate(conditions: list[dict], reason: str):
    query = query_for(conditions)

    assert "FILTER(" not in query.text
    assert query.unapplied_filters == [f"Advanced filter f: {reason}"]
