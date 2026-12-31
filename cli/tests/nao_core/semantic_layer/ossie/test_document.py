from __future__ import annotations

from pathlib import Path

import pytest

from nao_core.semantic_layer.metricflow import SemanticLayerError
from nao_core.semantic_layer.ossie.document import Expression, read_document

SNOWFLAKE_EXPORT = """
version: 0.1.1
semantic_model:
- name: TPCH_SALES
  datasets:
  - name: ORDERS
    source: DEMO.PUBLIC.ORDERS
    primary_key: [O_ORDERKEY]
    fields:
    - name: O_ORDERDATE
      expression: { dialects: [{ dialect: SNOWFLAKE, expression: o_orderdate }] }
      dimension: { is_time: true }
      custom_extensions: [{ vendor_name: SNOWFLAKE, data: '{"access_modifier":"public_access"}' }]
  metrics:
  - name: ORDER_COUNT
    expression: { dialects: [{ dialect: SNOWFLAKE, expression: COUNT(orders.o_orderkey) }] }
"""


def _write(folder: Path, content: str) -> Path:
    path = folder / "model.yaml"
    path.write_text(content)
    return path


def test_reads_a_snowflake_export(tmp_path: Path) -> None:
    document = read_document(_write(tmp_path, SNOWFLAKE_EXPORT))

    fields = [field for dataset in document.datasets for field in dataset.fields or ()]
    assert document.name == "TPCH_SALES"
    assert [(field.name, field.is_date) for field in fields] == [("O_ORDERDATE", True)]
    assert [entry.expression for metric in document.metrics or () for entry in metric.expression.dialects] == [
        "COUNT(orders.o_orderkey)"
    ]


@pytest.mark.parametrize(
    ("key", "expected"),
    [("dialects", "SUM(a)"), ("nonportable_dialects", None)],
)
def test_a_dialect_entry_held_the_portable_form_until_0_3(tmp_path: Path, key: str, expected: str | None) -> None:
    path = _write(
        tmp_path,
        "{version: 0.2.0.dev0, name: m, datasets: [{name: d, source: t}], metrics: [{name: x, expression: {"
        f"{key}: [{{dialect: OSSIE_SQL_2026, expression: SUM(a)}}]}}}}]}}",
    )

    expressions = [metric.expression for metric in read_document(path).metrics or ()]

    assert expressions == [Expression(sql=expected)]


@pytest.mark.parametrize(
    ("content", "message"),
    [
        ("version: 0.3.0.dev0\nname: [", "Could not parse"),
        ("- a\n- b", "does not hold a semantic model"),
        ("{version: 0.9.0, name: m, datasets: [{name: d, source: t}]}", "nao reads versions"),
        ("{version: 0.1.1, semantic_model: [{name: a}, {name: b}]}", "found 2"),
        ("{version: 0.3.0.dev0, name: m, datasets: [{name: d}]}", "datasets.0.source"),
    ],
)
def test_rejects_files_it_cannot_read(tmp_path: Path, content: str, message: str) -> None:
    with pytest.raises(SemanticLayerError, match=message):
        read_document(_write(tmp_path, content))
