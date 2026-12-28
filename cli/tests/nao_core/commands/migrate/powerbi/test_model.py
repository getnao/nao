import pytest

from nao_core.commands.migrate.powerbi.model import ModelContext, describe_model

SALES_TMDL = """table Sales
\tmeasure Revenue = SUM(Sales[amount])
\tmeasure Cost = SUM(Sales[cost])
\tcolumn amount
\tcolumn cost
\tcolumn Margin = [amount] - [cost]
\tcolumn 'Margin Band' = IF([Margin] > 10, "High", "Low")
"""
RELATIONSHIPS_TMDL = """relationship customer_country
\tfromColumn: Customer.country_id
\ttoColumn: Country.id

relationship sales_customer
\tfromColumn: Sales.customer_id
\ttoColumn: Customer.id

relationship sales_country
\tisActive: false
\tfromColumn: Sales.country_id
\ttoColumn: Country.id

relationship sales_store
\tfromColumn: Sales.store_id
\ttoColumn: Store.id

relationship budget_store
\tfromColumn: Budget.store_id
\ttoColumn: Store.id
"""


def describe(fields: list[dict], **files: str) -> ModelContext:
    tables = {"Sales": SALES_TMDL, **{name: f"table {name}\n" for name in ("Country", "Customer", "Store", "Budget")}}
    model_files = {f"definition/tables/{name}.tmdl": tmdl for name, tmdl in {**tables, **files}.items()}
    report = {"filters": [], "pages": fields, "extension_measures": []}
    return describe_model({**model_files, "definition/relationships.tmdl": RELATIONSHIPS_TMDL}, report)


def names(items: list[dict]) -> set[str]:
    return {item["name"] for item in items}


@pytest.mark.parametrize(
    "dax, measures, calculated_columns, tables",
    [
        ("'Sales'[Revenue] - Sales[Cost]", {"Revenue", "Cost"}, set(), {"Sales"}),
        ("COUNTROWS('Sales')", set(), set(), {"Sales"}),
        ("COUNTROWS(Sales)", set(), set(), {"Sales"}),
        ("\n\t\t\tVAR total = [Revenue]\n\t\t\tRETURN total\n\t\tdisplayFolder: Store", {"Revenue"}, set(), {"Sales"}),
        ("SUMX(Sales, [Margin])", set(), {"Margin"}, {"Sales"}),
        ('COUNTROWS(FILTER(Sales, Sales[Margin Band] = "High"))', set(), {"Margin Band", "Margin"}, {"Sales"}),
        ('Date(2024, 1, 1) & "Store" // don\'t count Budget', set(), set(), set()),
    ],
)
def test_describe_model_follows_what_a_measure_references(
    dax: str, measures: set[str], calculated_columns: set[str], tables: set[str]
):
    context = describe(
        [{"kind": "measure", "table": "Metrics", "name": "Result"}],
        Metrics=f"table Metrics\n\tmeasure Result = {dax}\n",
        Date="table Date\n",
    )

    assert names(context.measures) == {"Result"} | measures
    assert names(context.calculated_columns) == calculated_columns
    assert names(context.tables) == {"Metrics"} | tables


def test_describe_model_exports_the_calculated_column_behind_a_hierarchy_level():
    context = describe(
        [{"kind": "hierarchy_level", "table": "Dates", "hierarchy": "Calendar", "name": "Month"}],
        Dates="""table Dates
\tcolumn 'Month Name' = FORMAT([Month Start], "mmm")
\tcolumn 'Month Start' = EOMONTH([Date], -1) + 1
\tcolumn Date
\thierarchy Calendar
\t\tlevel Month
\t\t\tcolumn: 'Month Name'
""",
    )

    assert names(context.calculated_columns) == {"Month Name", "Month Start"}


@pytest.mark.parametrize(
    "used, tables, relationships",
    [
        (
            ("Country", "Sales"),
            {"Country", "Customer", "Sales"},
            {"customer_country", "sales_customer", "sales_country"},
        ),
        (("Sales", "Budget"), {"Sales", "Budget"}, set()),
    ],
)
def test_describe_model_includes_the_tables_a_filter_crosses(
    used: tuple[str, ...], tables: set[str], relationships: set[str]
):
    context = describe([{"kind": "column", "table": table, "name": "id"} for table in used])

    assert names(context.tables) == tables
    assert {text.splitlines()[0].removeprefix("relationship ") for text in context.relationships} == relationships
