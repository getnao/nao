from __future__ import annotations

import json
import os
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any, Collection

from nao_core.text_files import read_text

COLUMN_CATALOG_VERSION = 1
_MAX_CATALOG_CACHE_ENTRIES = 128
_CATALOG_CACHE_LOCK = threading.Lock()
_CATALOG_CACHE: OrderedDict[str, tuple[tuple[int, int, int, int], Schemas]] = OrderedDict()

Column = dict[str, str]
Tables = dict[str, list[Column]]
Schemas = dict[str, Tables]


def clear_column_catalog_cache() -> None:
    with _CATALOG_CACHE_LOCK:
        _CATALOG_CACHE.clear()


def _file_signature(path: Path) -> tuple[int, int, int, int] | None:
    try:
        st = os.stat(path)
    except OSError:
        return None
    return (st.st_ino, st.st_mtime_ns, st.st_ctime_ns, st.st_size)


def column_catalog_path(project_path: Path, database_type: str, database_folder: str) -> Path:
    return project_path / ".meta" / "databases" / f"type={database_type}" / database_folder / "columns.json"


def load_column_catalog(path: Path) -> Schemas:
    signature = _file_signature(path)
    if signature is None:
        return {}
    cache_key = str(path)
    with _CATALOG_CACHE_LOCK:
        cached = _CATALOG_CACHE.get(cache_key)
        if cached is not None and cached[0] == signature:
            _CATALOG_CACHE.move_to_end(cache_key)
            return cached[1]

    try:
        document = json.loads(read_text(path).removeprefix("\ufeff"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    if not isinstance(document, dict):
        return {}
    if document.get("version") != COLUMN_CATALOG_VERSION:
        return {}
    parsed = _parse_schemas(document.get("schemas"))
    with _CATALOG_CACHE_LOCK:
        _CATALOG_CACHE[cache_key] = (signature, parsed)
        _CATALOG_CACHE.move_to_end(cache_key)
        while len(_CATALOG_CACHE) > _MAX_CATALOG_CACHE_ENTRIES:
            _CATALOG_CACHE.popitem(last=False)
    return parsed


def write_column_catalog(path: Path, schemas: Schemas) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = path.with_suffix(f"{path.suffix}.tmp")
    document = {
        "version": COLUMN_CATALOG_VERSION,
        "schemas": schemas,
    }
    temporary_path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    temporary_path.replace(path)
    with _CATALOG_CACHE_LOCK:
        _CATALOG_CACHE.pop(str(path), None)


def remove_column_catalog_tables(path: Path, tables: Collection[tuple[str, str]]) -> int:
    """Remove tables that the configured identity can no longer query."""
    if not path.exists():
        return 0
    schemas = load_column_catalog(path)
    removed_count = 0
    for schema, table in tables:
        schema_tables = schemas.get(schema)
        if schema_tables is None or table not in schema_tables:
            continue
        del schema_tables[table]
        removed_count += 1
        if not schema_tables:
            del schemas[schema]
    if removed_count:
        write_column_catalog(path, schemas)
    return removed_count


def merge_column_catalog(
    existing: Schemas,
    synced: Schemas,
    partial: bool,
    preserved_schemas: Collection[str] = (),
    preserved_tables: Collection[tuple[str, str]] = (),
) -> Schemas:
    retained = existing if partial else {}
    if not partial:
        preserved_schema_names = set(preserved_schemas)
        preserved_table_names = set(preserved_tables)
        for schema, tables in existing.items():
            if schema in preserved_schema_names:
                retained[schema] = tables
                continue
            preserved = {
                table: columns for table, columns in tables.items() if (schema, table) in preserved_table_names
            }
            if preserved:
                retained[schema] = preserved
    merged = {
        schema: {table: list(columns) for table, columns in tables.items()} for schema, tables in retained.items()
    }
    for schema, tables in synced.items():
        merged.setdefault(schema, {}).update(tables)
    return merged


def catalog_columns(columns: list[dict[str, Any]]) -> list[Column]:
    return [
        {
            "name": str(column["name"]),
            "type": str(column["type"]),
        }
        for column in columns
        if column.get("name") is not None and column.get("type") is not None
    ]


def _parse_schemas(value: Any) -> Schemas:
    if not isinstance(value, dict):
        return {}
    schemas: Schemas = {}
    for schema, tables in value.items():
        if not isinstance(schema, str) or not isinstance(tables, dict):
            continue
        parsed_tables: Tables = {}
        for table, columns in tables.items():
            if not isinstance(table, str) or not isinstance(columns, list):
                continue
            parsed_columns = [
                {"name": column["name"], "type": column["type"]}
                for column in columns
                if isinstance(column, dict)
                and isinstance(column.get("name"), str)
                and isinstance(column.get("type"), str)
            ]
            parsed_tables[table] = parsed_columns
        schemas[schema] = parsed_tables
    return schemas
