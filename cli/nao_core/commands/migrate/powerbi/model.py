"""Collect what a report needs from its semantic model: measures, calculated columns, table sources and joins."""

import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Any

from nao_core.commands.sync.providers.powerbi.provider import TmdlObject, tmdl_objects, unquote_name

FIELD_KINDS = {"column", "measure", "aggregation", "hierarchy_level"}
# ponytail: import partitions embed their data or long M scripts; past this size the source is truncated.
PARTITION_CHARACTERS = 4000
TABLE_LINE = re.compile(r"^table\s+('(?:[^']|'')*'|\S+)", re.MULTILINE)
# `'Sales Territory'[Region]`, `orders[amount]` or a bare `[Net Revenue]`.
DAX_REFERENCE = re.compile(r"(?:'((?:[^']|'')+)'|([A-Za-z_][\w.]*))?\[((?:[^\]]|\]\])+)\]")
RELATIONSHIP_END = re.compile(r"^\s*(fromColumn|toColumn):\s*('(?:[^']|'')*'|[^.\s]+)\.", re.MULTILINE)
HIERARCHY_LEVEL = re.compile(r"^\s*level\s+('(?:[^']|'')*'|\S+)\s*\n\s*column:\s*('(?:[^']|'')*'|\S+)", re.MULTILINE)


@dataclass
class ModelContext:
    measures: list[dict[str, Any]] = field(default_factory=list)
    calculated_columns: list[dict[str, Any]] = field(default_factory=list)
    tables: list[dict[str, Any]] = field(default_factory=list)
    relationships: list[str] = field(default_factory=list)
    hierarchy_columns: dict[tuple[str, str, str], str] = field(default_factory=dict)

    def manifest(self) -> dict[str, Any]:
        return {
            "measures": self.measures,
            "calculated_columns": self.calculated_columns,
            "tables": self.tables,
            "relationships": self.relationships,
        }


def describe_model(model_files: dict[str, str], report: dict[str, Any]) -> ModelContext:
    tables = read_tables(model_files)
    measures = {
        item.name: (table, item) for table, objects in tables.items() for item in objects if item.kind == "measure"
    }
    calculated = {
        (table, item.name): item
        for table, objects in tables.items()
        for item in objects
        if item.kind == "column" and item.calculated
    }
    report_measures = {measure["name"]: measure for measure in report["extension_measures"]}

    context = ModelContext(hierarchy_columns=hierarchy_columns(tables))
    used_tables: set[str] = set()
    pending = [
        (item["kind"], item["table"], item["name"]) for item in field_references([report["filters"], report["pages"]])
    ]
    seen: set[tuple[str, str]] = set()
    while pending:
        kind, table, name = pending.pop(0)
        if table:
            used_tables.add(table)
        key = ("measure", name) if kind == "measure" else ("column", f"{table}[{name}]")
        if key in seen:
            continue
        seen.add(key)

        definition = None
        if kind == "measure" and name in report_measures:
            context.measures.append(report_measures[name])
            definition = report_measures[name]["definition"]
        elif kind == "measure" and name in measures:
            home, item = measures[name]
            used_tables.add(home)
            context.measures.append(definition_entry(home, item, "model"))
            definition = item.text
        elif kind != "measure" and (table, name) in calculated:
            item = calculated[(table, name)]
            context.calculated_columns.append(definition_entry(table, item, "model"))
            definition = item.text
        if definition:
            pending.extend(references(definition, measures.keys() | report_measures.keys()))

    context.tables = [table_entry(name, tables[name]) for name in sorted(used_tables) if name in tables]
    context.relationships = related(model_files, used_tables)
    return context


def read_tables(model_files: dict[str, str]) -> dict[str, list[TmdlObject]]:
    tables = {}
    for path, tmdl in model_files.items():
        parts = PurePosixPath(path).parts
        if parts[:2] == ("definition", "tables") and path.endswith(".tmdl") and (match := TABLE_LINE.search(tmdl)):
            tables[unquote_name(match.group(1))] = tmdl_objects(tmdl)
    return tables


def field_references(node: Any) -> Iterator[dict[str, Any]]:
    """Every field a report part points at, wherever it sits: visual buckets, sorts, filters or slicer selections."""
    if isinstance(node, dict):
        if node.get("kind") in FIELD_KINDS and node.get("name"):
            yield {
                "kind": "measure" if node["kind"] == "measure" else "column",
                "table": node.get("table"),
                "name": node["name"],
            }
        for value in node.values():
            yield from field_references(value)
    elif isinstance(node, list):
        for value in node:
            yield from field_references(value)


def references(dax: str, measure_names: set[str]) -> list[tuple[str, str | None, str]]:
    found: list[tuple[str, str | None, str]] = []
    for quoted_table, table, name in DAX_REFERENCE.findall(dax):
        table_name = quoted_table.replace("''", "'") or table or None
        name = name.replace("]]", "]")
        if table_name:
            found.append(("column", table_name, name))
        elif name in measure_names:
            found.append(("measure", None, name))
    return found


def definition_entry(table: str, item: TmdlObject, source: str) -> dict[str, Any]:
    return {
        "table": table,
        "name": item.name,
        "source": source,
        "description": item.description or None,
        "definition": item.text,
    }


def table_entry(name: str, objects: list[TmdlObject]) -> dict[str, Any]:
    partitions = [item.text for item in objects if item.kind == "partition"]
    source = "\n\n".join(partitions)
    if len(source) > PARTITION_CHARACTERS:
        source = f"{source[:PARTITION_CHARACTERS]}\n... (truncated)"
    return {"name": name, "source": source or None}


def related(model_files: dict[str, str], tables: set[str]) -> list[str]:
    relationships = [
        item.text
        for path, tmdl in model_files.items()
        if path.endswith("relationships.tmdl")
        for item in tmdl_objects(tmdl)
        if item.kind == "relationship"
    ]
    return [
        text for text in relationships if all(unquote_name(end) in tables for _, end in RELATIONSHIP_END.findall(text))
    ]


def hierarchy_columns(tables: dict[str, list[TmdlObject]]) -> dict[tuple[str, str, str], str]:
    return {
        (table, item.name, unquote_name(level)): unquote_name(column)
        for table, objects in tables.items()
        for item in objects
        if item.kind == "hierarchy"
        for level, column in HIERARCHY_LEVEL.findall(item.text)
    }
