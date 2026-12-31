from __future__ import annotations

import datetime
from pathlib import Path

import duckdb
import pytest

from nao_core.semantic_layer import SemanticLayerError, SemanticQuery, SemanticQueryError
from nao_core.semantic_layer.powerbi import PowerBISemanticLayer
from nao_core.semantic_layer.powerbi.model import SemanticModel

ORDERS = """table Orders
	/// Money in.
	measure Revenue = SUM(Orders[amount])
		formatString: 0
	measure 'Paid Revenue' = CALCULATE([Revenue], Orders[status] = "Paid")
	measure 'Not Paid' = CALCULATE([Revenue], NOT Orders[status] = "paid")
	measure 'Paid %' =
			VAR paid = [Paid Revenue] // share of the money
			RETURN
				DIVIDE(paid, [Revenue])
		formatString: 0%
	measure Difference = [Paid Revenue] - [Not Paid]
	measure Buyers = DISTINCTCOUNT(Orders[customer_id])
	measure Cancelled = COUNTROWS(FILTER(Orders, Orders[status] = "cancelled"))
	measure 'Revenue per Customer' = DIVIDE([Revenue], COUNTROWS(Customers))
	measure 'French Revenue' = CALCULATE([Revenue], KEEPFILTERS(Customers[country] = "FR"))
	measure 'Discounted' = SUMX(Orders, Orders[amount] * (1 - RELATED(Customers[discount])))
	measure 'Paid Then Open' = CALCULATE(CALCULATE([Revenue], Orders[status] = "open"), Orders[status] = "paid")
	measure 'Paid Overall' =
			VAR everything = [Revenue]
			RETURN CALCULATE(everything, Orders[status] = "paid")
	measure 'Amount Codes' = SUMX(Orders, SWITCH(Orders[amount], 0, 1, BLANK(), 10, 0))
	measure YTD = TOTALYTD([Revenue], Orders[order_date])
	measure 'YTD Double' = [YTD] * 2
	measure Share = DIVIDE([Revenue], CALCULATE([Revenue], ALL(Orders)))
	measure 'Per Row' = SUMX(Customers, [Revenue])
	measure 'Loop' = [Loop] + 1
	measure Constant = 42
	measure 'By Supplier' = SUM(Suppliers[cost])
	column amount
		dataType: double
		sourceColumn: amount
	column status
		dataType: string
		sourceColumn: status
	column customer_id
		dataType: int64
		isHidden
		sourceColumn: customer_id
	column order_date
		dataType: dateTime
		sourceColumn: order_date
	column 'Size Band' = IF(Orders[amount] >= 30, "Large", "Small")
		dataType: string
	partition Orders = m
		mode: import
		source =
				let
				    Source = PostgreSQL.Database("host", DatabaseName),
				    Navigation = Source{[Schema="sales",Item="orders"]}[Data],
				    #"Renamed Columns" = Table.RenameColumns(Navigation,{{"cust_id", "customer_id"}})
				in
				    #"Renamed Columns"
"""
CUSTOMERS = """table Customers
	column id
		dataType: int64
		sourceColumn: id
	column country
		dataType: string
		sourceColumn: country
	column discount
		dataType: double
		sourceColumn: discount
	partition Customers = m
		mode: import
		source =
				let
				    Source = PostgreSQL.Database("host", DatabaseName),
				    Navigation = Source{[Schema="sales",Item="customers"]}[Data]
				in
				    Navigation
"""
SUPPLIERS = """table Suppliers
	column cost
		dataType: double
		sourceColumn: cost
	partition Suppliers = m
		source =
				let
				    Source = PostgreSQL.Database("host", DatabaseName),
				    Navigation = Source{[Schema="sales",Item="suppliers"]}[Data],
				    Filtered = Table.SelectRows(Navigation, each [cost] > 0)
				in
				    Filtered
"""
RELATIONSHIPS = "relationship r1\n\tfromColumn: Orders.customer_id\n\ttoColumn: Customers.id\n"


@pytest.fixture
def layer() -> PowerBISemanticLayer:
    return PowerBISemanticLayer([SemanticModel("sales", [ORDERS, CUSTOMERS, SUPPLIERS], RELATIONSHIPS)], "postgres")


@pytest.fixture
def warehouse():
    """Rows chosen where DAX and plain SQL disagree: blank and mixed-case text, blank amounts, and unknown customers."""
    connection = duckdb.connect()
    connection.execute("""
        CREATE SCHEMA sales;
        CREATE TABLE sales.customers(id INT, country VARCHAR, discount DOUBLE);
        INSERT INTO sales.customers VALUES (1, 'FR', 0.5), (2, 'BE', NULL), (3, 'US', 0);
        CREATE TABLE sales.orders(cust_id INT, amount DOUBLE, status VARCHAR, order_date TIMESTAMP);
        INSERT INTO sales.orders VALUES
            (1, 10, 'paid', '2024-01-05'), (1, 40, 'PAID', '2024-01-20'), (2, 30, 'open', '2024-02-02'),
            (NULL, 5, NULL, '2024-02-03'), (9, 100, 'paid', '2024-03-01'), (2, NULL, 'paid', '2024-03-02');
    """)
    yield connection
    connection.close()


@pytest.mark.parametrize(
    "metric, expected",
    [
        pytest.param("revenue", 185, id="sum"),
        pytest.param("paid_revenue", 150, id="text comparison ignores case"),
        pytest.param("not_paid", 35, id="a blank status is not paid"),
        pytest.param("paid_pct", 150 / 185, id="variables and ratio"),
        pytest.param("difference", 115, id="subtraction"),
        pytest.param("buyers", 4, id="a blank customer counts as one"),
        pytest.param("cancelled", None, id="no rows is blank, not zero"),
        pytest.param("revenue_per_customer", 185 / 3, id="two tables, without a join that repeats rows"),
        pytest.param("french_revenue", 50, id="filter on a related table"),
        pytest.param("discounted", 25 + 30 + 5 + 100, id="a blank discount is zero in a subtraction"),
        pytest.param("paid_then_open", 30, id="the inner filter replaces the outer one"),
        pytest.param("paid_overall", 185, id="a variable keeps the filters it was defined with"),
        pytest.param("amount_codes", 10, id="a blank matches the blank case of a switch, not zero"),
    ],
)
def test_measures_give_the_numbers_of_power_bi(layer, warehouse, metric, expected):
    ((value,),) = warehouse.execute(layer.compile(SemanticQuery(metrics=[metric]))).fetchall()

    assert value == (pytest.approx(expected) if expected is not None else None)


@pytest.mark.parametrize(
    "query, expected",
    [
        (
            SemanticQuery(
                metrics=["revenue", "revenue_per_customer"], group_by=["customers__country"], order_by=["-revenue"]
            ),
            [(None, 105, None), ("FR", 50, 50), ("BE", 30, 30)],
        ),
        (
            SemanticQuery(metrics=["paid_revenue"], group_by=["metric_time__month"], order_by=["metric_time__month"]),
            [(datetime.date(2024, 1, 1), 50), (datetime.date(2024, 3, 1), 100)],
        ),
        (
            SemanticQuery(
                metrics=["revenue"],
                group_by=["orders__size_band"],
                where=["{{ Dimension('customers__country') }} IN ('FR', 'BE')"],
                order_by=["-revenue"],
                limit=1,
            ),
            [("Large", 70)],
        ),
        (SemanticQuery(metrics=["revenue"], start_time="2024-02-01", end_time="2024-02-03"), [(35,)]),
    ],
)
def test_measures_can_be_grouped_and_filtered(layer, warehouse, query, expected):
    assert warehouse.execute(layer.compile(query)).fetchall() == expected


def test_refuses_measures_whose_sql_could_be_wrong_and_the_measures_that_use_them(layer):
    refused = {item.measure: item.reason for item in layer.list_refused()}

    assert set(refused) == {"YTD", "YTD Double", "Share", "Per Row", "Loop", "Constant", "By Supplier"}
    assert "TOTALYTD" in refused["YTD"]
    assert "[YTD]" in refused["YTD Double"]
    assert "ALL" in refused["Share"]
    assert "Table.SelectRows" in refused["By Supplier"]


@pytest.mark.parametrize(
    "query, error",
    [
        (SemanticQuery(metrics=["paid_revenue"], group_by=["orders__status"]), "sets its own filter"),
        (
            SemanticQuery(metrics=["paid_revenue"], where=["{{ Dimension('orders__status') }} = 'open'"]),
            "sets its own filter",
        ),
        (SemanticQuery(metrics=["revenue_per_customer"], group_by=["orders__status"]), "does not filter `Customers`"),
        (SemanticQuery(metrics=["ytd"]), "TOTALYTD"),
        (SemanticQuery(metrics=["revenu"]), "Did you mean `revenue`"),
        (SemanticQuery(metrics=["revenue"], where=["status = 'paid'"]), "reference columns as"),
        (SemanticQuery(metrics=["revenue"], where=["{{ Dimension('orders__status') }} = (SELECT 1)"]), "subqueries"),
    ],
)
def test_refuses_queries_that_would_mislead(layer, query, error):
    with pytest.raises(SemanticQueryError, match=error.replace("(", r"\(")):
        layer.compile(query)


def test_lists_only_the_dimensions_a_measure_supports(layer):
    metrics = {metric.name: metric for metric in layer.list_metrics()}

    assert metrics["revenue"].description == "Money in."
    assert {"orders__status", "customers__country", "metric_time"} <= set(metrics["revenue"].dimensions)
    assert "orders__customer_id" not in metrics["revenue"].dimensions
    assert "orders__status" not in metrics["paid_revenue"].dimensions
    assert "metric_time" not in metrics["revenue_per_customer"].dimensions


def test_refuses_tables_loaded_from_another_warehouse():
    layer = PowerBISemanticLayer([SemanticModel("sales", [ORDERS, CUSTOMERS], RELATIONSHIPS)], "bigquery")

    assert layer.list_metrics() == []


@pytest.mark.parametrize(
    "relationships, error",
    [
        (RELATIONSHIPS + "\tisActive: false\n", "does not filter"),
        (RELATIONSHIPS + "\ttoCardinality: many\n", "many-to-many"),
    ],
)
def test_refuses_joins_that_would_change_the_numbers(relationships, error):
    layer = PowerBISemanticLayer([SemanticModel("sales", [ORDERS, CUSTOMERS], relationships)], "postgres")

    with pytest.raises(SemanticQueryError, match=error):
        layer.compile(SemanticQuery(metrics=["revenue"], group_by=["customers__country"]))


@pytest.mark.parametrize(
    "key_type, order_key, customer_key",
    [
        ("VARCHAR", "ABC", "abc"),
        ("UUID", "6f1c1d0e-0000-4000-8000-00000000000a", "6f1c1d0e-0000-4000-8000-00000000000a"),
    ],
)
def test_joins_text_keys_ignoring_case(warehouse, key_type, order_key, customer_key):
    warehouse.execute(f"""
        CREATE OR REPLACE TABLE sales.orders AS SELECT 10 AS amount, '{order_key}'::{key_type} AS status;
        CREATE OR REPLACE TABLE sales.customers AS SELECT '{customer_key}'::{key_type} AS country, 0.5 AS discount;
    """)
    relationships = "relationship r1\n\tfromColumn: Orders.status\n\ttoColumn: Customers.country\n"
    layer = PowerBISemanticLayer([SemanticModel("sales", [ORDERS, CUSTOMERS], relationships)], "postgres")

    query = SemanticQuery(metrics=["revenue"], group_by=["customers__discount"])

    assert warehouse.execute(layer.compile(query)).fetchall() == [(0.5, 10)]


def test_refuses_models_whose_metrics_would_share_a_name():
    models = [SemanticModel(name, [ORDERS, CUSTOMERS], RELATIONSHIPS) for name in ("sales-us", "sales_us")]

    with pytest.raises(SemanticLayerError, match="`sales-us` and `sales_us`"):
        PowerBISemanticLayer(models, "postgres")


def test_load_reads_the_synced_files_again_when_they_change(tmp_path: Path):
    table = tmp_path / "sales" / "tables" / "Orders.md"
    table.parent.mkdir(parents=True)
    table.write_text(f"# Orders\n\n```tmdl\n{ORDERS}```\n", encoding="utf-8")
    first = PowerBISemanticLayer.load(tmp_path, "postgres")
    assert PowerBISemanticLayer.load(tmp_path, "postgres") is first

    table.write_text(
        f"# Orders\n\n```tmdl\n{ORDERS.replace('measure Revenue', 'measure Sales')}```\n", encoding="utf-8"
    )

    assert "sales" in {metric.name for metric in PowerBISemanticLayer.load(tmp_path, "postgres").list_metrics()}
