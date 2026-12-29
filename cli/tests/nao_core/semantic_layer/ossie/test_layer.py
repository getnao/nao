"""Compiled queries run in DuckDB, on the rows of Appendix B of Ossie's wide table specification.

Expected values are worked out by hand from the specification. On top of its rows, one order names a customer that
does not exist and one customer is deleted, which naive joins drop or count.
"""

from __future__ import annotations

import datetime
from collections.abc import Callable
from decimal import Decimal
from pathlib import Path
from typing import Any

import duckdb
import pytest

from nao_core.semantic_layer import OssieSemanticLayer, SemanticLayerError, SemanticQuery, SemanticQueryError

SHOP = Path(__file__).parent / "shop.ossie.yaml"
ROWS = """
CREATE TABLE raw_customers AS SELECT * FROM (VALUES
    ('C1', 'EAST', DATE '2023-01-01', FALSE), ('C2', 'EAST', DATE '2023-01-02', FALSE),
    ('C3', 'WEST', DATE '2023-01-03', FALSE), ('C4', 'NORTH', DATE '2023-01-04', FALSE),
    ('C5', 'WEST', DATE '2023-01-05', TRUE)
) AS rows(customer_id, region, signed_up_on, deleted);
CREATE TABLE orders AS SELECT * FROM (VALUES
    ('O1', 1, 'C1', 'completed', TIMESTAMP '2024-01-31 23:30:00', 110, 10),
    ('O2', 1, 'C1', 'pending', TIMESTAMP '2024-02-01 00:10:00', 200, 0),
    ('O3', 1, 'C2', 'completed', TIMESTAMP '2024-02-05 12:00:00', 50, 0),
    ('O4', 1, 'C3', 'shipped', TIMESTAMP '2024-03-03 12:00:00', 300, 0),
    ('O5', 1, 'C9', 'completed', TIMESTAMP '2024-03-04 12:00:00', 70, 0)
) AS rows(order_id, line, customer_id, status, ordered_at, amount, discount);
CREATE TABLE returns AS SELECT * FROM (VALUES
    ('R1', 'C1', DATE '2024-02-10', 25), ('R2', 'C4', DATE '2024-03-05', 10)
) AS rows(return_id, customer_id, returned_at, amount);
CREATE TABLE visits AS SELECT * FROM (VALUES ('V1', 'C4'), ('V2', 'C4'), ('V3', 'C3')) AS rows(visit_id, customer_id);
"""

RunQuery = Callable[..., Any]


@pytest.fixture(scope="module")
def shop() -> OssieSemanticLayer:
    return OssieSemanticLayer.load(SHOP, "duckdb")


@pytest.fixture(scope="module")
def run(shop: OssieSemanticLayer) -> Any:
    with duckdb.connect() as connection:
        connection.execute(ROWS)

        def run_query(*metrics: str, **query: Any) -> list[tuple[Any, ...]]:
            sql = shop.compile(SemanticQuery(metrics=list(metrics), **query))
            rows = connection.execute(sql).fetchall()
            return [tuple(float(cell) if isinstance(cell, Decimal) else cell for cell in row) for row in rows]

        yield run_query


@pytest.mark.parametrize(
    ("metrics", "expected"),
    [
        pytest.param(
            ["orders__total_revenue", "returns__total_returns", "visits__visit_count"],
            {("EAST", 350, 25, 0), ("WEST", 300, None, 1), ("NORTH", None, 10, 2), (None, 70, None, 0)},
            id="facts sharing a dimension keep the groups of each other",
        ),
        pytest.param(
            ["revenue_per_customer"],
            {("EAST", 175), ("WEST", 300), ("NORTH", None), (None, None)},
            id="a ratio counts every customer and gives NULL without any",
        ),
        pytest.param(
            ["net_sales"],
            {("EAST", 325), ("WEST", 300), ("NORTH", None), (None, 70)},
            id="AGG evaluates the metrics of two datasets",
        ),
        pytest.param(
            ["orders__gross_revenue", "orders__completed_orders", "orders__unpaid_first_lines"],
            {("EAST", 360, 2, 1), ("WEST", 300, 0, 0), (None, 70, 1, 0)},
            id="source columns, FILTER and a field holding an OR",
        ),
    ],
)
def test_metrics_by_region(run: RunQuery, metrics: list[str], expected: set[tuple[Any, ...]]) -> None:
    rows = run(*metrics, group_by=["customers__region"])

    assert len(rows) == len(expected)
    assert set(rows) == expected


def test_total_counts_customers_without_orders(run: RunQuery) -> None:
    assert run("revenue_per_customer", "customers__customer_count") == [(180, 4)]


@pytest.mark.parametrize(
    ("grain", "expected"),
    [
        ("month", [("2024-01-01", 100, None), ("2024-02-01", 250, 25), ("2024-03-01", 370, 10)]),
        (
            "week",
            [
                ("2024-01-29", 300, None),
                ("2024-02-05", 50, 25),
                ("2024-02-26", 300, None),
                ("2024-03-04", 70, 10),
            ],
        ),
    ],
)
def test_metric_time_is_the_date_of_each_dataset(run: RunQuery, grain: str, expected: list[tuple[Any, ...]]) -> None:
    item = f"metric_time__{grain}"

    rows = run("orders__total_revenue", "returns__total_returns", group_by=[item], order_by=[item])

    assert rows == [(datetime.date.fromisoformat(day), *values) for day, *values in expected]


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ({"start_time": "2024-02-01", "end_time": "2024-02-05"}, 250),
        ({"where": ["{{ Dimension('orders__status') }} = 'completed'"]}, 220),
        (
            {
                "where": [
                    "{{ Dimension('orders__status') }} = 'completed' OR {{ Dimension('orders__status') }} = 'pending'",
                    "{{ Dimension('customers__region') }} = 'EAST'",
                ]
            },
            350,
        ),
        ({"where": ["{{ TimeDimension('orders__ordered_at', 'month') }} = '2024-02-01'"]}, 250),
    ],
)
def test_filters(run: RunQuery, query: dict[str, Any], expected: int) -> None:
    assert run("orders__total_revenue", **query) == [(expected,)]


def test_order_and_limit(run: RunQuery) -> None:
    rows = run(
        "orders__total_revenue",
        group_by=["customers__region"],
        order_by=["-orders__total_revenue"],
        limit=2,
    )

    assert rows == [("EAST", 350), ("WEST", 300)]


@pytest.mark.parametrize(
    ("query", "message"),
    [
        ({"metrics": ["total_revenu"]}, "Did you mean .*`orders__total_revenue`"),
        ({"metrics": ["customers__customer_count"], "group_by": ["orders__status"]}, "no many-to-one relationship"),
        ({"metrics": ["customers__customer_count"], "group_by": ["metric_time"]}, "exactly one date field"),
        ({"metrics": ["orders__total_revenue"], "group_by": ["orders__status__month"]}, "is not a date"),
        ({"metrics": ["orders__total_revenue"], "where": ["status = 'completed'"]}, "Dimension"),
        ({"metrics": ["orders__total_revenue"], "where": ["{{ Entity('orders') }} = 1"]}, "not supported"),
        ({"metrics": ["orders__total_revenue"], "order_by": ["customers__region"]}, "Cannot order by"),
        ({"metrics": ["revenue_rank"]}, "window function"),
    ],
)
def test_refused_queries_say_why(shop: OssieSemanticLayer, query: dict[str, Any], message: str) -> None:
    with pytest.raises(SemanticQueryError, match=message):
        shop.compile(SemanticQuery(**query))


def test_lists_every_unsupported_metric_with_its_reason(shop: OssieSemanticLayer) -> None:
    reasons = {item.name: item.reason for item in shop.list_unsupported()}

    assert reasons == {
        "dax_revenue": "it is only written for DAX",
        "revenue_rank": "it uses a window function, whose result depends on how the query is grouped",
        "row_count": "it counts rows without naming a dataset",
        "western_revenue": "one of its aggregates reads several datasets: customers, orders",
    }
    assert not reasons.keys() & {metric.name for metric in shop.list_metrics()}


def test_metrics_list_only_the_dimensions_they_accept(shop: OssieSemanticLayer) -> None:
    metrics = {metric.name: metric for metric in shop.list_metrics()}

    revenue = metrics["orders__total_revenue"]
    assert (revenue.label, revenue.meta) == ("Total revenue", {"synonyms": ["sales", "turnover"]})
    assert {"metric_time", "orders__status", "customers__region"} <= set(revenue.dimensions)
    assert metrics["customers__customer_count"].dimensions == [
        "customers__id",
        "customers__region",
        "customers__signed_up_on",
        "customers__updated_on",
    ]


def _write_model(folder: Path, relationships: str) -> Path:
    path = folder / "model.yaml"
    path.write_text(
        f"""
version: 0.3.0.dev0
name: flights
datasets:
  - name: flights
    source: flights
    fields: [{{ name: origin, expression: {{ sql: origin }} }}, {{ name: target, expression: {{ sql: target }} }}]
    metrics: [{{ name: total, expression: {{ sql: COUNT(*) }} }}]
  - name: airports
    source: airports
    primary_key: [code]
    fields: [{{ name: code, expression: {{ sql: code }} }}, {{ name: city, expression: {{ sql: city }} }}]
relationships: [{relationships}]
"""
    )
    return path


ORIGIN = "{ name: origin, from: flights, to: airports, from_columns: [origin], to_columns: [code] }"
TARGET = "{ name: target, from: flights, to: airports, from_columns: [target], to_columns: [code] }"
NOT_A_KEY = "{ name: origin, from: flights, to: airports, from_columns: [origin], to_columns: [city] }"


@pytest.mark.parametrize(
    ("relationships", "message"),
    [
        pytest.param(f"{ORIGIN}, {TARGET}", "several relationships", id="two roles for one dataset"),
        pytest.param(NOT_A_KEY, "no many-to-one relationship", id="a join that could repeat rows"),
    ],
)
def test_refuses_joins_that_would_be_a_guess(tmp_path: Path, relationships: str, message: str) -> None:
    layer = OssieSemanticLayer.load(_write_model(tmp_path, relationships), "duckdb")

    with pytest.raises(SemanticQueryError, match=message):
        layer.compile(SemanticQuery(metrics=["flights__total"], group_by=["airports__city"]))


def test_reloads_the_model_when_the_file_changes(tmp_path: Path) -> None:
    path = tmp_path / "model.yaml"
    path.write_text(SHOP.read_text())
    before = OssieSemanticLayer.load(path, "duckdb")
    assert OssieSemanticLayer.load(path, "duckdb") is before

    path.write_text(SHOP.read_text().replace("name: visit_count", "name: visits_made"))

    assert "visits__visits_made" in {metric.name for metric in OssieSemanticLayer.load(path, "duckdb").list_metrics()}


def test_refuses_databases_it_has_no_rules_for() -> None:
    with pytest.raises(SemanticLayerError, match="clickhouse"):
        OssieSemanticLayer.load(SHOP, "clickhouse")
