"""A Power BI semantic model as `nao sync` wrote it: tables, measures and the joins between them."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import TypeVar

from nao_core.text_files import read_text

from .errors import UnsupportedDax
from .source import WarehouseTable, warehouse_table
from .tmdl import (
    NAME,
    TmdlObject,
    object_expression,
    object_properties,
    table_name,
    tmdl_from_markdown,
    tmdl_objects,
    unquote_name,
)

Result = TypeVar("Result")

# Power BI hides one generated date table behind each date column when "auto date/time" is on.
AUTO_DATE_TABLE = re.compile(r"^(LocalDateTable|DateTableTemplate)_")
RELATIONSHIP_END = re.compile(rf"^({NAME}|[^.]+)\.(.+)$")
COLUMN_TYPES = {
    "int64": "number",
    "double": "number",
    "decimal": "number",
    "string": "text",
    "dateTime": "date",
    "boolean": "boolean",
}


@dataclass(frozen=True)
class ModelColumn:
    table: str
    name: str
    id: str
    type: str | None
    description: str
    hidden: bool
    source_column: str | None
    formula: str | None


@dataclass(frozen=True)
class ModelMeasure:
    table: str
    name: str
    id: str
    description: str
    formula: str


@dataclass
class ModelTable:
    name: str
    id: str
    partitions: list[TmdlObject]
    is_date_table: bool
    columns: dict[str, ModelColumn] = field(default_factory=dict)

    @property
    def is_auto_date_table(self) -> bool:
        return AUTO_DATE_TABLE.match(self.name) is not None


@dataclass(frozen=True)
class Relationship:
    from_table: str
    from_column: str
    to_table: str
    to_column: str
    many_to_many: bool
    dates_only: bool


class SemanticModel:
    """DAX names are case-insensitive, so every lookup folds case."""

    def __init__(self, name: str, table_files: list[str], relationships: str) -> None:
        self.name = name
        # The warehouse nao runs SQL on. None skips the check that the tables are loaded from it.
        self.database_type: str | None = None
        self.tables: dict[str, ModelTable] = {}
        self.measures: dict[str, ModelMeasure] = {}
        self._sources: dict[str, WarehouseTable | UnsupportedDax] = {}
        self._paths: dict[tuple[str, str], list[Relationship] | UnsupportedDax] = {}
        table_ids = _UniqueIds()
        measure_ids = _UniqueIds()
        for tmdl in table_files:
            self._add_table(tmdl, table_ids, measure_ids)
        self.relationships = [
            relationship
            for item in tmdl_objects(relationships)
            if item.kind == "relationship" and (relationship := _relationship(item)) is not None
        ]

    @classmethod
    def read(cls, folder: Path) -> SemanticModel:
        relationships = folder / "relationships.md"
        return cls(
            folder.name,
            [tmdl_from_markdown(read_text(path)) for path in sorted((folder / "tables").glob("*.md"))],
            tmdl_from_markdown(read_text(relationships)) if relationships.is_file() else "",
        )

    def table(self, name: str) -> ModelTable:
        table = self.tables.get(name.casefold())
        if table is None:
            raise UnsupportedDax(f"the model has no table `{name}`")
        return table

    def column(self, table: str, name: str) -> ModelColumn:
        column = self.table(table).columns.get(name.casefold())
        if column is None:
            raise UnsupportedDax(f"the model has no column `{table}[{name}]`")
        return column

    def source(self, table: str) -> WarehouseTable:
        if table not in self._sources:
            try:
                self._sources[table] = warehouse_table(self.table(table).partitions)
            except UnsupportedDax as error:
                self._sources[table] = UnsupportedDax(f"`{table}` has no direct warehouse table: {error}")
        source = _raise_or_return(self._sources[table])
        if self.database_type is not None and self.database_type not in source.database_types:
            raise UnsupportedDax(f"`{table}` is loaded from another warehouse than the {self.database_type} one")
        return source

    def path(self, start: str, end: str) -> list[Relationship]:
        """The many-to-one joins from one table to another. DAX filters flow along them in reverse."""
        key = (start, end)
        if key not in self._paths:
            self._paths[key] = self._find_path(start, end)
        return _raise_or_return(self._paths[key])

    def time_column(self, table: str) -> ModelColumn | None:
        """The date column that places a table's rows in time, when the model leaves no doubt about it."""
        links = [link for link in self.relationships if link.from_table == table]
        dated = [link.from_column for link in links if self._is_date_table(link.to_table, automatic=False)]
        automatic = [link.from_column for link in links if self._is_date_table(link.to_table, automatic=True)]
        plain = [column.name for column in self.table(table).columns.values() if column.type == "date"]
        candidates = next((names for names in (dated, automatic, plain) if names), [])
        if len(candidates) != 1:
            return None
        column = self.column(table, candidates[0])
        return column if column.type == "date" else None

    def is_calendar_date(self, table: str, name: str) -> bool:
        """Whether this is the date column of a calendar table, marked as a date table or joined on that column."""
        is_joined = any(link.to_table == table and link.to_column == name for link in self.relationships)
        return self.column(table, name).type == "date" and (self.table(table).is_date_table or is_joined)

    def _is_date_table(self, name: str, *, automatic: bool) -> bool:
        table = self.tables.get(name.casefold())
        if table is None:
            return False
        return table.is_auto_date_table if automatic else table.is_date_table and not table.is_auto_date_table

    def _find_path(self, start: str, end: str) -> list[Relationship] | UnsupportedDax:
        paths: list[list[Relationship]] = [[]] if start == end else []
        pending: list[tuple[str, list[Relationship]]] = [(start, [])] if start != end else []
        while pending:
            table, path = pending.pop()
            for link in self.relationships:
                visited = {start, *(step.to_table for step in path)}
                if link.from_table != table or link.to_table in visited:
                    continue
                if link.to_table == end:
                    paths.append([*path, link])
                else:
                    pending.append((link.to_table, [*path, link]))
        if not paths:
            return UnsupportedDax(f"`{end}` does not filter `{start}` through a many-to-one relationship")
        if len(paths) > 1:
            return UnsupportedDax(f"several relationships lead from `{start}` to `{end}`")
        if any(link.many_to_many for link in paths[0]):
            return UnsupportedDax(f"`{start}` and `{end}` have a many-to-many relationship")
        if any(link.dates_only for link in paths[0]):
            return UnsupportedDax(f"`{start}` and `{end}` are joined on the date part only")
        return paths[0]

    def _add_table(self, tmdl: str, table_ids: _UniqueIds, measure_ids: _UniqueIds) -> None:
        name = table_name(tmdl)
        if name is None:
            return
        objects = tmdl_objects(tmdl)
        table = ModelTable(
            name=name,
            id=table_ids.add(name),
            partitions=[item for item in objects if item.kind == "partition"],
            is_date_table=re.search(r"^\s+dataCategory:\s*Time\s*$", tmdl, re.MULTILINE) is not None,
        )
        column_ids = _UniqueIds()
        for item in objects:
            if item.kind == "column":
                table.columns[item.name.casefold()] = _column(name, item, column_ids.add(item.name))
            elif item.kind == "measure":
                self.measures[item.name.casefold()] = ModelMeasure(
                    name, item.name, measure_ids.add(item.name), item.description, object_expression(item)
                )
        self.tables[name.casefold()] = table


def _column(table: str, item: TmdlObject, identifier: str) -> ModelColumn:
    properties = object_properties(item)
    return ModelColumn(
        table=table,
        name=item.name,
        id=identifier,
        type=COLUMN_TYPES.get(properties.get("dataType", "")),
        description=item.description,
        hidden=properties.get("isHidden") == "true",
        source_column=properties.get("sourceColumn"),
        formula=object_expression(item) if item.calculated else None,
    )


def _relationship(item: TmdlObject) -> Relationship | None:
    properties = dict(re.findall(r"^\s*(\w+):\s*(.+?)\s*$", item.text, re.MULTILINE))
    start = RELATIONSHIP_END.match(properties.get("fromColumn", ""))
    end = RELATIONSHIP_END.match(properties.get("toColumn", ""))
    if start is None or end is None or properties.get("isActive") == "false":
        return None
    return Relationship(
        from_table=unquote_name(start.group(1)),
        from_column=unquote_name(start.group(2)),
        to_table=unquote_name(end.group(1)),
        to_column=unquote_name(end.group(2)),
        many_to_many=properties.get("toCardinality") == "many",
        dates_only=properties.get("joinOnDateBehavior") == "datePartOnly",
    )


class _UniqueIds:
    """Machine-safe names, since warehouses restrict what a result column can be called."""

    def __init__(self) -> None:
        self._used: set[str] = set()

    def add(self, name: str) -> str:
        base = identifier_for(name)
        identifier, suffix = base, 2
        while identifier in self._used:
            identifier, suffix = f"{base}_{suffix}", suffix + 1
        self._used.add(identifier)
        return identifier


def identifier_for(name: str) -> str:
    ascii_name = unicodedata.normalize("NFKD", name.replace("%", " pct ")).encode("ascii", "ignore").decode()
    identifier = re.sub(r"[^a-z0-9]+", "_", ascii_name.lower()).strip("_")
    return identifier if identifier and not identifier[0].isdigit() else f"n_{identifier}".rstrip("_")


def _raise_or_return(result: Result | UnsupportedDax) -> Result:
    if isinstance(result, UnsupportedDax):
        raise result
    return result
