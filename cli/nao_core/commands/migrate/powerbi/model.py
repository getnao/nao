"""Collect what a report needs from its semantic model: measures, calculated columns, table sources and joins."""

import re
from collections import defaultdict, deque
from collections.abc import Iterator
from dataclasses import dataclass, field
from itertools import takewhile
from pathlib import PurePosixPath
from typing import Any

from nao_core.commands.sync.providers.powerbi.provider import (
    TMDL_OBJECT,
    TmdlObject,
    indentation,
    tmdl_objects,
    unquote_name,
)

FIELD_KINDS = {"column", "measure", "aggregation", "hierarchy_level"}
# ponytail: import partitions embed their data or long M scripts; past this size the source is truncated.
PARTITION_CHARACTERS = 4000
TABLE_LINE = re.compile(r"^table\s+('(?:[^']|'')*'|\S+)", re.MULTILINE)
# `'Sales Territory'[Region]`, `orders[amount]`, a bare `[Net Revenue]`, or a table on its own as in `COUNTROWS(orders)`.
# Strings and comments match first, so the names inside them are skipped; a word before `(` is a function.
DAX_REFERENCE = re.compile(
    r"""
    "(?:[^"]|"")*" | (?://|--)[^\n]* | /\*.*?\*/
    | (?:'(?P<quoted_owner>(?:[^']|'')+)'|(?P<owner>[^\W\d][\w.]*))?\[(?P<name>(?:[^\]]|\]\])+)\]
    | '(?P<quoted_table>(?:[^']|'')+)'
    | (?P<table>[^\W\d][\w.]*)\b(?!\s*\()
    """,
    re.VERBOSE | re.DOTALL,
)
RELATIONSHIP_END = re.compile(r"^\s*(fromColumn|toColumn):\s*('(?:[^']|'')*'|[^.\s]+)\.", re.MULTILINE)
INACTIVE = re.compile(r"^\s*isActive:\s*false", re.MULTILINE)
BOTH_DIRECTIONS = re.compile(r"^\s*crossFilteringBehavior:\s*bothDirections", re.MULTILINE)
HIERARCHY_LEVEL = re.compile(
    r"^\s*level\s+('(?:[^']|'')*'|\S+)\s*\n(?:(?!\s*level\s).*\n)*?\s*column:\s*('(?:[^']|'')*'|\S+)", re.MULTILINE
)
# A date column points at the hidden date table Power BI generated for it: `LocalDateTable_1a2b.'Date Hierarchy'`.
DATE_HIERARCHY = re.compile(r"^\s*defaultHierarchy:\s*('(?:[^']|'')*'|[^.\s]+)\.('(?:[^']|'')*'|\S+)", re.MULTILINE)

# The (table, column) behind a level, by (table, date column of an automatic date hierarchy, hierarchy, level).
HierarchyColumns = dict[tuple[str, str | None, str, str], tuple[str, str]]


@dataclass(frozen=True)
class Relationship:
    many_table: str
    one_table: str
    text: str


@dataclass
class ModelContext:
    measures: list[dict[str, Any]] = field(default_factory=list)
    calculated_columns: list[dict[str, Any]] = field(default_factory=list)
    tables: list[dict[str, Any]] = field(default_factory=list)
    relationships: list[str] = field(default_factory=list)
    hierarchy_columns: HierarchyColumns = field(default_factory=dict)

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
        (item["kind"], item["table"], item["name"])
        for item in field_references([report["filters"], report["pages"]], context.hierarchy_columns)
    ]
    seen: set[tuple[str, str]] = set()
    while pending:
        kind, table, name = pending.pop(0)
        if table:
            used_tables.add(table)
        if kind == "table":
            continue
        key = ("measure", name) if kind == "measure" else ("column", f"{table}[{name}]")
        if key in seen:
            continue
        seen.add(key)

        if kind == "measure" and name in report_measures:
            context.measures.append(report_measures[name])
            home, dax = report_measures[name]["table"], report_measures[name]["definition"]
        elif kind == "measure" and name in measures:
            home, item = measures[name]
            used_tables.add(home)
            context.measures.append(definition_entry(home, item, "model"))
            dax = dax_expression(item)
        elif kind != "measure" and (table, name) in calculated:
            item = calculated[(table, name)]
            context.calculated_columns.append(definition_entry(table, item, "model"))
            home, dax = table, dax_expression(item)
        else:
            continue
        pending.extend(references(dax, home, tables, measures.keys() | report_measures.keys()))

    relationships = read_relationships(model_files)
    joined_tables = with_tables_between(used_tables, relationships)
    context.tables = [table_entry(name, tables[name]) for name in sorted(joined_tables) if name in tables]
    context.relationships = [item.text for item in relationships if {item.many_table, item.one_table} <= joined_tables]
    return context


def read_tables(model_files: dict[str, str]) -> dict[str, list[TmdlObject]]:
    tables = {}
    for path, tmdl in model_files.items():
        parts = PurePosixPath(path).parts
        if parts[:2] == ("definition", "tables") and path.endswith(".tmdl") and (match := TABLE_LINE.search(tmdl)):
            tables[unquote_name(match.group(1))] = tmdl_objects(tmdl)
    return tables


def field_references(node: Any, level_columns: HierarchyColumns) -> Iterator[dict[str, Any]]:
    """Every field a report part points at, wherever it sits: visual buckets, sorts, filters or slicer selections.

    A hierarchy level is given as the column behind it, and a level of an automatic date hierarchy as its date column.
    """
    if isinstance(node, dict):
        if node.get("kind") in FIELD_KINDS and node.get("name"):
            table, name = node.get("table"), node.get("date_column") or node["name"]
            if node["kind"] == "hierarchy_level" and not node.get("date_column"):
                table, name = level_columns.get((table, None, node["hierarchy"], name), (table, name))
            yield {"kind": "measure" if node["kind"] == "measure" else "column", "table": table, "name": name}
        for value in node.values():
            yield from field_references(value, level_columns)
    elif isinstance(node, list):
        for value in node:
            yield from field_references(value, level_columns)


def references(
    dax: str, home: str, tables: dict[str, list[TmdlObject]], measure_names: set[str]
) -> list[tuple[str, str | None, str]]:
    """The measures, columns and tables a DAX expression of the `home` table uses, as (kind, table, name)."""
    found: list[tuple[str, str | None, str]] = []
    row_tables = {home}
    bare_columns: list[str] = []
    for match in DAX_REFERENCE.finditer(dax):
        table = (match["quoted_owner"] or match["quoted_table"] or "").replace("''", "'")
        table = table or match["owner"] or match["table"]
        if table in tables:
            row_tables.add(table)
        if match["name"] is None:
            if table in tables:
                found.append(("table", table, ""))
            continue
        name = match["name"].replace("]]", "]")
        if name in measure_names and not (table and has_column(tables, table, name)):
            found.append(("measure", None, name))
        elif table:
            found.append(("column", table, name))
        else:
            bare_columns.append(name)
    found.extend(
        ("column", table, name)
        for name in bare_columns
        for table in sorted(row_tables)
        if has_column(tables, table, name)
    )
    return found


def has_column(tables: dict[str, list[TmdlObject]], table: str, name: str) -> bool:
    return any(item.kind == "column" and item.name == name for item in tables.get(table, []))


def dax_expression(item: TmdlObject) -> str:
    """The DAX of a measure or calculated column, without its declaration and the properties indented one level under it."""
    declaration, *lines = item.text.splitlines()
    property_indentation = indentation(declaration) + 1
    expression = takewhile(lambda line: not line.strip() or indentation(line) > property_indentation, lines)
    return "\n".join([TMDL_OBJECT.sub("", declaration, count=1), *expression])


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


def read_relationships(model_files: dict[str, str]) -> list[Relationship]:
    relationships = []
    for path, tmdl in model_files.items():
        if path.endswith("relationships.tmdl"):
            for item in tmdl_objects(tmdl):
                ends = {end: unquote_name(table) for end, table in RELATIONSHIP_END.findall(item.text)}
                if item.kind == "relationship" and len(ends) == 2:
                    relationships.append(Relationship(ends["fromColumn"], ends["toColumn"], item.text))
    return relationships


def with_tables_between(used_tables: set[str], relationships: list[Relationship]) -> set[str]:
    """Adds the tables a filter crosses to get from one used table to another: `Customer` between `Country` and `Sales`.

    Filters follow active relationships from the one side to the many side, so two fact tables that only share a
    dimension are not connected through it.
    """
    filtered_by: dict[str, list[str]] = defaultdict(list)
    for item in relationships:
        if not INACTIVE.search(item.text):
            filtered_by[item.one_table].append(item.many_table)
            if BOTH_DIRECTIONS.search(item.text):
                filtered_by[item.many_table].append(item.one_table)

    joined = set(used_tables)
    for start in used_tables:
        paths = shortest_paths(start, filtered_by)
        for end in used_tables & paths.keys():
            joined.update(paths[end])
    return joined


def shortest_paths(start: str, neighbors: dict[str, list[str]]) -> dict[str, list[str]]:
    paths = {start: [start]}
    queue = deque([start])
    while queue:
        table = queue.popleft()
        for neighbor in neighbors.get(table, []):
            if neighbor not in paths:
                paths[neighbor] = [*paths[table], neighbor]
                queue.append(neighbor)
    return paths


def hierarchy_columns(tables: dict[str, list[TmdlObject]]) -> HierarchyColumns:
    levels = {
        (table, item.name): [(unquote_name(level), unquote_name(column)) for level, column in found]
        for table, objects in tables.items()
        for item in objects
        if item.kind == "hierarchy" and (found := HIERARCHY_LEVEL.findall(item.text))
    }
    columns: HierarchyColumns = {
        (table, None, hierarchy, level): (table, column)
        for (table, hierarchy), entries in levels.items()
        for level, column in entries
    }
    for table, objects in tables.items():
        for item in objects:
            if item.kind == "column" and (match := DATE_HIERARCHY.search(item.text)):
                date_table, hierarchy = (unquote_name(name) for name in match.groups())
                for level, column in levels.get((date_table, hierarchy), []):
                    columns[(table, item.name, hierarchy, level)] = (date_table, column)
    return columns
