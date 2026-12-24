import re
from hashlib import sha256
from pathlib import Path
from typing import cast
from xml.etree import ElementTree

from nao_core.commands.migrate.tableau.workbook import (
    MAX_DEFINITION_BYTES,
    attribute,
    compact,
    field_display_name,
    local_name,
    parse_workbook,
    read_workbook_xml,
    section_children,
    unique,
)

TRUE_VALUES = {"1", "true", "yes"}


def parse_filters(
    workbook: Path | bytes,
    dashboard_name: str | None = None,
) -> dict[str, object]:
    data = workbook.read_bytes() if isinstance(workbook, Path) else workbook
    xml_bytes = read_workbook_xml(data)
    if len(xml_bytes) > MAX_DEFINITION_BYTES:
        raise ValueError("The Tableau workbook definition exceeds the 32 MB parsing limit.")

    try:
        root = ElementTree.fromstring(xml_bytes)
    except ElementTree.ParseError as error:
        raise ValueError("The Tableau workbook contains invalid XML.") from error

    workbook_element = next(
        (element for element in root.iter() if local_name(element) == "workbook"),
        None,
    )
    if workbook_element is None:
        raise ValueError("This file does not contain a Tableau <workbook> definition.")

    worksheet_elements = section_children(
        workbook_element,
        "worksheets",
        "worksheet",
    )
    warnings: list[str] = []
    filters = [
        filter_definition
        for worksheet in worksheet_elements
        for filter_definition in extract_worksheet_filters(worksheet, warnings)
    ]
    parameters = extract_parameters(root, worksheet_elements)
    controls = extract_controls(xml_bytes, filters, parameters, warnings, dashboard_name)
    worksheet_mappings = extract_worksheet_mappings(controls)

    return {
        "filters": filters,
        "parameters": parameters,
        "controls": controls,
        "worksheet_mappings": worksheet_mappings,
        "warnings": unique(warnings),
    }


def extract_worksheet_filters(
    worksheet: ElementTree.Element,
    warnings: list[str],
) -> list[dict[str, object]]:
    worksheet_name = attribute(worksheet, "name")
    definitions: list[dict[str, object]] = []

    for filter_element in elements_named(worksheet, "filter"):
        field = attribute(filter_element, "column")
        filter_type = (attribute(filter_element, "class") or attribute(filter_element, "type")).lower() or "unknown"
        definition = compact(
            {
                "worksheet": worksheet_name,
                "field": field or None,
                "caption": field_display_name(field) if field else None,
                "data_source": field_data_source(field) if field else None,
                "filter_type": filter_type,
                "context": any(
                    attribute(filter_element, name).lower() in TRUE_VALUES
                    for name in ("context", "is-context", "context-filter")
                ),
                "target_worksheets": [worksheet_name],
                "raw_expression": ElementTree.tostring(
                    filter_element,
                    encoding="unicode",
                ),
            }
        )

        if not field:
            warnings.append(
                f"{worksheet_name} contains a filter without a field reference; it was preserved as raw metadata."
            )
        if filter_type != "categorical":
            warnings.append(
                f'{worksheet_name} filter {field or "(unknown field)"} uses unsupported type "{filter_type}"; '
                "it was preserved as raw metadata."
            )
            definitions.append(definition)
            continue

        group_filters = elements_named(filter_element, "groupfilter")
        functions = [attribute(group_filter, "function").lower() for group_filter in group_filters]
        has_all_rollup = any(
            attribute(group_filter, "function").lower() == "level-members"
            and any(
                key.rsplit("}", 1)[-1].rsplit(":", 1)[-1] == "ui-enumeration" and value.lower() == "all"
                for key, value in group_filter.attrib.items()
            )
            for group_filter in group_filters
        )
        values = unique(
            [
                value
                for group_filter in group_filters
                if "member" in group_filter.attrib
                if (value := clean_value(attribute(group_filter, "member")))
            ]
        )
        if not values and not has_all_rollup:
            warnings.append(f"{worksheet_name} categorical filter {field} has no explicit member values.")

        definitions.append(
            {
                **definition,
                **compact(
                    {
                        "mode": (
                            "exclude" if any(value in {"except", "exclude"} for value in functions) else "include"
                        ),
                        "values": values,
                        "has_all_rollup": has_all_rollup or None,
                    }
                ),
            }
        )

    return definitions


def extract_parameters(
    root: ElementTree.Element,
    worksheets: list[ElementTree.Element],
) -> list[dict[str, object]]:
    parameters: dict[str, dict[str, object]] = {}

    for column in elements_named(root, "column"):
        if "param-domain-type" not in column.attrib:
            continue

        field = attribute(column, "name")
        if not field:
            continue

        calculation = next(iter(elements_named(column, "calculation")), None)
        allowed_range_element = next(iter(elements_named(column, "range")), None)
        caption = attribute(column, "caption") or field_display_name(field)
        data_type = attribute(column, "datatype")
        current_value = clean_value(attribute(column, "value") or attribute(calculation, "formula"))
        domain_type = attribute(column, "param-domain-type")
        allowed_values = [
            value
            for member in elements_named(column, "member")
            if "value" in member.attrib
            if (value := clean_value(attribute(member, "value")))
        ]
        allowed_range = compact(
            {
                "minimum": clean_value(attribute(allowed_range_element, "min")) or None,
                "maximum": clean_value(attribute(allowed_range_element, "max")) or None,
                "step_size": clean_value(attribute(allowed_range_element, "granularity")) or None,
                "period_type": attribute(allowed_range_element, "period-type") or None,
            }
        )
        target_worksheets = [
            attribute(worksheet, "name")
            for worksheet in worksheets
            if field in ElementTree.tostring(worksheet, encoding="unicode")
        ]
        key = field.casefold()
        existing = parameters.get(key, {})

        parameters[key] = compact(
            {
                "field": field,
                "caption": caption or None,
                "data_type": data_type or None,
                "domain_type": domain_type or None,
                "current_value": current_value or None,
                "default_value": current_value or None,
                "allowed_values": unique(
                    [
                        *cast(list[str], existing.get("allowed_values", [])),
                        *allowed_values,
                    ]
                ),
                "allowed_range": allowed_range or existing.get("allowed_range"),
                "target_worksheets": unique(
                    [
                        *cast(list[str], existing.get("target_worksheets", [])),
                        *target_worksheets,
                    ]
                ),
            }
        )

    return list(parameters.values())


def extract_controls(
    xml_bytes: bytes,
    filters: list[dict[str, object]],
    parameters: list[dict[str, object]],
    warnings: list[str],
    dashboard_name: str | None,
) -> list[dict[str, object]]:
    parsed_workbook = parse_workbook(xml_bytes, dashboard_name)
    dashboards = cast(list[dict[str, object]], parsed_workbook["dashboards"])
    definitions: list[dict[str, object]] = []
    seen_ids: set[str] = set()

    for dashboard in dashboards:
        name = str(dashboard["name"])
        dashboard_worksheets = set(cast(list[str], dashboard["worksheets"]))

        for control in cast(list[dict[str, object]], dashboard["controls"]):
            control_type = control["type"]
            control_field = control.get("field")
            field = control_field if isinstance(control_field, str) else None
            source = control.get("worksheet")
            source_worksheet = source if isinstance(source, str) else None

            if control_type == "parameter":
                matches = [
                    candidate for candidate in parameters if field and fields_match(field, str(candidate["field"]))
                ]
                if len(matches) != 1:
                    warnings.append(
                        f"{name} parameter control {field or '(unknown field)'} does not match exactly one "
                        "parameter definition."
                    )
                    continue
                parameter = matches[0]

                target_worksheets = [
                    worksheet
                    for worksheet in cast(
                        list[str],
                        parameter["target_worksheets"],
                    )
                    if worksheet in dashboard_worksheets
                ]
                if not target_worksheets:
                    warnings.append(
                        f"{name} parameter control {field or str(parameter['field'])} "
                        "has no matching worksheet dependencies."
                    )

                identifier = control_identifier(
                    "parameter",
                    name,
                    str(parameter["field"]),
                )
                if identifier in seen_ids:
                    continue
                seen_ids.add(identifier)
                definitions.append(
                    compact(
                        {
                            "id": identifier,
                            "type": "parameter",
                            "dashboard": name,
                            "caption": parameter.get("caption"),
                            "field": field or str(parameter["field"]),
                            "source_worksheet": source_worksheet,
                            "display_mode": control.get("display_mode"),
                            "selection_mode": control.get("selection_mode"),
                            "target_worksheets": target_worksheets,
                            "current_value": parameter.get("current_value"),
                            "allowed_values": parameter.get("allowed_values"),
                            "mappings": [
                                compact(
                                    {
                                        "worksheet": worksheet,
                                        "source_field": str(parameter["field"]),
                                        "data_source": field_data_source(str(parameter["field"])),
                                    }
                                )
                                for worksheet in target_worksheets
                            ],
                        }
                    )
                )
                continue

            if not field:
                warnings.append(f"{name} contains a filter control without a field reference.")
                continue
            matches = [
                filter_definition
                for filter_definition in filters
                if filter_definition.get("filter_type") == "categorical"
                and isinstance(filter_definition.get("field"), str)
                and fields_match(field, str(filter_definition["field"]))
                and any(
                    worksheet in dashboard_worksheets
                    for worksheet in cast(
                        list[str],
                        filter_definition["target_worksheets"],
                    )
                )
            ]
            if not matches:
                warnings.append(
                    f"{name} filter control {field or '(unknown field)'} has no matching categorical filter."
                )
                continue

            if any(match.get("has_all_rollup") is True for match in matches) and any(
                bool(match.get("values")) for match in matches
            ):
                warnings.append(
                    f"{name} filter control {field} includes an All rollup member alongside explicit values."
                )

            modes = {str(match["mode"]) for match in matches}
            if len(modes) != 1:
                warnings.append(f"{name} filter control {field} has conflicting include and exclude behavior.")
                continue

            identifier = control_identifier("filter", name, field)
            if identifier in seen_ids:
                continue
            seen_ids.add(identifier)
            mappings = [
                compact(
                    {
                        "worksheet": worksheet,
                        "source_field": str(match["field"]),
                        "data_source": match.get("data_source"),
                        "mode": match["mode"],
                        "context": match["context"],
                    }
                )
                for match in matches
                for worksheet in cast(
                    list[str],
                    match["target_worksheets"],
                )
                if worksheet in dashboard_worksheets
            ]
            definitions.append(
                compact(
                    {
                        "id": identifier,
                        "type": "filter",
                        "dashboard": name,
                        "caption": field_display_name(field),
                        "field": field,
                        "source_worksheet": source_worksheet,
                        "display_mode": control.get("display_mode"),
                        "selection_mode": control.get("selection_mode"),
                        "mode": next(iter(modes)),
                        "values": unique([value for match in matches for value in cast(list[str], match["values"])]),
                        "target_worksheets": unique([str(mapping["worksheet"]) for mapping in mappings]),
                        "mappings": mappings,
                    }
                )
            )

    return definitions


def extract_worksheet_mappings(
    controls: list[dict[str, object]],
) -> list[dict[str, object]]:
    contexts: dict[tuple[str, str], dict[str, object]] = {}

    for control in controls:
        dashboard = str(control["dashboard"])
        control_id = str(control["id"])
        control_type = str(control["type"])
        for mapping in cast(list[dict[str, object]], control.get("mappings", [])):
            worksheet = str(mapping["worksheet"])
            context = contexts.setdefault(
                (dashboard, worksheet),
                {
                    "dashboard": dashboard,
                    "worksheet": worksheet,
                    "effective_filter_ids": [],
                    "control_mappings": [],
                },
            )
            if control_type == "filter":
                cast(list[str], context["effective_filter_ids"]).append(control_id)
            cast(list[dict[str, object]], context["control_mappings"]).append(
                {
                    "control_id": control_id,
                    "type": control_type,
                    **mapping,
                }
            )

    return [
        {
            **context,
            "effective_filter_ids": unique(cast(list[str], context["effective_filter_ids"])),
        }
        for context in contexts.values()
    ]


def fields_match(left: str, right: str) -> bool:
    left_source = field_data_source(left)
    right_source = field_data_source(right)
    return field_display_name(left).casefold() == field_display_name(right).casefold() and (
        not left_source or not right_source or left_source.casefold() == right_source.casefold()
    )


def field_data_source(field: str) -> str | None:
    parts = bracketed_parts(field)
    return parts[0] if len(parts) > 1 else None


def control_identifier(control_type: str, dashboard: str, field: str) -> str:
    data_source = field_data_source(field)
    prefix = re.sub(
        r"[^a-z0-9]+",
        "_",
        "_".join(part for part in (control_type, dashboard, data_source, field_display_name(field)) if part).lower(),
    ).strip("_")
    identity = "\0".join((control_type.casefold(), dashboard.casefold(), field.casefold()))
    return f"{prefix}_{sha256(identity.encode()).hexdigest()[:12]}"


def elements_named(
    root: ElementTree.Element,
    name: str,
) -> list[ElementTree.Element]:
    return [element for element in root.iter() if element is not root and local_name(element) == name]


def bracketed_parts(value: str) -> list[str]:
    return [match for match in re.findall(r"\[([^\]]+)\]", value) if match]


def clean_value(value: str) -> str:
    return re.sub(r'^"(.*)"$', r"\1", value).strip()
