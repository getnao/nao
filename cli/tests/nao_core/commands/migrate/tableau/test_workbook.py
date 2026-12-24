from io import BytesIO
from pathlib import Path
from typing import cast
from zipfile import ZipFile

import pytest

from nao_core.commands.migrate.tableau.workbook import (
    chart_orientation,
    parse_field_reference,
    parse_workbook,
    select_dashboards,
    source_chart_type,
    unhide_worksheets,
)

FIXTURES = Path(__file__).parent / "fixtures"


def test_parse_workbook_reads_dashboard_layout_and_visualizations() -> None:
    workbook = parse_workbook(FIXTURES / "dashboard.twb")

    assert workbook["worksheets"] == ["Sales Trend", "Sales by Region"]
    assert workbook["hidden_worksheets"] == []
    assert workbook["skipped_worksheets"] == []
    assert workbook["warnings"] == []
    assert workbook["dashboards"] == [
        {
            "name": "Overview",
            "width": 1200,
            "height": 800,
            "background_color": "#ffffff",
            "worksheets": ["Sales Trend", "Sales by Region"],
            "layout_rows": [["Sales Trend", "Sales by Region"]],
            "zones": [
                {
                    "id": "1",
                    "type": "layout-flow",
                    "x": 0,
                    "y": 0,
                    "width": 1200,
                    "height": 800,
                    "flow_direction": "horizontal",
                },
                {
                    "id": "2",
                    "parent_id": "1",
                    "type": "worksheet",
                    "name": "Sales Trend",
                    "worksheet": "Sales Trend",
                    "x": 0,
                    "y": 0,
                    "width": 500,
                    "height": 800,
                },
                {
                    "id": "3",
                    "parent_id": "1",
                    "type": "worksheet",
                    "name": "Sales by Region",
                    "worksheet": "Sales by Region",
                    "x": 500,
                    "y": 0,
                    "width": 700,
                    "height": 800,
                },
                {
                    "id": "4",
                    "type": "filter",
                    "name": "Sales Trend",
                    "x": 0,
                    "y": 0,
                    "width": 200,
                    "height": 100,
                },
            ],
            "controls": [
                {
                    "type": "filter",
                    "field": "[sales].[none:Region:nk]",
                    "worksheet": "Sales Trend",
                }
            ],
        }
    ]

    visualizations = {
        visualization["worksheet"]: visualization
        for visualization in cast(list[dict[str, object]], workbook["worksheet_visualizations"])
    }
    assert visualizations["Sales Trend"]["source_chart_type"] == "line"
    assert visualizations["Sales by Region"]["source_chart_type"] == "bar"
    assert visualizations["Sales by Region"]["orientation"] == "vertical"


@pytest.mark.parametrize(
    ("zone_type", "display_mode", "selection_mode"),
    [
        ("filter", "list", "single"),
        ("filter", "dropdown", "single"),
        ("filter", "checklist", "multiple"),
        ("filter", "checkdropdown", "multiple"),
        ("filter", "typeinlist", None),
        ("paramctrl", "compact", "single"),
    ],
)
def test_parse_workbook_extracts_control_display_mode(
    zone_type: str,
    display_mode: str,
    selection_mode: str | None,
) -> None:
    workbook = parse_workbook(
        f"""
        <workbook>
          <dashboards>
            <dashboard name="Overview">
              <zones>
                <zone type-v2="{zone_type}" mode="{display_mode}" param="[sales].[none:Region:nk]" />
              </zones>
            </dashboard>
          </dashboards>
        </workbook>
        """.encode()
    )

    dashboard = cast(list[dict[str, object]], workbook["dashboards"])[0]
    control = cast(list[dict[str, object]], dashboard["controls"])[0]
    assert control["display_mode"] == display_mode
    assert control.get("selection_mode") == selection_mode


def test_parse_workbook_identifies_hidden_worksheet_windows() -> None:
    workbook = parse_workbook(
        b"""
        <workbook>
          <worksheets>
            <worksheet name="Hidden" />
            <worksheet name="Visible" />
          </worksheets>
          <windows>
            <window class="worksheet" name="Hidden" hidden="true" />
            <window class="worksheet" name="Visible" />
            <window class="dashboard" name="Dashboard" hidden="true" />
            <window class="worksheet" name="Unknown" hidden="true" />
          </windows>
        </workbook>
        """
    )

    assert workbook["hidden_worksheets"] == ["Hidden"]


def test_parse_workbook_extracts_calculated_fields_and_custom_sql() -> None:
    workbook = parse_workbook(
        b"""
        <workbook>
          <datasources>
            <datasource name="sales" caption="Sales Warehouse">
              <connection server="secret.example.com" username="secret-user">
                <relation name="Orders Query" type="text"><![CDATA[SELECT *
FROM orders
WHERE amount < 100 AND status = 'A & B']]></relation>
              </connection>
              <column
                name="[Calculation_1]"
                caption="Profit Status"
              >
                <calculation
                  class="tableau"
                  formula="IF [Profit] &lt; 0 THEN &quot;Loss &amp; Risk&quot; END"
                />
              </column>
              <column
                name="[Parameters].[Top N]"
                caption="Top N"
                datatype="integer"
                param-domain-type="list"
                value="10"
              >
                <calculation class="tableau" formula="10" />
              </column>
            </datasource>
          </datasources>
          <worksheets>
            <worksheet name="Sales">
              <datasource-dependencies datasource="sales">
                <column name="[Calculation_1]" datatype="string" role="dimension">
                  <calculation
                    class="tableau"
                    formula="IF [Profit] &lt; 0 THEN &quot;Loss &amp; Risk&quot; END"
                  />
                </column>
              </datasource-dependencies>
            </worksheet>
          </worksheets>
        </workbook>
        """
    )

    assert workbook["calculated_fields"] == [
        {
            "field": "[Calculation_1]",
            "caption": "Profit Status",
            "formula": 'IF [Profit] < 0 THEN "Loss & Risk" END',
            "data_type": "string",
            "role": "dimension",
            "data_source": "sales",
            "definition_locations": ["datasource", "worksheet: Sales"],
        }
    ]
    assert workbook["custom_sql"] == [
        {
            "data_source": "sales",
            "name": "Orders Query",
            "sql": "SELECT *\nFROM orders\nWHERE amount < 100 AND status = 'A & B'",
        }
    ]
    assert "secret.example.com" not in str(workbook["custom_sql"])
    assert "secret-user" not in str(workbook["custom_sql"])


def test_parse_workbook_preserves_conflicting_calculated_field_formulas() -> None:
    workbook = parse_workbook(
        b"""
        <workbook>
          <datasources>
            <datasource name="sales">
              <column name="[Calculation_1]" caption="Profit">
                <calculation class="tableau" formula="[Sales] - [Cost]" />
              </column>
            </datasource>
          </datasources>
          <worksheets>
            <worksheet name="Sales">
              <datasource-dependencies datasource="sales">
                <column name="[Calculation_1]">
                  <calculation class="tableau" formula="[Sales]" />
                </column>
              </datasource-dependencies>
            </worksheet>
          </worksheets>
        </workbook>
        """
    )

    calculated_fields = cast(list[dict[str, object]], workbook["calculated_fields"])
    assert [field["formula"] for field in calculated_fields] == [
        "[Sales] - [Cost]",
        "[Sales]",
    ]
    assert [field["definition_locations"] for field in calculated_fields] == [
        ["datasource"],
        ["worksheet: Sales"],
    ]
    warnings = cast(list[str], workbook["warnings"])
    assert warnings[-1] == (
        "Calculated field [Calculation_1] in data source sales has 2 conflicting formulas; "
        "all definitions were preserved."
    )


def test_unhide_worksheets_rewrites_packaged_definition_and_preserves_extract() -> None:
    package = BytesIO()
    with ZipFile(package, "w") as archive:
        archive.writestr(
            "workbook.twb",
            """
            <workbook>
              <worksheets>
                <worksheet name="Export Me" />
                <worksheet name="Keep Hidden" />
              </worksheets>
              <windows>
                <window class="worksheet" name="Export Me" hidden="true" />
                <window class="worksheet" name="Keep Hidden" hidden="true" />
              </windows>
            </workbook>
            """,
        )
        archive.writestr("Data/extract.hyper", b"extract-data")

    updated = unhide_worksheets(package.getvalue(), ["Export Me"])

    assert parse_workbook(updated)["hidden_worksheets"] == ["Keep Hidden"]
    with ZipFile(BytesIO(updated)) as archive:
        assert archive.read("Data/extract.hyper") == b"extract-data"


def test_select_dashboards_prefers_an_exact_name() -> None:
    dashboards: list[dict[str, object]] = [{"name": "North-Sales"}, {"name": "NorthSales"}]

    assert select_dashboards(dashboards, "North-Sales") == [{"name": "North-Sales"}]


def test_select_dashboards_rejects_ambiguous_normalized_names() -> None:
    dashboards: list[dict[str, object]] = [{"name": "North-Sales"}, {"name": "NorthSales"}]

    with pytest.raises(
        ValueError,
        match='Dashboard name "north sales" is ambiguous. Matching dashboards: North-Sales, NorthSales.',
    ):
        select_dashboards(dashboards, "north sales")


@pytest.mark.parametrize(
    ("mark_types", "rows", "columns", "encodings", "expected"),
    [
        (["Line"], [], [], [], "line"),
        (["Bar"], [{"field": "[sales].[sum:Sales:qk]", "aggregation": "sum"}], [], [], "bar"),
        (
            ["Circle"],
            [{"field": "[sales].[sum:Sales:qk]"}],
            [{"field": "[sales].[avg:Discount:qk]"}],
            [],
            "scatter",
        ),
        (["Map"], [], [], [], "map"),
        (["Text"], [], [], [{"channel": "text"}], "table"),
    ],
)
def test_source_chart_type(
    mark_types: list[str],
    rows: list[dict[str, object]],
    columns: list[dict[str, object]],
    encodings: list[dict[str, object]],
    expected: str,
) -> None:
    assert source_chart_type(mark_types, rows, columns, encodings) == expected


def test_outer_aggregate_is_preserved_for_chart_orientation() -> None:
    measure = parse_field_reference("SUM([sales].[Revenue])")

    assert measure["aggregation"] == "SUM"
    assert chart_orientation(["bar"], [], [measure]) == "horizontal"


def test_colon_encoded_aggregate_is_preserved() -> None:
    assert parse_field_reference("[sales].[sum:Revenue:qk]")["aggregation"] == "sum"
