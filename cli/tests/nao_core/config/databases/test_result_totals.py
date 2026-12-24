import pytest

from nao_core.config.databases.result_totals import build_result_totals_sql, plan_result_totals


@pytest.mark.parametrize(
    ("sql", "columns", "expected"),
    [
        (
            "SELECT o.amount AS x, o.payment_part AS y, order_id AS revenue, rate FROM main.orders o LIMIT 100",
            ["x", "y", "revenue", "rate"],
            [],
        ),
        ("SELECT * FROM main.orders", ["order_id", "amount", "payment_part"], []),
        (
            """SELECT day, SUM(amount) AS gross, AVG(amount) AS average_amount,
                      COUNT(*) AS n, COUNT(DISTINCT customer_id) AS unique_customers,
                      SUM(rate) AS sum_of_rates, SUM(amount) / COUNT(*) AS ratio
               FROM main.orders GROUP BY day""",
            ["day", "gross", "average_amount", "n", "unique_customers", "sum_of_rates", "ratio"],
            ["n"],
        ),
        ("SELECT COUNT(customer_id) AS n FROM main.orders GROUP BY day", ["n"], ["n"]),
        (
            "SELECT COUNT(*) AS n, CASE WHEN day = 1 THEN 10 ELSE 20 END AS label FROM main.orders GROUP BY day",
            ["n", "label"],
            ["n"],
        ),
        (
            "SELECT COUNT(*) AS n, CASE WHEN tags IS NULL THEN 0 ELSE UNNEST(tags) END AS label "
            "FROM main.orders GROUP BY tags",
            ["n", "label"],
            [],
        ),
        ("SELECT COUNT(*) AS n FROM orders GROUP BY day", ["n"], ["n"]),
        ("SELECT COUNT(*) AS n FROM main.orders", ["n"], []),
        ("SELECT SUM(DISTINCT amount) AS gross FROM main.orders GROUP BY day", ["gross"], []),
        ("SELECT COUNT(*) OVER () AS n FROM main.orders GROUP BY day", ["n"], []),
        ("SELECT COUNT(*) AS n FROM main.orders GROUP BY day UNION ALL SELECT 1", ["n"], []),
        ("SELECT COUNT(*) AS n FROM main.orders GROUP BY ROLLUP(day)", ["n"], []),
        ("SELECT COUNT(*) AS n FROM main.orders GROUP BY GROUPING SETS ((day), ())", ["n"], []),
        ("SELECT DISTINCT COUNT(*) AS n FROM main.orders GROUP BY day", ["n"], []),
        ("SELECT COUNT(*) AS n FROM main.orders o JOIN lines l ON o.order_id = l.order_id GROUP BY o.day", ["n"], []),
        ("SELECT COUNT(*) AS n FROM main.orders GROUP BY UNNEST(tags)", ["n"], []),
        ("SELECT COUNT(*) AS n, UNNEST(tags) FROM main.orders GROUP BY tags", ["n", "unnest(tags)"], []),
        ("SELECT COUNT(*) AS n FROM main.orders GROUP BY tags ORDER BY UNNEST(tags)", ["n"], []),
        ("SELECT COUNT(*) AS n FROM main.orders AS o(day) GROUP BY day", ["n"], []),
        (
            "WITH paid AS (SELECT id FROM main.orders o JOIN lines l ON o.id = l.order_id) "
            "SELECT COUNT(*) AS n FROM paid GROUP BY id",
            ["n"],
            [],
        ),
        ("WITH paid AS (SELECT DISTINCT id FROM main.orders) SELECT COUNT(*) AS n FROM paid GROUP BY id", ["n"], []),
        (
            "WITH paid AS (SELECT id, UNNEST(tags) AS tag FROM main.orders) SELECT COUNT(*) AS n FROM paid GROUP BY id",
            ["n"],
            [],
        ),
        (
            "WITH paid AS (SELECT id FROM main.orders), copied AS (SELECT id FROM paid) "
            "SELECT COUNT(*) AS n FROM copied GROUP BY id",
            ["n"],
            [],
        ),
        (
            "WITH RECURSIVE paid AS (SELECT id FROM main.orders) SELECT COUNT(*) AS n FROM paid GROUP BY id",
            ["n"],
            [],
        ),
        ("SELECT day AS n, COUNT(*) AS n FROM main.orders GROUP BY day", ["n", "n"], []),
        ("SELECT COUNT(*) AS n FROM main.orders GROUP BY day; SELECT 1", ["n"], []),
        ("not SQL", ["n"], []),
    ],
)
def test_summable_columns_follow_sql_provenance(sql: str, columns: list[str], expected: list[str]) -> None:
    assert plan_result_totals(sql, "duckdb", columns).columns == expected


@pytest.mark.parametrize(
    ("source", "default_catalog", "expected"),
    [
        ("main.orders", "shop", ["paid"]),
        ("shop.main.orders", "other", ["paid"]),
        ("other.main.orders", "shop", []),
        ("main.orders", "other", []),
        ("orders", "shop", []),
    ],
)
def test_sum_measures_only_apply_to_the_same_relation(source: str, default_catalog: str, expected: list[str]) -> None:
    plan = plan_result_totals(
        f"SELECT o.amount AS paid, order_id FROM {source} o LIMIT 100",
        "duckdb",
        ["paid", "order_id"],
        sum_measures={("shop", "main", "orders"): {"amount"}},
        default_catalog=default_catalog,
    )
    assert plan.columns == expected


@pytest.mark.parametrize(
    ("projection", "expected"),
    [
        ("o.amount AS net, o.id AS amount", ["net"]),
        ("o.id AS net, o.amount AS net, o.id AS amount", []),
    ],
)
def test_cte_only_exposes_unambiguous_measures_from_its_source(projection: str, expected: list[str]) -> None:
    plan = plan_result_totals(
        f"WITH paid AS (SELECT {projection} FROM main.orders o) SELECT net, amount FROM paid LIMIT 100",
        "duckdb",
        ["net", "amount"],
        sum_measures={("shop", "main", "orders"): {"amount"}},
        default_catalog="shop",
    )
    assert plan.columns == expected


@pytest.mark.parametrize(
    ("original", "replacement", "expected"),
    [
        ("LEFT JOIN", "INNER JOIN", ["n"]),
        ("LEFT JOIN", "FULL JOIN", []),
        ("CAST(o.id AS BIGINT) = l.k", "o.id = l.k", []),
        ("CAST(o.id AS BIGINT) = l.k", "CAST(o.id AS DOUBLE) = l.k", []),
        ("CAST(o.id AS BIGINT) = l.k", "CAST(o.id AS BIGINT) = l.line_count", []),
        ("CAST(o.id AS BIGINT) = l.k", "CAST(o.id AS BIGINT) = l.k OR l.k = 0", []),
        ("GROUP BY CAST(li.order_id AS BIGINT)", "GROUP BY CAST(li.order_id AS BIGINT), li.sku", []),
        ("GROUP BY CAST(li.order_id AS BIGINT)", "GROUP BY ROLLUP(CAST(li.order_id AS BIGINT))", []),
        ("COUNT(*) AS line_count", "UNNEST([1, 2]) AS line_count", []),
        ("COUNT(*) AS line_count", 'COUNT(*) AS "K"', []),
    ],
)
def test_join_totals_require_at_most_one_right_row_per_left_row(
    original: str, replacement: str, expected: list[str]
) -> None:
    sql = (
        "SELECT COUNT(*) AS n FROM main.orders o LEFT JOIN "
        "(SELECT CAST(li.order_id AS BIGINT) AS k, COUNT(*) AS line_count FROM main.lines li "
        "GROUP BY CAST(li.order_id AS BIGINT)) l ON CAST(o.id AS BIGINT) = l.k GROUP BY o.id LIMIT 100"
    )
    plan = plan_result_totals(sql.replace(original, replacement), "duckdb", ["n"])
    assert plan.columns == expected
    assert (plan.sql_without_outer_limit is not None) == bool(expected)


@pytest.mark.parametrize(
    ("prefix", "limit", "suffix", "columns"),
    [
        (
            "SELECT COUNT(*) AS n FROM main.orders WHERE region = $1 GROUP BY day ORDER BY n DESC\n",
            "limit 100",
            ";",
            ["n"],
        ),
        (
            "SELECT COUNT(*) AS n FROM main.orders WHERE note = 'Québec LIMIT 200' "
            "AND id IN (SELECT id FROM main.eligible LIMIT 5) GROUP BY day ",
            "LIMIT 100",
            " /* preserve this */",
            ["n"],
        ),
        (
            "SELECT region, COUNT(*) AS n FROM main.orders WHERE amount > 0 GROUP BY region HAVING COUNT(*) > 10 ",
            "LIMIT\n100",
            "",
            ["region", "n"],
        ),
        (
            "WITH paid AS (SELECT id FROM main.orders WHERE id IN (SELECT id FROM main.eligible LIMIT 5)) "
            "SELECT COUNT(*) AS n FROM paid GROUP BY id ",
            "LIMIT 100",
            "",
            ["n"],
        ),
    ],
)
def test_removes_only_the_outer_limit(prefix: str, limit: str, suffix: str, columns: list[str]) -> None:
    plan = plan_result_totals(prefix + limit + suffix, "postgres", columns)
    assert plan.sql_without_outer_limit == prefix + suffix


@pytest.mark.parametrize(("dialect", "quote"), [("postgres", '"'), ("bigquery", "`")])
def test_summary_wraps_original_sql_with_dialect_quoted_result_keys(dialect: str, quote: str) -> None:
    alias = f"{quote}Order count{quote}"
    prefix = (
        f"SELECT COUNT(*) AS {alias} FROM main.orders WHERE id IN (SELECT id FROM main.eligible LIMIT 5) GROUP BY day "
    )
    plan = plan_result_totals(f"{prefix}LIMIT 100 -- keep this comment", dialect, ["Order count"])

    assert build_result_totals_sql(plan, dialect) == (
        f"SELECT COUNT(*) AS nao_total_count, SUM(nao_totals_source.{alias}) AS nao_total_0\n"
        f"FROM (\n{prefix} -- keep this comment\n) AS nao_totals_source"
    )


def test_only_returned_rows_can_be_totaled_if_the_output_name_is_not_addressable() -> None:
    plan = plan_result_totals("SELECT COUNT(*) FROM main.orders GROUP BY day LIMIT 100", "duckdb", ["count_star()"])
    assert plan.columns == ["count_star()"]
    assert plan.sql_without_outer_limit is None


@pytest.mark.parametrize(
    ("limit", "database_type"),
    [
        ("", "duckdb"),
        ("LIMIT 100 OFFSET 5", "duckdb"),
        ("LIMIT 5, 100", "mysql"),
        ("LIMIT 1 + 99", "duckdb"),
        ("LIMIT $1", "postgres"),
        ("FETCH FIRST 100 ROWS ONLY", "postgres"),
        ("LIMIT 100; SELECT 1", "duckdb"),
    ],
)
def test_leaves_all_matching_totals_unavailable_for_unsupported_limits(limit: str, database_type: str) -> None:
    sql = (
        f"SELECT COUNT(*) AS n FROM main.orders WHERE id IN (SELECT id FROM main.eligible LIMIT 5) GROUP BY day {limit}"
    )
    assert plan_result_totals(sql, database_type, ["n"]).sql_without_outer_limit is None
