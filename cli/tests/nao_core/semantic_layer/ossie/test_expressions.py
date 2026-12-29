from __future__ import annotations

import pytest

from nao_core.semantic_layer.ossie.document import DialectExpression, Expression
from nao_core.semantic_layer.ossie.expressions import OSSIE_DIALECTS, UnsupportedOssie, translate


def _translate(sql: str, dialect: str) -> str:
    return translate(Expression(sql=sql), dialect).sql(dialect=dialect)


@pytest.mark.parametrize(
    ("sql", "dialect", "expected"),
    [
        ("SUM(a) / COUNT(b)", "postgres", "CAST(SUM(a) AS DOUBLE PRECISION) / COUNT(b)"),
        ("SUM(a) / COUNT(b)", "snowflake", "SUM(a) / COUNT(b)"),
        (
            "ROUND(AVG(a), 2)",
            "redshift",
            "ROUND(AVG(CAST(a AS DOUBLE PRECISION)), 2)",
        ),
        ("AVG(a)", "trino", "AVG(CAST(a AS DOUBLE))"),
        ("ROUND(a, 2)", "postgres", "ROUND(CAST(a AS DECIMAL), 2)"),
        ("CONCAT(a, ' ', b)", "postgres", "(a || ' ' || b)"),
        ("DATE_PART('month', a)", "bigquery", "EXTRACT(MONTH FROM a)"),
        ("DATE_TRUNC('week', a)", "bigquery", "DATE_TRUNC(CAST(a AS DATE), ISOWEEK)"),
        ("MEDIAN(a)", "postgres", "PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY a)"),
        ("DATEDIFF(day, a, b)", "snowflake", "DATEDIFF(DAY, a, b)"),
    ],
)
def test_translates_the_portable_language(sql: str, dialect: str, expected: str) -> None:
    assert _translate(sql, dialect) == expected


@pytest.mark.parametrize(
    ("sql", "dialect", "reason"),
    [
        ("DATEDIFF(day, a, b)", "trino", "DATEDIFF"),
        ("GREATEST(a, b)", "postgres", "GREATEST"),
        ("EXTRACT(DAYOFWEEK FROM a)", "duckdb", "DAYOFWEEK"),
        ("MEDIAN(a)", "bigquery", "MEDIAN"),
        ("CAST(a AS DECIMAL)", "duckdb", "DECIMAL"),
        ("MY_FUNCTION(a)", "duckdb", "MY_FUNCTION"),
        ("(SELECT MAX(a) FROM b)", "snowflake", "subquery"),
        ("a FROM b", "snowflake", "not a single SQL expression"),
        ("SUM(", "snowflake", "not SQL"),
    ],
)
def test_refuses_what_could_return_another_value(sql: str, dialect: str, reason: str) -> None:
    with pytest.raises(UnsupportedOssie, match=reason):
        _translate(sql, dialect)


def test_prefers_the_expression_written_for_the_warehouse() -> None:
    expression = Expression(
        sql="COALESCE(a, 0)",
        dialects=(DialectExpression(dialect="DATABRICKS", expression="try_divide(a, b)"),),
    )

    assert translate(expression, "databricks").sql(dialect="databricks").lower() == "try_divide(a, b)"
    assert translate(expression, "duckdb").sql(dialect="duckdb") == "COALESCE(a, 0)"


@pytest.mark.parametrize("dialect", sorted(set(OSSIE_DIALECTS.values())))
def test_common_metrics_translate_everywhere(dialect: str) -> None:
    sql = "SUM(CASE WHEN a = 'x' THEN b END) / NULLIF(COUNT(DISTINCT c), 0)"

    assert "COUNT(DISTINCT c)" in _translate(sql, dialect)
