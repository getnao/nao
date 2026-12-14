import json
from pathlib import Path

import pytest

pytest.importorskip("dbt_charts")
duckdb = pytest.importorskip("duckdb")

from nao_core.config.databases.query_guard import SQLGLOT_DIALECTS  # noqa: E402
from nao_core.dbt_charts import list_boards, read_skill, render_board  # noqa: E402

BOARD = """
title: Orders
variables:
  region:
    options:
      static: [west, east]
queries:
  by_month: |
    SELECT month, revenue FROM orders WHERE {{ filter('region', region) }} ORDER BY month
charts:
  trend:
    type: line
    query: by_month
    x: month
    y: revenue
rows: [trend]
"""


class Warehouse:
    """A DuckDB database behind a `SqlRunner` that records what dbt Charts asked it to run."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self._connection = duckdb.connect(":memory:")
        self._connection.execute(
            "CREATE TABLE orders AS SELECT * FROM (VALUES "
            "(DATE '2026-01-01', 'west', 10.5), (DATE '2026-02-01', 'east', 20.0), (DATE '2026-03-01', 'west', 15.25)"
            ") AS t(month, region, revenue)"
        )

    def __call__(self, database: str, sql: str):
        self.calls.append((database, sql))
        return self._connection.cursor().execute(sql).df()


@pytest.fixture
def warehouse() -> Warehouse:
    return Warehouse()


def render(board: str | None, warehouse: Warehouse, project_path: Path, **options):
    options.setdefault("databases", {"warehouse": "duckdb"})
    return render_board(board, project_path=project_path, run_sql=warehouse, **options)


def test_renders_a_standalone_page_whose_queries_ran_on_the_nao_database(warehouse: Warehouse, tmp_path: Path):
    rendered = render(BOARD, warehouse, tmp_path)

    assert rendered.errors == []
    assert "data-dbt-board" in rendered.output
    assert "dbt-variable-change" in rendered.output
    assert warehouse.calls == [("warehouse", "SELECT month, revenue FROM orders WHERE 1=1 ORDER BY month")]


def test_text_render_summarises_what_the_filtered_chart_draws(warehouse: Warehouse, tmp_path: Path):
    rendered = render(BOARD, warehouse, tmp_path, format="text", variables={"region": "east"})

    assert "1 rows | revenue: 20" in rendered.output
    assert ("warehouse", "SELECT month, revenue FROM orders WHERE region = 'east' ORDER BY month") in warehouse.calls


def test_dates_reach_dbt_charts_as_dates(warehouse: Warehouse, tmp_path: Path):
    board = BOARD.replace("type: line", "type: table").replace("    x: month\n    y: revenue\n", "")

    rendered = render(board, warehouse, tmp_path, format="text")

    assert "| 1 Jan 2026 |" in rendered.output


@pytest.mark.parametrize(
    ("board", "databases", "error"),
    [
        (BOARD.replace("queries:", "source: ./orders.csv\nqueries:"), {"warehouse": "duckdb"}, "not a database"),
        (BOARD.replace("queries:", "source: elsewhere\nqueries:"), {"warehouse": "duckdb"}, "ERR-SOURCE-NOT-FOUND"),
        (BOARD, {"warehouse": "duckdb", "lake": "motherduck"}, "ERR-SOURCE-REQUIRED"),
        (
            BOARD.replace("  by_month: |", "  by_month:\n   setup_sql: CREATE TEMP TABLE t AS SELECT 1\n   sql: |"),
            {"warehouse": "duckdb"},
            "setup_sql is not supported",
        ),
        ("title: [", {"warehouse": "duckdb"}, "ERR-YAML-SYNTAX"),
        (BOARD.replace("SELECT month, revenue FROM", "DELETE FROM"), {"warehouse": "duckdb"}, "ERR-MUTATING-SQL"),
        (BOARD.replace("ORDER BY month", "; DROP TABLE orders"), {"warehouse": "duckdb"}, "ERR-MUTATING-SQL"),
    ],
    ids=[
        "file source",
        "unknown source",
        "no default among several databases",
        "setup sql",
        "invalid yaml",
        "write statement",
        "second statement",
    ],
)
def test_reports_a_board_it_refuses_without_running_its_query(
    board: str, databases: dict[str, str], error: str, warehouse: Warehouse, tmp_path: Path
):
    (tmp_path / "orders.csv").write_text("month,revenue\n2026-01-01,1\n")

    rendered = render(board, warehouse, tmp_path, databases=databases, format="text")

    assert error in " ".join(rendered.errors)
    assert warehouse.calls == []


def test_a_failing_query_is_reported_with_the_warehouse_message(warehouse: Warehouse, tmp_path: Path):
    rendered = render(BOARD.replace("revenue FROM", "revenu FROM"), warehouse, tmp_path, format="text")

    assert 'column "revenu" not found' in " ".join(rendered.errors)
    assert 'column "revenu" not found' in (rendered.output or "")


def test_ref_resolves_against_the_dbt_project_of_a_synced_repository(warehouse: Warehouse, tmp_path: Path):
    dbt_project = tmp_path / "repos" / "shop"
    (dbt_project / "target").mkdir(parents=True)
    (dbt_project / "dbt_project.yml").write_text("name: shop\nversion: '1.0'\nprofile: shop\n")
    (dbt_project / "target" / "manifest.json").write_text(json.dumps(MANIFEST))

    rendered = render(BOARD.replace("FROM orders", "FROM {{ ref('orders') }}"), warehouse, tmp_path, format="text")

    assert rendered.errors == []
    assert warehouse.calls[0][1].startswith('SELECT month, revenue FROM "memory"."main"."orders"')


def test_the_board_writing_guide_comes_from_the_installed_dbt_charts():
    assert "queries" in (read_skill("chart") or "")
    assert read_skill("not-a-skill") is None


MANIFEST = {
    "metadata": {"adapter_type": "duckdb"},
    "nodes": {
        "model.shop.orders": {
            "resource_type": "model",
            "unique_id": "model.shop.orders",
            "name": "orders",
            "package_name": "shop",
            "database": "memory",
            "schema": "main",
            "alias": "orders",
            "relation_name": '"memory"."main"."orders"',
        }
    },
    "sources": {},
}


DBT_CHARTS_UNSUPPORTED_TYPES = {"oracle"}
"""dbt Charts registers no SQL dialect for these nao database types, so their boards cannot render."""


@pytest.mark.parametrize("nao_type", sorted(SQLGLOT_DIALECTS.keys() - DBT_CHARTS_UNSUPPORTED_TYPES))
def test_a_board_runs_on_every_type_of_nao_database(warehouse: Warehouse, tmp_path: Path, nao_type: str):
    rendered = render(BOARD, warehouse, tmp_path, databases={"warehouse": nao_type}, format="text")

    assert rendered.errors == []
    assert [database for database, _ in warehouse.calls] == ["warehouse"]


@pytest.fixture
def project_with_board_files(tmp_path: Path) -> Path:
    files = {
        "charts/overview.yml": BOARD.replace("Orders", "Overview"),
        "repos/shop/charts/finance/revenue.yml": BOARD,
        "repos/shop/charts/finance/_shared.yml": BOARD,
        "repos/shop/charts/meta.yml": "source: warehouse\n",
        "repos/shop/charts/charts/nested.yml": BOARD,
        "repos/shop/models/schema.yml": "version: 2\n",
        "repos/shop/target/charts/compiled.yml": BOARD,
        "databases/charts/table.yml": BOARD,
    }
    for path, content in files.items():
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / path).write_text(content)
    return tmp_path


def test_lists_the_boards_of_every_charts_folder_of_the_project(project_with_board_files: Path):
    boards = list_boards(project_with_board_files)

    assert [(board.path, board.title, board.chart_types) for board in boards] == [
        ("charts/overview.yml", "Overview", ["line"]),
        ("repos/shop/charts/charts/nested.yml", "Orders", ["line"]),
        ("repos/shop/charts/finance/revenue.yml", "Orders", ["line"]),
    ]


def test_a_board_file_renders_with_what_its_folder_shares(warehouse: Warehouse, project_with_board_files: Path):
    rendered = render_board(
        path="repos/shop/charts/finance/revenue.yml",
        project_path=project_with_board_files,
        databases={"warehouse": "duckdb", "lake": "duckdb"},
        run_sql=warehouse,
        format="text",
    )

    assert rendered.errors == []
    assert [database for database, _ in warehouse.calls] == ["warehouse"]


@pytest.mark.parametrize(
    "path",
    ["repos/shop/models/schema.yml", "repos/shop/charts/finance/_shared.yml", "../outside.yml", "charts/missing.yml"],
)
def test_only_a_listed_board_file_renders(warehouse: Warehouse, project_with_board_files: Path, path: str):
    (project_with_board_files.parent / "outside.yml").write_text(BOARD)

    rendered = render(None, warehouse, project_with_board_files, path=path)

    assert rendered.output is None
    assert rendered.errors == [f"There is no dbt Charts board at {path}."]
    assert warehouse.calls == []
