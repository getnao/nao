import pytest

from nao_core.semantic_layer.powerbi import UnsupportedDax
from nao_core.semantic_layer.powerbi.source import warehouse_table
from nao_core.semantic_layer.powerbi.tmdl import tmdl_objects


def partition(script: str) -> str:
    lines = "\n".join(f"\t\t\t\t{line}" for line in script.splitlines())
    return f"\tpartition orders = m\n\t\tmode: import\n\t\tsource =\n{lines}\n"


@pytest.mark.parametrize(
    "tmdl, path",
    [
        (
            partition(
                'let\n    Source = Sql.Database(Server, "analytics"), // the server is a parameter\n'
                '    dbo_orders = Source{[Schema="dbo",Item="orders"]}[Data]\nin\n    dbo_orders'
            ),
            ("analytics", "dbo", "orders"),
        ),
        (
            partition(
                'let\n    Source = Snowflake.Databases("host","WH"),\n'
                '    Db = Source{[Name="PROD",Kind="Database"]}[Data],\n'
                '    Sch = Db{[Name="SALES",Kind="Schema"]}[Data],\n'
                '    #"Orders View" = Sch{[Name="ORDERS",Kind="View"]}[Data],\n'
                '    Kept = Table.SelectColumns(#"Orders View",{"ID", "AMOUNT"})\nin\n    Kept'
            ),
            ("PROD", "SALES", "ORDERS"),
        ),
        (
            "\tpartition orders = entity\n\t\tmode: directLake\n\t\tsource\n"
            "\t\t\tentityName: orders\n\t\t\tschemaName: sales\n",
            ("sales", "orders"),
        ),
    ],
)
def test_finds_the_warehouse_table_behind_a_partition(tmdl, path):
    assert warehouse_table(tmdl_objects(tmdl)).path == path


@pytest.mark.parametrize(
    "tmdl, error",
    [
        (partition('let\n    Source = Sql.Database("s", "db", [Query="select 1"])\nin\n    Source'), "custom SQL"),
        (partition('let\n    Source = Csv.Document(File.Contents("a.csv"))\nin\n    Source'), "cannot match"),
        (
            partition(
                'let\n    Source = Sql.Database("s", "db"),\n    T = Source{[Schema=Env,Item="orders"]}[Data]\nin\n    T'
            ),
            "with a parameter",
        ),
        ("\tpartition orders = calculated\n\t\tsource = CALENDARAUTO()\n", "calculated in Power BI"),
        ("", "no source"),
    ],
)
def test_refuses_tables_that_differ_from_the_warehouse(tmdl, error):
    with pytest.raises(UnsupportedDax, match=error):
        warehouse_table(tmdl_objects(tmdl))
