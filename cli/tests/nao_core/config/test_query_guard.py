from types import SimpleNamespace

from nao_core.config.databases import query_guard
from nao_core.config.databases.query_guard import LiveSchemaMetadataCache


def _blocked(message: str) -> Exception:
    return RuntimeError(message)


def test_schema_table_lists_are_bounded_and_drop_expired_entries(monkeypatch):
    monkeypatch.setattr(query_guard, "_MAX_CACHED_SCHEMA_TABLE_LISTS", 2)
    now = [100.0]
    monkeypatch.setattr(query_guard.time, "monotonic", lambda: now[0])
    conn = SimpleNamespace(list_tables=lambda database: [f"{database}_table"])
    cache = LiveSchemaMetadataCache(ttl_seconds=10.0)

    cache.get_tables(conn, "a", _blocked)
    now[0] = 105.0
    cache.get_tables(conn, "b", _blocked)
    cache.get_tables(conn, "c", _blocked)
    assert list(cache._tables_by_schema) == ["b", "c"]

    now[0] = 116.0
    cache.get_tables(conn, "d", _blocked)
    assert list(cache._tables_by_schema) == ["d"]
