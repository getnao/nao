from typing import cast

import pytest

from nao_core.commands.migrate.tableau.filters import (
    control_identifier,
    extract_worksheet_mappings,
    parse_filters,
)

WORKBOOK = b"""
<workbook>
  <worksheets>
    <worksheet name="Sales by product">
      <table>
        <view>
          <filter class="categorical" column="[sales].[none:Region:nk]">
            <groupfilter function="member" member="&quot;East&quot;" />
          </filter>
        </view>
      </table>
    </worksheet>
    <worksheet name="Profit by month">
      <table>
        <view>
          <filter class="categorical" column="[sales].[none:Region:nk]">
            <groupfilter function="member" member="&quot;West&quot;" />
          </filter>
        </view>
      </table>
    </worksheet>
  </worksheets>
  <dashboards>
    <dashboard name="Overview">
      <zones>
        <zone type-v2="worksheet" name="Sales by product" />
        <zone type-v2="worksheet" name="Profit by month" />
        <zone type-v2="filter" name="Sales by product" param="[sales].[none:Region:nk]" />
      </zones>
    </dashboard>
  </dashboards>
</workbook>
"""


def test_parse_filters_builds_effective_worksheet_mappings() -> None:
    interactions = parse_filters(WORKBOOK)
    controls = cast(list[dict[str, object]], interactions["controls"])
    mappings = cast(list[dict[str, object]], interactions["worksheet_mappings"])
    region_id = control_identifier("filter", "Overview", "[sales].[none:Region:nk]")

    assert controls == [
        {
            "id": region_id,
            "type": "filter",
            "dashboard": "Overview",
            "caption": "Region",
            "field": "[sales].[none:Region:nk]",
            "source_worksheet": "Sales by product",
            "mode": "include",
            "values": ["East", "West"],
            "target_worksheets": ["Sales by product", "Profit by month"],
            "mappings": [
                {
                    "worksheet": "Sales by product",
                    "source_field": "[sales].[none:Region:nk]",
                    "data_source": "sales",
                    "mode": "include",
                    "context": False,
                },
                {
                    "worksheet": "Profit by month",
                    "source_field": "[sales].[none:Region:nk]",
                    "data_source": "sales",
                    "mode": "include",
                    "context": False,
                },
            ],
        }
    ]
    assert [mapping["effective_filter_ids"] for mapping in mappings] == [
        [region_id],
        [region_id],
    ]


@pytest.mark.parametrize(
    ("display_mode", "selection_mode"),
    [
        ("list", "single"),
        ("dropdown", "single"),
        ("checkdropdown", "multiple"),
        ("typeinlist", None),
    ],
)
def test_parse_filters_propagates_control_display_mode(
    display_mode: str,
    selection_mode: str | None,
) -> None:
    workbook = WORKBOOK.replace(
        b'type-v2="filter"',
        f'type-v2="filter" mode="{display_mode}"'.encode(),
    )
    controls = cast(list[dict[str, object]], parse_filters(workbook)["controls"])

    assert controls[0]["display_mode"] == display_mode
    assert controls[0].get("selection_mode") == selection_mode


def test_parse_filters_preserves_filters_without_visible_controls() -> None:
    interactions = parse_filters(
        b"""
        <workbook>
          <worksheets>
            <worksheet name="Hidden filters">
              <filter class="categorical" column="[sales].[none:Region:nk]" context="true">
                <groupfilter function="member" member="&quot;East&quot;" />
              </filter>
              <filter class="quantitative" column="[sales].[sum:Revenue:qk]">
                <groupfilter function="range" level="[sales].[sum:Revenue:qk]" />
              </filter>
            </worksheet>
          </worksheets>
        </workbook>
        """
    )

    filters = cast(list[dict[str, object]], interactions["filters"])
    assert "<filter" in str(filters[0]["raw_expression"])
    assert filters[0] | {"raw_expression": None} == {
        "worksheet": "Hidden filters",
        "field": "[sales].[none:Region:nk]",
        "caption": "Region",
        "data_source": "sales",
        "filter_type": "categorical",
        "context": True,
        "mode": "include",
        "values": ["East"],
        "target_worksheets": ["Hidden filters"],
        "raw_expression": None,
    }
    assert "<filter" in str(filters[1]["raw_expression"])
    assert filters[1] | {"raw_expression": None} == {
        "worksheet": "Hidden filters",
        "field": "[sales].[sum:Revenue:qk]",
        "caption": "Revenue",
        "data_source": "sales",
        "filter_type": "quantitative",
        "context": False,
        "target_worksheets": ["Hidden filters"],
        "raw_expression": None,
    }
    assert interactions["controls"] == []
    assert interactions["warnings"] == [
        'Hidden filters filter [sales].[sum:Revenue:qk] uses unsupported type "quantitative"; '
        "it was preserved as raw metadata."
    ]


@pytest.mark.parametrize(
    ("outer_function", "enumeration_attribute", "expected_all_rollup"),
    [
        ("union", 'user:ui-enumeration="all"', True),
        ("except", "", False),
    ],
)
def test_parse_filters_detects_all_rollup_members(
    outer_function: str,
    enumeration_attribute: str,
    expected_all_rollup: bool,
) -> None:
    interactions = parse_filters(
        f"""
        <workbook xmlns:user="http://www.tableausoftware.com/xml/user">
          <worksheets>
            <worksheet name="Sales">
              <filter class="categorical" column="[sales].[none:Region:nk]">
                <groupfilter function="{outer_function}">
                  <groupfilter
                    function="level-members"
                    level="[none:Region:nk]"
                    {enumeration_attribute}
                  />
                  <groupfilter
                    function="member"
                    level="[none:Region:nk]"
                    member="&quot;East&quot;"
                  />
                </groupfilter>
              </filter>
            </worksheet>
          </worksheets>
          <dashboards>
            <dashboard name="Overview">
              <zones>
                <zone type-v2="worksheet" name="Sales" />
                <zone type-v2="filter" name="Sales" param="[sales].[none:Region:nk]" />
              </zones>
            </dashboard>
          </dashboards>
        </workbook>
        """.encode()
    )

    filters = cast(list[dict[str, object]], interactions["filters"])
    controls = cast(list[dict[str, object]], interactions["controls"])
    assert filters[0].get("has_all_rollup", False) is expected_all_rollup
    assert controls[0]["values"] == ["East"]
    expected_warnings = (
        ["Overview filter control [sales].[none:Region:nk] includes an All rollup member alongside explicit values."]
        if expected_all_rollup
        else []
    )
    assert interactions["warnings"] == expected_warnings


def test_parse_filters_warns_when_all_rollup_and_members_are_on_different_worksheets() -> None:
    interactions = parse_filters(
        b"""
        <workbook xmlns:user="http://www.tableausoftware.com/xml/user">
          <worksheets>
            <worksheet name="Sales">
              <filter class="categorical" column="[sales].[none:Region:nk]">
                <groupfilter
                  function="level-members"
                  level="[none:Region:nk]"
                  user:ui-enumeration="all"
                />
              </filter>
            </worksheet>
            <worksheet name="Returns">
              <filter class="categorical" column="[sales].[none:Region:nk]">
                <groupfilter
                  function="member"
                  level="[none:Region:nk]"
                  member="&quot;West&quot;"
                />
              </filter>
            </worksheet>
          </worksheets>
          <dashboards>
            <dashboard name="Overview">
              <zones>
                <zone type-v2="worksheet" name="Sales" />
                <zone type-v2="worksheet" name="Returns" />
                <zone type-v2="filter" name="Sales" param="[sales].[none:Region:nk]" />
              </zones>
            </dashboard>
          </dashboards>
        </workbook>
        """
    )

    controls = cast(list[dict[str, object]], interactions["controls"])
    assert controls[0]["values"] == ["West"]
    assert interactions["warnings"] == [
        "Overview filter control [sales].[none:Region:nk] includes an All rollup member alongside explicit values."
    ]


def test_parse_filters_rejects_an_unknown_dashboard() -> None:
    with pytest.raises(ValueError, match='No dashboard named "Missing"'):
        parse_filters(WORKBOOK, "Missing")


def test_parse_filters_keeps_same_caption_controls_from_different_data_sources() -> None:
    workbook = b"""
    <workbook>
      <worksheets>
        <worksheet name="Sales">
          <filter class="categorical" column="[sales].[none:Region:nk]">
            <groupfilter function="member" member="&quot;East&quot;" />
          </filter>
        </worksheet>
        <worksheet name="Returns">
          <filter class="categorical" column="[returns].[none:Region:nk]">
            <groupfilter function="member" member="&quot;West&quot;" />
          </filter>
        </worksheet>
      </worksheets>
      <dashboards>
        <dashboard name="Overview">
          <zones>
            <zone type-v2="worksheet" name="Sales" />
            <zone type-v2="worksheet" name="Returns" />
            <zone type-v2="filter" name="Sales" param="[sales].[none:Region:nk]" />
            <zone type-v2="filter" name="Returns" param="[returns].[none:Region:nk]" />
          </zones>
        </dashboard>
      </dashboards>
    </workbook>
    """

    controls = cast(list[dict[str, object]], parse_filters(workbook)["controls"])

    assert [control["id"] for control in controls] == [
        control_identifier("filter", "Overview", "[sales].[none:Region:nk]"),
        control_identifier("filter", "Overview", "[returns].[none:Region:nk]"),
    ]


def test_parse_filters_keeps_fields_with_distinct_separators() -> None:
    fields = [
        "[sales].[none:North Sales:nk]",
        "[sales].[none:North-Sales:nk]",
        "[sales].[none:North_Sales:nk]",
    ]
    filters = "\n".join(
        f"""
        <filter class="categorical" column="{field}">
          <groupfilter function="member" member="&quot;Value {index}&quot;" />
        </filter>
        """
        for index, field in enumerate(fields)
    )
    controls = "\n".join(f'<zone type-v2="filter" name="Sales" param="{field}" />' for field in fields)
    workbook = f"""
    <workbook>
      <worksheets>
        <worksheet name="Sales">{filters}</worksheet>
      </worksheets>
      <dashboards>
        <dashboard name="Overview">
          <zones>
            <zone type-v2="worksheet" name="Sales" />
            {controls}
          </zones>
        </dashboard>
      </dashboards>
    </workbook>
    """.encode()

    interactions = parse_filters(workbook)
    parsed_controls = cast(list[dict[str, object]], interactions["controls"])
    mappings = cast(list[dict[str, object]], interactions["worksheet_mappings"])

    assert [control["field"] for control in parsed_controls] == fields
    assert len({str(control["id"]) for control in parsed_controls}) == 3
    assert [
        cast(list[dict[str, object]], control["mappings"])[0]["source_field"] for control in parsed_controls
    ] == fields
    assert mappings[0]["effective_filter_ids"] == [control["id"] for control in parsed_controls]


def test_parse_filters_extracts_parameter_defaults_and_domains() -> None:
    workbook = b"""
    <workbook>
      <datasources>
        <datasource name="Parameters">
          <column
            name="[Parameters].[Top N]"
            caption="Top N"
            datatype="integer"
            param-domain-type="list"
          >
            <calculation class="tableau" formula="10" />
            <members>
              <member value="5" />
              <member value="10" />
              <member value="20" />
            </members>
          </column>
          <column
            name="[Parameters].[Threshold]"
            caption="Threshold"
            datatype="integer"
            param-domain-type="range"
            value="25"
          >
            <calculation class="tableau" formula="25" />
            <range min="0" max="100" granularity="5" period-type="numbers" />
          </column>
        </datasource>
      </datasources>
      <worksheets>
        <worksheet name="Overview">
          <column-instance column="[Parameters].[Top N]" />
          <column-instance column="[Parameters].[Threshold]" />
        </worksheet>
      </worksheets>
    </workbook>
    """

    assert parse_filters(workbook)["parameters"] == [
        {
            "field": "[Parameters].[Top N]",
            "caption": "Top N",
            "data_type": "integer",
            "domain_type": "list",
            "current_value": "10",
            "default_value": "10",
            "allowed_values": ["5", "10", "20"],
            "target_worksheets": ["Overview"],
        },
        {
            "field": "[Parameters].[Threshold]",
            "caption": "Threshold",
            "data_type": "integer",
            "domain_type": "range",
            "current_value": "25",
            "default_value": "25",
            "allowed_values": [],
            "allowed_range": {
                "minimum": "0",
                "maximum": "100",
                "step_size": "5",
                "period_type": "numbers",
            },
            "target_worksheets": ["Overview"],
        },
    ]


def test_control_identifier_includes_control_type() -> None:
    filter_id = control_identifier("filter", "123 Overview", "[sales].[none:Region:nk]")
    parameter_id = control_identifier("parameter", "123 Overview", "[sales].[none:Region:nk]")

    assert filter_id.startswith("filter_123_overview_sales_region_")
    assert parameter_id.startswith("parameter_123_overview_sales_region_")
    assert filter_id != parameter_id


def test_worksheet_mappings_include_all_control_types() -> None:
    mappings = extract_worksheet_mappings(
        [
            {
                "id": "filter_overview_sales_region",
                "type": "filter",
                "dashboard": "Overview",
                "mappings": [{"worksheet": "Sales", "source_field": "[sales].[none:Region:nk]"}],
            },
            {
                "id": "parameter_overview_sales_date",
                "type": "parameter",
                "dashboard": "Overview",
                "mappings": [{"worksheet": "Sales", "source_field": "[sales].[Parameters].[Date]"}],
            },
        ]
    )

    assert mappings == [
        {
            "dashboard": "Overview",
            "worksheet": "Sales",
            "effective_filter_ids": ["filter_overview_sales_region"],
            "control_mappings": [
                {
                    "control_id": "filter_overview_sales_region",
                    "type": "filter",
                    "worksheet": "Sales",
                    "source_field": "[sales].[none:Region:nk]",
                },
                {
                    "control_id": "parameter_overview_sales_date",
                    "type": "parameter",
                    "worksheet": "Sales",
                    "source_field": "[sales].[Parameters].[Date]",
                },
            ],
        }
    ]
