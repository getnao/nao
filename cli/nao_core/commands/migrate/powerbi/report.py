"""Parse a Power BI report definition (PBIR) into pages, visuals, fields and filters."""

import json
import re
from pathlib import PurePosixPath
from typing import Any

LEGACY_FORMAT_ERROR = (
    "This report is stored in the older PBIR-Legacy format, which nao cannot read. Open it in the Power BI "
    "service, make any edit and save it: Power BI converts it to PBIR. Then run the migration again."
)
SLICER_TYPES = {"slicer", "advancedSlicerVisual", "listSlicer", "textSlicer"}
TEXT_TYPES = {"textbox"}
AGGREGATIONS = {
    0: "Sum",
    1: "Average",
    2: "DistinctCount",
    3: "Min",
    4: "Max",
    5: "Count",
    6: "Median",
    7: "StandardDeviation",
    8: "Variance",
}
COMPARISONS = {0: "=", 1: ">", 2: ">=", 3: "<", 4: "<="}
NEGATED_COMPARISONS = {"=": "!=", ">": "<=", ">=": "<", "<": ">=", "<=": ">"}
TEXT_MATCHES = {"Contains": "contains", "StartsWith": "starts_with", "EndsWith": "ends_with"}
DATETIME_LITERAL = re.compile(r"^datetime'(.*)'$")
INTEGER_LITERAL = re.compile(r"^(-?\d+)L$", re.IGNORECASE)
DECIMAL_LITERAL = re.compile(r"^(-?\d+(?:\.\d+)?(?:E[+-]?\d+)?)[DM]$", re.IGNORECASE)


class DateTimeLiteral(str):
    """The ISO text of a Power BI datetime, kept apart from a text value that merely looks like one."""


def parse_report(files: dict[str, str], page: str | None = None) -> dict[str, Any]:
    if "report.json" in files and not any(path.startswith("definition/") for path in files):
        raise ValueError(LEGACY_FORMAT_ERROR)

    pages = [parse_page(metadata, visuals) for metadata, visuals in read_pages(files)]
    regular = [item for item in pages if item["type"] is None]
    return {
        "filters": parse_filters(read_json(files, "definition/report.json").get("filterConfig")),
        "pages": select_pages(regular, page),
        "special_pages": [
            {"name": item["name"], "display_name": item["display_name"], "type": item["type"]}
            for item in pages
            if item["type"] is not None
        ],
        "extension_measures": extension_measures(read_json(files, "definition/reportExtensions.json")),
    }


def read_pages(files: dict[str, str]) -> list[tuple[dict, list[dict]]]:
    """Each page's metadata and visual containers, in the report's page order."""
    pages: dict[str, tuple[dict, list[dict]]] = {}
    for path in sorted(files):
        parts = PurePosixPath(path).parts
        if parts[:2] == ("definition", "pages") and len(parts) == 4 and parts[3] == "page.json":
            metadata = json.loads(files[path])
            folder = PurePosixPath(path).parent
            visuals = [
                json.loads(files[visual_path])
                for visual_path in sorted(files)
                if PurePosixPath(visual_path).parent.parent.parent == folder
                and PurePosixPath(visual_path).name == "visual.json"
            ]
            pages[metadata["name"]] = (metadata, visuals)

    order = read_json(files, "definition/pages/pages.json").get("pageOrder") or []
    ordered = [pages.pop(name) for name in order if name in pages]
    return ordered + list(pages.values())


def select_pages(pages: list[dict], requested: str | None) -> list[dict]:
    if requested is None:
        return pages
    matches = [item for item in pages if requested in (item["name"], item["display_name"])]
    if not matches:
        available = ", ".join(f'"{item["display_name"]}"' for item in pages) or "none"
        raise ValueError(f'No page named "{requested}" in this report. Available pages: {available}.')
    return matches


def parse_page(metadata: dict, containers: list[dict]) -> dict[str, Any]:
    visuals = sorted(
        (parse_visual(container) for container in containers),
        key=lambda visual: (visual["position"]["y"], visual["position"]["x"]),
    )
    return {
        "name": metadata["name"],
        "display_name": metadata.get("displayName", metadata["name"]),
        "type": metadata.get("type"),
        "hidden": metadata.get("visibility") == "HiddenInViewMode",
        "width": metadata.get("width"),
        "height": metadata.get("height"),
        "filters": parse_filters(metadata.get("filterConfig")),
        "visuals": visuals,
    }


def parse_visual(container: dict) -> dict[str, Any]:
    visual = container.get("visual") or {}
    query = visual.get("query") or {}
    visual_type = visual.get("visualType") or ("group" if "visualGroup" in container else "unknown")
    fields = {
        role: [parse_field(projection["field"]) for projection in bucket.get("projections", [])]
        for role, bucket in (query.get("queryState") or {}).items()
    }
    position = container.get("position") or {}
    parsed: dict[str, Any] = {
        "name": container["name"],
        "visual_type": visual_type,
        "kind": visual_kind(visual_type, fields),
        "title": literal_property(visual.get("visualContainerObjects"), "title", "text"),
        "position": {key: round(position.get(key, 0)) for key in ("x", "y", "width", "height")},
        "hidden": container.get("isHidden", False),
        "group": container.get("parentGroupName"),
        "fields": fields,
        "sort": [
            {"field": parse_field(item["field"]), "direction": item.get("direction", "Ascending")}
            for item in (query.get("sortDefinition") or {}).get("sort", [])
        ],
        "filters": parse_filters(container.get("filterConfig")),
    }
    if parsed["kind"] == "slicer":
        parsed["slicer_mode"] = literal_property(visual.get("objects"), "data", "mode")
        parsed["selection"] = slicer_selection(visual.get("objects") or {})
    if parsed["kind"] == "text":
        parsed["text"] = textbox_text(visual.get("objects") or {})
    return parsed


def visual_kind(visual_type: str, fields: dict[str, list]) -> str:
    if visual_type in SLICER_TYPES:
        return "slicer"
    if visual_type in TEXT_TYPES:
        return "text"
    return "data" if fields else "decorative"


def parse_field(field: dict, aliases: dict[str, str] | None = None) -> dict[str, Any]:
    """The field an expression points at; one nao cannot read is kept raw, so it only fails its own visual."""
    try:
        return decode_field(field, aliases)
    except KeyError:
        return {"kind": "unsupported", "raw": field}


def decode_field(field: dict, aliases: dict[str, str] | None) -> dict[str, Any]:
    if "Column" in field or "Measure" in field:
        kind = "column" if "Column" in field else "measure"
        reference = field["Column"] if kind == "column" else field["Measure"]
        source = reference["Expression"]["SourceRef"]
        parsed = {"kind": kind, "table": entity(source, aliases), "name": reference["Property"]}
        if source.get("Schema") == "extension":
            parsed["report_measure"] = True
        return parsed
    if "Aggregation" in field:
        column = decode_field(field["Aggregation"]["Expression"], aliases)
        function = AGGREGATIONS.get(field["Aggregation"].get("Function"), "Unknown")
        return {"kind": "aggregation", "function": function, "table": column["table"], "name": column["name"]}
    if "HierarchyLevel" in field:
        hierarchy = field["HierarchyLevel"]["Expression"]["Hierarchy"]
        date_column = hierarchy["Expression"].get("PropertyVariationSource")
        source = date_column["Expression"] if date_column else hierarchy["Expression"]
        parsed = {
            "kind": "hierarchy_level",
            "table": entity(source["SourceRef"], aliases),
            "hierarchy": hierarchy["Hierarchy"],
            "name": field["HierarchyLevel"]["Level"],
        }
        if date_column:
            parsed["date_column"] = date_column["Property"]
        return parsed
    return {"kind": "unsupported", "raw": field}


def entity(source: dict, aliases: dict[str, str] | None) -> str | None:
    return source.get("Entity") or (aliases or {}).get(source.get("Source", ""))


def parse_filters(filter_config: dict | None) -> list[dict[str, Any]]:
    return [parse_filter(entry) for entry in (filter_config or {}).get("filters", [])]


def parse_filter(entry: dict) -> dict[str, Any]:
    return {
        "name": entry.get("name"),
        "type": entry.get("type"),
        "how_created": entry.get("howCreated"),
        "field": parse_field(entry["field"]) if "field" in entry else None,
        "conditions": conditions(entry.get("filter")),
    }


def conditions(semantic_filter: dict | None) -> list[dict[str, Any]]:
    """The `Where` conditions of a filter, decoded; an empty list means the filter selects nothing yet.

    A Top N filter compares with a subquery: it is kept whole, since its limit and order are in that subquery.
    """
    if not semantic_filter:
        return []
    sources = semantic_filter.get("From", [])
    if any("Entity" not in item for item in sources):
        return [{"operator": "unsupported", "raw": semantic_filter}]
    aliases = {item["Name"]: item["Entity"] for item in sources}
    return [decode_condition(item["Condition"], aliases) for item in semantic_filter.get("Where", [])]


def decode_condition(condition: dict, aliases: dict[str, str]) -> dict[str, Any]:
    if "In" in condition:
        expressions = condition["In"].get("Expressions", [])
        if len(expressions) != 1:
            return {"operator": "unsupported", "raw": condition}
        values = [decode_literal(row[0]) for row in condition["In"].get("Values", [])]
        return {"operator": "in", "field": parse_field(expressions[0], aliases), "values": values}
    if "Comparison" in condition:
        comparison = condition["Comparison"]
        operator = COMPARISONS.get(comparison.get("ComparisonKind"), "unsupported")
        return {
            "operator": operator,
            "field": parse_field(comparison["Left"], aliases),
            "values": [decode_literal(comparison["Right"])],
        }
    if "Between" in condition:
        between = condition["Between"]
        return {
            "operator": "between",
            "field": parse_field(between["Expression"], aliases),
            "values": [decode_literal(between["LowerBound"]), decode_literal(between["UpperBound"])],
        }
    for key, operator in TEXT_MATCHES.items():
        if key in condition:
            match = condition[key]
            return {
                "operator": operator,
                "field": parse_field(match["Left"], aliases),
                "values": [decode_literal(match["Right"])],
            }
    if "And" in condition or "Or" in condition:
        key = "And" if "And" in condition else "Or"
        return {
            "operator": key.lower(),
            "conditions": [decode_condition(condition[key][side], aliases) for side in ("Left", "Right")],
        }
    if "Not" in condition:
        return negate(decode_condition(condition["Not"]["Expression"], aliases), condition)
    return {"operator": "unsupported", "raw": condition}


def negate(inner: dict[str, Any], raw: dict) -> dict[str, Any]:
    if inner["operator"] == "in":
        return {**inner, "operator": "not_in"}
    if inner["operator"] in NEGATED_COMPARISONS:
        return {**inner, "operator": NEGATED_COMPARISONS[inner["operator"]]}
    if inner["operator"] in TEXT_MATCHES.values():
        return {**inner, "operator": f"not_{inner['operator']}"}
    return {"operator": "unsupported", "raw": raw}


def decode_literal(expression: dict) -> Any:
    """A Power BI literal as a Python value: `'text'`, `12L`, `1.5D`, `datetime'2024-01-01T00:00:00'`, `true`, `null`."""
    if "Literal" not in expression:
        return {"unsupported": expression}
    value = expression["Literal"]["Value"]
    if value == "null":
        return None
    if value in ("true", "false"):
        return value == "true"
    if match := DATETIME_LITERAL.match(value):
        return DateTimeLiteral(match.group(1))
    if value.startswith("'") and value.endswith("'"):
        return value[1:-1].replace("''", "'")
    if match := INTEGER_LITERAL.match(value):
        return int(match.group(1))
    if match := DECIMAL_LITERAL.match(value):
        return float(match.group(1))
    return value


def slicer_selection(objects: dict) -> list[dict[str, Any]]:
    for general in objects.get("general", []):
        semantic_filter = ((general.get("properties") or {}).get("filter") or {}).get("filter")
        if semantic_filter:
            return conditions(semantic_filter)
    return []


def textbox_text(objects: dict) -> str:
    paragraphs = next(
        (
            general["properties"]["paragraphs"]
            for general in objects.get("general", [])
            if "paragraphs" in general.get("properties", {})
        ),
        [],
    )
    return "\n".join("".join(run.get("value", "") for run in paragraph.get("textRuns", [])) for paragraph in paragraphs)


def literal_property(objects: dict | None, object_name: str, property_name: str) -> Any:
    for item in (objects or {}).get(object_name, []):
        expression = (item.get("properties") or {}).get(property_name, {}).get("expr")
        if expression and "Literal" in expression:
            return decode_literal(expression)
    return None


def extension_measures(extensions: dict) -> list[dict[str, Any]]:
    return [
        {
            "table": extension_entity["name"],
            "name": measure["name"],
            "source": "report",
            "definition": measure["expression"],
            "description": measure.get("description"),
            "format_string": measure.get("formatString"),
        }
        for extension_entity in extensions.get("entities", [])
        for measure in extension_entity.get("measures", [])
    ]


def read_json(files: dict[str, str], path: str) -> dict:
    return json.loads(files[path]) if path in files else {}
