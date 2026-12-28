"""Ask Power BI for the numbers behind each visual, so the migrated SQL can be checked against them."""

import csv
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from nao_core.commands.sync.providers.powerbi.client import PowerBIClient, PowerBIError

from .model import HierarchyColumns
from .report import DateTimeLiteral

# ponytail: one DAX query per visual, capped at ROW_LIMIT rows; a visual needing more is flagged as truncated.
ROW_LIMIT = 5000
# Small results go inline in the manifest, so an agent that can read the JSON but not the CSV can still validate.
INLINE_ROW_LIMIT = 50
DAX_AGGREGATIONS = {
    "Sum": "SUM",
    "Average": "AVERAGE",
    "DistinctCount": "DISTINCTCOUNT",
    "Min": "MIN",
    "Max": "MAX",
    "Count": "COUNTA",
    "Median": "MEDIAN",
    "StandardDeviation": "STDEV.P",
    "Variance": "VAR.P",
}
DAX_COMPARISONS = {"=": "=", "!=": "<>", ">": ">", ">=": ">=", "<": "<", "<=": "<="}
TEXT_MATCH_PREDICATES = {
    "contains": "CONTAINSSTRING({column}, {value})",
    "starts_with": "LEFT({column}, LEN({value})) = {value}",
    "ends_with": "RIGHT({column}, LEN({value})) = {value}",
}
# Power BI datetime literals are decoded to ISO text; this turns them back into DAX dates.
ISO_DATETIME = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})")
UNSAFE_FILENAME = re.compile(r"[^a-z0-9]+")


class UnsupportedFilter(ValueError):
    pass


@dataclass(frozen=True)
class VisualQuery:
    text: str
    unapplied_filters: list[str]


def export_visual_data(
    client: PowerBIClient,
    workspace_id: str,
    semantic_model_id: str,
    report: dict[str, Any],
    hierarchy_columns: HierarchyColumns,
    directory: Path,
) -> list[dict[str, Any]]:
    definitions = report_measure_definitions(report["extension_measures"])
    results = []
    for page in report["pages"]:
        slicers = [
            {"name": f"slicer {visual['name']}", "type": "Slicer", "conditions": visual["selection"]}
            for visual in page["visuals"]
            if visual["kind"] == "slicer"
        ]
        page_filters = report["filters"] + page["filters"] + slicers
        for visual in page["visuals"]:
            if visual["kind"] == "data" and not visual["hidden"]:
                filters = page_filters + visual["filters"]
                entry = {"page": page["name"], "visual": visual["name"], "success": False, "errors": []}
                results.append(entry)
                try:
                    query = build_query(visual, filters, hierarchy_columns, definitions)
                    entry.update(dax_query=query.text, unapplied_filters=query.unapplied_filters)
                    rows = client.execute_dax(workspace_id, semantic_model_id, query.text)
                    path = directory / f"{safe_filename(page['name'])}-{safe_filename(visual['name'])}.csv"
                    write_csv(path, rows[:ROW_LIMIT])
                except (ValueError, PowerBIError, OSError) as error:
                    entry["errors"].append(str(error))
                    continue
                entry.update(
                    success=True,
                    data_path=str(path),
                    row_count=min(len(rows), ROW_LIMIT),
                    truncated=len(rows) > ROW_LIMIT,
                    **reference_fingerprint(rows),
                )
    return results


def reference_fingerprint(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """The sum of every numeric column, plus the rows themselves when the result is small."""
    if len(rows) > ROW_LIMIT:
        return {}
    column_sums: dict[str, float] = {}
    for row in rows:
        for column, value in row.items():
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                column_sums[column] = column_sums.get(column, 0) + value
    fingerprint: dict[str, Any] = {"column_sums": {column: round(total, 6) for column, total in column_sums.items()}}
    if len(rows) <= INLINE_ROW_LIMIT:
        fingerprint["rows"] = rows
    return fingerprint


def build_query(
    visual: dict[str, Any],
    filters: list[dict[str, Any]],
    hierarchy_columns: HierarchyColumns,
    report_measures: str = "",
) -> VisualQuery:
    group_by: list[str] = []
    values: dict[str, str] = {}
    for fields in visual["fields"].values():
        for field in fields:
            if field["kind"] in ("column", "hierarchy_level"):
                group_by.append(column_reference(field, hierarchy_columns))
            elif field["kind"] in ("measure", "aggregation"):
                label, expression = value_label(field), value_expression(field)
                if values.get(label, expression) != expression:
                    label = f"{label} ({field['table']})"
                values[label] = expression
            else:
                raise ValueError(f"The visual uses a field nao cannot query: {field.get('raw')}")
    group_by = list(dict.fromkeys(group_by))
    if not group_by and not values:
        raise ValueError("The visual has no fields to query.")

    filter_tables, unapplied = [], []
    for item in filters:
        if not item["conditions"]:
            continue
        try:
            filter_tables.append(filter_table(item, hierarchy_columns))
        except ValueError as reason:
            unapplied.append(f"{item['type']} filter {item['name']}: {reason}")

    arguments = (
        group_by + filter_tables + [f"{dax_string(label)}, {expression}" for label, expression in values.items()]
    )
    order = f"\nORDER BY {', '.join(group_by)}" if group_by else ""
    body = ",\n    ".join(arguments)
    text = f"{report_measures}EVALUATE\nTOPN({ROW_LIMIT + 1}, SUMMARIZECOLUMNS(\n    {body}\n)){order}"
    return VisualQuery(text, unapplied)


def report_measure_definitions(measures: list[dict[str, Any]]) -> str:
    """Report-level measures exist only in the report, so the query defines them itself."""
    if not measures:
        return ""
    lines = [
        f"    MEASURE {table_reference(m['table'])}[{escape_name(m['name'])}] = {m['definition']}" for m in measures
    ]
    return "DEFINE\n" + "\n".join(lines) + "\n"


def filter_table(item: dict[str, Any], hierarchy_columns: HierarchyColumns) -> str:
    fields = {condition_field_key(condition) for condition in item["conditions"]}
    field = first_field(item["conditions"][0])
    if field is None or len(fields) != 1 or None in fields:
        raise UnsupportedFilter("it combines several fields or has an unsupported condition")
    if field["kind"] not in ("column", "hierarchy_level"):
        raise UnsupportedFilter("it filters on the result of a measure or aggregation")
    column = column_reference(field, hierarchy_columns)
    predicate = " && ".join(f"({condition_predicate(condition, column)})" for condition in item["conditions"])
    return f"FILTER(ALL({column}), {predicate})"


def condition_field_key(condition: dict[str, Any]) -> str | None:
    field = first_field(condition)
    if (
        field is None
        or field["kind"] == "unsupported"
        or (condition["operator"] in ("and", "or") and not same_field(condition))
    ):
        return None
    return ":".join(str(field.get(key)) for key in ("kind", "table", "date_column", "hierarchy", "name"))


def same_field(condition: dict[str, Any]) -> bool:
    keys = {condition_field_key(inner) for inner in condition["conditions"]}
    return len(keys) == 1 and None not in keys


def first_field(condition: dict[str, Any]) -> dict[str, Any] | None:
    if condition["operator"] in ("and", "or"):
        return first_field(condition["conditions"][0])
    return condition.get("field")


def condition_predicate(condition: dict[str, Any], column: str) -> str:
    operator = condition["operator"]
    values = [dax_literal(value) for value in condition.get("values", [])]
    if operator in ("and", "or"):
        joiner = " && " if operator == "and" else " || "
        return joiner.join(f"({condition_predicate(inner, column)})" for inner in condition["conditions"])
    if operator in ("in", "not_in"):
        predicate = f"{column} IN {{{', '.join(values)}}}"
        return predicate if operator == "in" else f"NOT {predicate}"
    if operator in DAX_COMPARISONS:
        return f"{column} {DAX_COMPARISONS[operator]} {values[0]}"
    if operator == "between":
        return f"{column} >= {values[0]} && {column} <= {values[1]}"
    base = operator.removeprefix("not_")
    if base in TEXT_MATCH_PREDICATES:
        predicate = TEXT_MATCH_PREDICATES[base].format(column=column, value=values[0])
        return predicate if base == operator else f"NOT ({predicate})"
    raise UnsupportedFilter(f"nao cannot translate the {operator} condition")


def dax_literal(value: Any) -> str:
    if value is None:
        return "BLANK()"
    if isinstance(value, bool):
        return "TRUE()" if value else "FALSE()"
    if isinstance(value, (int, float)):
        return repr(value)
    if isinstance(value, str):
        if isinstance(value, DateTimeLiteral) and (match := ISO_DATETIME.match(value)):
            year, month, day, hour, minute, second = (int(part) for part in match.groups())
            return f"DATE({year}, {month}, {day}) + TIME({hour}, {minute}, {second})"
        return dax_string(value)
    raise UnsupportedFilter("it compares with a value that is not a literal")


def column_reference(field: dict[str, Any], hierarchy_columns: HierarchyColumns) -> str:
    table, name = field["table"], field["name"]
    if field["kind"] == "hierarchy_level":
        date_column = field.get("date_column")
        level = (table, date_column, field["hierarchy"], name)
        if date_column and level not in hierarchy_columns:
            raise ValueError(
                f"The semantic model has no {name} level for the date hierarchy of {table}[{date_column}]."
            )
        table, name = hierarchy_columns.get(level, (table, name))
    return f"{table_reference(table)}[{escape_name(name)}]"


def value_label(field: dict[str, Any]) -> str:
    return field["name"] if field["kind"] == "measure" else f"{field['function']} of {field['name']}"


def value_expression(field: dict[str, Any]) -> str:
    if field["kind"] == "measure":
        return f"[{escape_name(field['name'])}]"
    function = DAX_AGGREGATIONS.get(field["function"])
    if function is None:
        raise ValueError(f"The visual uses an aggregation nao cannot query: {field['function']}")
    return f"{function}({table_reference(field['table'])}[{escape_name(field['name'])}])"


def table_reference(table: str) -> str:
    return "'" + table.replace("'", "''") + "'"


def escape_name(name: str) -> str:
    return name.replace("]", "]]")


def dax_string(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def write_csv(path: Path, rows: list[dict[str, Any]]) -> None:
    columns = list(dict.fromkeys(key for row in rows for key in row))
    with path.open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def safe_filename(value: str) -> str:
    return UNSAFE_FILENAME.sub("-", value.lower()).strip("-") or "visual"
