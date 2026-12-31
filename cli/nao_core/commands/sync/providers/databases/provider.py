"""Database sync provider implementation."""

from __future__ import annotations

import fnmatch
import re
import threading
import time
from collections.abc import Callable, Collection
from concurrent.futures import Executor, Future, ThreadPoolExecutor, wait
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any

from rich.console import Console
from rich.markup import escape
from rich.progress import (
    BarColumn,
    MofNCompleteColumn,
    Progress,
    SpinnerColumn,
    TaskProgressColumn,
    TextColumn,
    TimeElapsedColumn,
)

from nao_core.commands.sync.cleanup import (
    DatabaseSyncState,
    cleanup_inaccessible_tables,
    cleanup_stale_databases,
    cleanup_stale_paths,
    get_database_folder_names,
)
from nao_core.commands.sync.markers import ensure_annotations_file, with_generated_marker
from nao_core.commands.sync.providers.databases.query_history import TableUsageStats, compute_table_usage
from nao_core.commands.sync.providers.databases.summary_guidance import load_project_rules, load_table_annotations
from nao_core.config import AnyDatabaseConfig, NaoConfig
from nao_core.config.databases.base import (
    DatabaseConfig,
    DatabaseTemplate,
    ProfilingRefreshPolicy,
    RefreshConfig,
    TableQueryAccessProbeError,
)
from nao_core.config.databases.column_catalog import (
    catalog_columns,
    column_catalog_path,
    load_column_catalog,
    merge_column_catalog,
    remove_column_catalog_tables,
    write_column_catalog,
)
from nao_core.config.databases.query_guard import SQLGLOT_DIALECTS
from nao_core.config.llm import LLMConfig
from nao_core.templates.context import NaoContext, create_nao_context
from nao_core.templates.engine import TemplateEngine, get_template_engine
from nao_core.text_files import read_text
from nao_core.ui import UI

from ..base import SyncProvider, SyncResult

if TYPE_CHECKING:
    from ibis import BaseBackend

console = Console()

TEMPLATE_PREFIX = "databases"

# Backends whose client is either internally HTTP-pooled and thread-safe (BigQuery) or
# intentionally serialized on a single handle (DuckDB). Other DB-API backends get one
# dedicated connection per worker thread during parallel sync, unless signing in is interactive.
_SHARED_CONNECTION_TYPES = frozenset({"bigquery", "duckdb"})
# Backends whose single connection cannot run queries from several threads at once.
_SERIAL_CONNECTION_TYPES = frozenset({"duckdb", "mssql", "fabric"})


class _SyncConnectionPool:
    """Provide one connection per worker thread for DB-API backends and close all on shutdown."""

    def __init__(self, db_config: AnyDatabaseConfig, main_conn: BaseBackend) -> None:
        self._db_config = db_config
        self._main_conn = main_conn
        self._main_thread_id = threading.get_ident()
        self._share_single = _shares_one_connection(db_config)
        self._local = threading.local()
        self._lock = threading.Lock()
        self._opened: dict[int, BaseBackend] = {id(main_conn): main_conn}

    def get(self) -> BaseBackend:
        if self._share_single or threading.get_ident() == self._main_thread_id:
            return self._main_conn
        worker_conn: BaseBackend | None = getattr(self._local, "conn", None)
        if worker_conn is None:
            worker_conn = self._db_config.connect()
            self._local.conn = worker_conn
            with self._lock:
                self._opened[id(worker_conn)] = worker_conn
        return worker_conn

    def close_all(self) -> None:
        with self._lock:
            connections = list(self._opened.values())
            self._opened.clear()
        for connection in connections:
            try:
                connection.disconnect()
            except Exception:
                pass


def _list_schema_tables(
    conn_pool: _SyncConnectionPool,
    schema: str,
) -> tuple[str, list[str] | None, float, Exception | None]:
    t_list = time.monotonic()
    try:
        tables = conn_pool.get().list_tables(database=schema)
        return schema, tables, time.monotonic() - t_list, None
    except Exception as exc:
        return schema, None, time.monotonic() - t_list, exc


def _filter_templates_by_config(templates: list[str], db_config: AnyDatabaseConfig) -> list[str]:
    """Keep only templates whose stem matches the configured templates."""
    allowed = {a.value for a in db_config.templates}
    return [t for t in templates if Path(t).stem.replace(".md", "") in allowed]


def _matches_selection(schema: str, table: str, select: list[str]) -> bool:
    """Check if a schema.table matches any of the `--select` patterns.

    A pattern selects a single table when it matches the full `schema.table`
    name, or a whole schema when it matches every table beneath it (so
    `analytics` selects `analytics.*`). Matching is case-insensitive (database
    identifiers like Snowflake's are returned uppercased) and supports glob
    wildcards, so `staging.dim_*` selects every `dim_*` table in `staging`.

    Use the schema name as it appears in the sync output, including any catalog
    prefix (e.g. `catalog.analytics`) for databases that qualify schemas.
    """
    full_name = f"{schema}.{table}".lower()
    for pattern in select:
        pattern = pattern.lower()
        if fnmatch.fnmatch(full_name, pattern) or fnmatch.fnmatch(full_name, f"{pattern}.*"):
            return True
    return False


def _database_folders_for(items: list[Any], configured_databases: list[Any]) -> list[str]:
    """Resolve folders against every configured database so a filtered sync writes to the same folders."""
    folders = get_database_folder_names(configured_databases)
    return [folders[configured_databases.index(db)] for db in items]


def _shares_one_connection(db_config: AnyDatabaseConfig) -> bool:
    """Reuse the main connection so an interactive sign-in prompts the user once per sync."""
    return db_config.type in _SHARED_CONNECTION_TYPES or db_config.signs_in_interactively()


def _syncs_tables_sequentially(db_config: AnyDatabaseConfig) -> bool:
    return _shares_one_connection(db_config) and db_config.type in _SERIAL_CONNECTION_TYPES


def _table_pool_for(db_config: AnyDatabaseConfig, pool: Executor) -> Executor | None:
    """Keep tables sequential when their one shared connection cannot serve concurrent queries."""
    return None if _syncs_tables_sequentially(db_config) else pool


def _database_executor_for(
    db_config: AnyDatabaseConfig,
    pool: Executor,
    coordinator_pool: Executor,
) -> Executor:
    """Count a sequential database as one worker while other databases coordinate table tasks separately."""
    return pool if _syncs_tables_sequentially(db_config) else coordinator_pool


def _fmt_duration(seconds: float) -> str:
    """Format seconds into a human-readable duration."""
    if seconds < 1:
        return f"{seconds * 1000:.0f}ms"
    if seconds < 60:
        return f"{seconds:.1f}s"
    minutes = int(seconds // 60)
    secs = seconds % 60
    return f"{minutes}m{secs:.0f}s"


def _fmt_error(error: Exception) -> str:
    """Escape exception text before passing it through Rich markup rendering."""
    return escape(str(error))


def _placeholder_for_failed_render(
    table: str,
    template_name: str,
    output_file: Path,
    error: Exception,
    log: Callable[[str], None],
) -> str | None:
    """Decide what to write when a template fails: keep a previous file, else a short placeholder.

    The error text is never written as if it were content so the agent does not
    read a provider error as a table summary.
    """
    if output_file.exists():
        log(f"    [dim]↩ keeping previous {output_file.name}[/dim]")
        return None
    reason = str(error).splitlines()[0] if str(error) else error.__class__.__name__
    return f"# {table}\n\n{_failed_render_notice(template_name)} {reason}\n"


def _failed_render_notice(template_name: str) -> str:
    return f"{template_name} not generated:"


def _is_failed_render_placeholder(output_file: Path) -> bool:
    try:
        return _failed_render_notice(output_file.stem) in read_text(output_file)
    except (OSError, UnicodeError):
        return False


def _query_history_dialect(database_type: str) -> str | None:
    if database_type == "duckdb":
        return None
    return SQLGLOT_DIALECTS.get(database_type, database_type)


def _fetch_query_history(db_config: DatabaseConfig, conn: BaseBackend) -> list[str]:
    """Fetch query history over the already-open sync connection.

    Reusing the sync connection keeps history fetching on the same credentials
    that sync uses for context (important for auth modes where runtime
    execution uses different credentials, e.g. Redshift Azure Entra ID).
    """
    days = db_config.query_history_days or 30
    history_sql = db_config.get_query_history_sql(days)
    if not history_sql:
        UI.print("  [yellow]⚠[/yellow] [dim]Query history not supported for this database type[/dim]")
        return []

    try:
        cursor = conn.raw_sql(history_sql)  # type: ignore[union-attr]
        queries = _extract_query_texts(cursor)
        fetched = len(queries)
        queries = db_config.filter_query_history(queries)
        excluded = fetched - len(queries)
        suffix = f" [dim](excluded {excluded} via query_history_exclude_patterns)[/dim]" if excluded else ""
        UI.print(f"  [dim]Fetched[/dim] [bold]{fetched}[/bold] [dim]queries for history analysis[/dim]{suffix}")
        return queries
    except Exception as e:
        UI.print(f"  [yellow]⚠[/yellow] [dim]Failed to fetch query history:[/dim] {_fmt_error(e)}")
        return []


def _extract_query_texts(cursor: Any) -> list[str]:
    """Extract query_text column values from a backend cursor or result object."""
    df = _cursor_to_dataframe(cursor)
    if df is not None:
        col = "query_text" if "query_text" in df.columns else df.columns[0]
        return df[col].dropna().astype(str).tolist()

    if hasattr(cursor, "result_rows") and hasattr(cursor, "column_names"):
        columns = list(cursor.column_names)
        return _pick_query_texts(columns, cursor.result_rows)

    if hasattr(cursor, "description") and cursor.description is not None and hasattr(cursor, "fetchall"):
        columns = [desc[0] for desc in cursor.description]
        return _pick_query_texts(columns, cursor.fetchall())

    raise TypeError(f"Unsupported raw_sql result type: {type(cursor).__name__}")


def _cursor_to_dataframe(cursor: Any):
    """Return a pandas DataFrame from backends that expose a native converter, else None."""
    if hasattr(cursor, "fetchdf"):
        return cursor.fetchdf()
    if hasattr(cursor, "to_dataframe"):
        return cursor.to_dataframe()
    if hasattr(cursor, "to_pandas"):
        return cursor.to_pandas()
    return None


def _pick_query_texts(columns: list[str], rows: Any) -> list[str]:
    idx = columns.index("query_text") if "query_text" in columns else 0
    return [str(row[idx]) for row in rows if row[idx] is not None]


def _should_refresh(
    output_file: Path,
    refresh_config: RefreshConfig,
) -> bool:
    """Decide whether a template should be refreshed based on its policy."""

    policy = refresh_config.refresh_policy
    if not output_file.exists() or policy == ProfilingRefreshPolicy.ALWAYS:
        return True
    if _is_failed_render_placeholder(output_file):
        return True
    if policy == ProfilingRefreshPolicy.ONCE:
        return False
    if policy == ProfilingRefreshPolicy.INTERVAL:
        try:
            content = read_text(output_file)
            match = re.search(r"\*\*Computed at:\*\*\s*`([^`]+)`", content, re.IGNORECASE)
            if match:
                computed_at_str = match.group(1)
                computed_at = datetime.fromisoformat(computed_at_str)
                if computed_at.tzinfo is None:
                    computed_at = computed_at.replace(tzinfo=timezone.utc)
                age = datetime.now(timezone.utc) - computed_at
                return age > timedelta(days=refresh_config.interval_days)
        except Exception:
            return True

    return True


def _save_column_catalog(
    state: DatabaseSyncState,
    db_config: AnyDatabaseConfig,
    database_folder: str,
    project_path: Path,
    partial: bool,
    preserved_schemas: Collection[str] = (),
    preserved_tables: Collection[tuple[str, str]] = (),
) -> None:
    path = column_catalog_path(project_path, db_config.type, database_folder)
    existing = load_column_catalog(path)
    synced = {
        schema: {table: catalog_columns(columns) for table, columns in tables.items()}
        for schema, tables in state.synced_columns.items()
    }
    write_column_catalog(
        path,
        merge_column_catalog(existing, synced, partial, preserved_schemas, preserved_tables),
    )


def sync_database(
    db_config: AnyDatabaseConfig,
    base_path: Path,
    progress: Progress,
    project_path: Path | None = None,
    llm_config: LLMConfig | None = None,
    db_folder: str | None = None,
    nao_ctx: NaoContext | None = None,
    select: list[str] | None = None,
    pool: Executor | None = None,
    rules_file: str | None = None,
) -> DatabaseSyncState:
    """Sync a single database by rendering all database templates for each table.

    When `select` is provided, only schemas/tables matching the patterns are
    synced (applied on top of the config include/exclude filters).

    When `pool` is provided, tables render on it concurrently and their results
    are applied in table order.
    """
    engine = get_template_engine(project_path, llm_config=llm_config)
    templates = _filter_templates_by_config(engine.list_templates(TEMPLATE_PREFIX), db_config)

    has_query_history = DatabaseTemplate.QUERY_HISTORY in db_config.templates
    context_project_path = project_path if project_path is not None else base_path.parent
    project_rules = _load_project_rules_for_summary(db_config, context_project_path, rules_file)

    t_connect = time.monotonic()
    conn = db_config.connect()
    conn_pool = _SyncConnectionPool(db_config, conn)
    list_futures: list[Future[tuple[str, list[str] | None, float, Exception | None]]] = []
    table_futures: dict[str, list[Future[RenderedTable]]] = {}
    try:
        UI.print(
            f"  [dim]Connected to[/dim] [bold]{db_config.name}[/bold] "
            f"[dim]({_fmt_duration(time.monotonic() - t_connect)})[/dim]"
        )

        raw_queries: list[str] = []
        if has_query_history:
            raw_queries = _fetch_query_history(db_config, conn)

        if db_folder is None:
            db_folder = get_database_folder_names([db_config])[0]
        db_path = base_path / f"type={db_config.type}" / db_folder
        state = DatabaseSyncState(db_path=db_path)

        t_schemas = time.monotonic()
        schemas = db_config.get_schemas(conn)
        UI.print(
            f"  [dim]Found[/dim] [bold]{len(schemas)}[/bold] "
            f"[dim]schemas ({_fmt_duration(time.monotonic() - t_schemas)})[/dim]"
        )

        schema_task = progress.add_task(
            f"[dim]{db_config.name}[/dim]",
            total=len(schemas),
        )

        total_errors = 0

        schema_tables: dict[str, list[str]] = {}
        empty_schemas: list[str] = []
        failed_schemas: set[str] = set()
        failed_tables: set[tuple[str, str]] = set()

        if pool is not None and len(schemas) > 1:
            list_futures = [pool.submit(_list_schema_tables, conn_pool, schema) for schema in schemas]
            schema_listings = [future.result() for future in list_futures]
        else:
            schema_listings = [_list_schema_tables(conn_pool, schema) for schema in schemas]

        for schema, all_tables, list_elapsed, list_error in schema_listings:
            if list_error is not None or all_tables is None:
                UI.print(
                    f"  [yellow]⚠[/yellow] [dim]Skipping schema[/dim] {schema}: {_fmt_error(list_error or RuntimeError('list_tables failed'))}"
                )
                failed_schemas.add(schema)
                progress.update(schema_task, advance=1)
                continue

            if not all_tables:
                empty_schemas.append(schema)

            tables = [
                t
                for t in all_tables
                if db_config.matches_pattern(schema, t) and (not select or _matches_selection(schema, t, select))
            ]

            if tables:
                list_dur = _fmt_duration(list_elapsed)
                UI.print(
                    f"  [cyan]▸ {schema}[/cyan] [dim]— {len(tables)} tables "
                    f"(of {len(all_tables)} total, listed in {list_dur})[/dim]"
                )
            schema_tables[schema] = tables

        if schemas and len(failed_schemas) == len(schemas):
            raise RuntimeError(
                f"Unable to inspect any of the {len(schemas)} discovered schemas. "
                "Check the configured role's permissions and database settings."
            )

        if empty_schemas and len(empty_schemas) + len(failed_schemas) == len(schemas):
            UI.print(
                f"  [yellow]⚠[/yellow] [dim]No tables listed in[/dim] {', '.join(empty_schemas)} "
                "[dim]- check that this user can see the tables of these schemas[/dim]"
            )

        db_config.prepare_sync_metadata(conn, schema_tables, pool)

        query_access_failure: Exception | None = None
        try:
            query_access_errors = db_config.get_table_query_access_errors(conn, schema_tables, pool)
        except TableQueryAccessProbeError as error:
            query_access_errors = error.access_errors
            query_access_failure = error.cause
        discovered_table_count = sum(len(tables) for tables in schema_tables.values())
        denied_tables = set(query_access_errors)

        if denied_tables:
            state.tables_access_denied = len(denied_tables)
            cleanup_inaccessible_tables(state.db_path, denied_tables, verbose=True)
            remove_column_catalog_tables(
                column_catalog_path(context_project_path, db_config.type, db_folder),
                denied_tables,
            )

        if query_access_failure is not None:
            raise query_access_failure

        if discovered_table_count and len(denied_tables) == discovered_table_count:
            raise RuntimeError(
                f"Query access denied for all {discovered_table_count} discovered tables. "
                "The configured BigQuery identity can discover table metadata but cannot query table data. "
                "Check bigquery.tables.getData on the selected tables and bigquery.jobs.create on the query project."
            )

        if denied_tables:
            schema_tables = {
                schema: [table for table in tables if (schema, table) not in denied_tables]
                for schema, tables in schema_tables.items()
            }
            UI.print(
                f"  [yellow]⚠ Query access denied for {len(denied_tables)} of "
                f"{discovered_table_count} discovered tables; inaccessible tables were skipped[/yellow]"
            )
            for (schema, table), error in sorted(query_access_errors.items()):
                UI.print(f"    [yellow]•[/yellow] [dim]{escape(schema)}.{escape(table)}:[/dim] {escape(error)}")

        selected_tables = [(schema, table) for schema, tables in schema_tables.items() for table in tables]

        usage_stats: dict[str, TableUsageStats] = {}
        if has_query_history and raw_queries and selected_tables:
            usage_stats = compute_table_usage(
                raw_queries, selected_tables, dialect=_query_history_dialect(db_config.type)
            )

        render = partial(
            render_table,
            db_config,
            conn,
            engine,
            templates,
            nao_ctx,
            db_path,
            usage_stats,
            project_rules,
            conn_pool=conn_pool if pool is not None else None,
        )
        if pool is not None:
            table_futures = {
                schema: [pool.submit(render, schema, table) for table in tables]
                for schema, tables in schema_tables.items()
            }

        for schema, tables in schema_tables.items():
            semantic_views = db_config.get_semantic_views(conn, schema)
            semantic_views = [
                sv
                for sv in semantic_views
                if db_config.matches_pattern(schema, sv["name"])
                and (not select or _matches_selection(schema, sv["name"], select))
            ]

            if not tables and not semantic_views:
                progress.update(schema_task, advance=1)
                continue

            schema_path = db_path / f"schema={schema}"
            schema_path.mkdir(parents=True, exist_ok=True)

            state.add_schema(schema)
            table_task = progress.add_task(
                f"    [cyan]{schema}[/cyan]",
                total=len(tables),
            )

            schema_errors = 0
            schema_start = time.monotonic()

            for index, table in enumerate(tables):
                progress.update(
                    table_task,
                    description=f"    [cyan]{schema}[/cyan] [dim]→ {table}[/dim]",
                )

                rendered = table_futures[schema][index].result() if pool is not None else render(schema, table)
                for message in rendered.messages:
                    UI.print(message)
                schema_errors += rendered.errors
                total_errors += rendered.errors
                if rendered.columns is None:
                    failed_tables.add((schema, table))
                state.add_table(schema, table, rendered.columns)
                progress.update(table_task, advance=1)

            progress.update(
                table_task,
                description=f"    [cyan]{schema}[/cyan]",
            )
            if tables:
                schema_dur = _fmt_duration(time.monotonic() - schema_start)
                error_suffix = f" [red]({schema_errors} errors)[/red]" if schema_errors else ""
                UI.print(
                    f"  [green]✓ {schema}[/green] [dim]— {len(tables)} tables synced in {schema_dur}{error_suffix}[/dim]"
                )

            if semantic_views:
                for sv in semantic_views:
                    sv_path = schema_path / f"semantic_view={sv['name']}"
                    sv_path.mkdir(parents=True, exist_ok=True)
                    content_parts = [f"# {sv['name']}\n"]
                    content_parts.append(
                        "This is a Snowflake **semantic view** — use this to understand the intended way to query and aggregate data.\n"
                    )
                    if sv.get("comment"):
                        content_parts.append(f"{sv['comment']}\n")
                    if sv.get("definition"):
                        content_parts.append("## Definition\n")
                        content_parts.append(f"```sql\n{sv['definition']}\n```\n")
                    (sv_path / "definition.md").write_text(
                        with_generated_marker("\n".join(content_parts)), encoding="utf-8"
                    )
                    state.add_table(schema, sv["name"])
                UI.print(f"  [green]✓ {schema}[/green] [dim]— {len(semantic_views)} semantic views synced[/dim]")

            progress.update(schema_task, advance=1)

        if total_errors:
            state.render_errors = total_errors
            UI.print(f"  [yellow]⚠ {total_errors} total errors during sync[/yellow]")

        _save_column_catalog(
            state,
            db_config,
            db_folder,
            context_project_path,
            partial=bool(select),
            preserved_schemas=failed_schemas,
            preserved_tables=failed_tables,
        )
        return state
    finally:
        pending_lists = list(list_futures)
        pending_tables = [future for futures in table_futures.values() for future in futures]
        for future in pending_lists:
            future.cancel()
        for future in pending_tables:
            future.cancel()
        wait(pending_lists)
        wait(pending_tables)
        db_config.clear_sync_metadata()
        conn_pool.close_all()


@dataclass
class RenderedTable:
    columns: list[dict[str, Any]] | None
    errors: int
    messages: list[str]


def render_table(
    db_config: AnyDatabaseConfig,
    conn: BaseBackend,
    engine: TemplateEngine,
    templates: list[str],
    nao_ctx: NaoContext | None,
    db_path: Path,
    usage_stats: dict[str, TableUsageStats],
    project_rules: str | None,
    schema: str,
    table: str,
    *,
    conn_pool: _SyncConnectionPool | None = None,
) -> RenderedTable:
    """Render every configured template for one table and return what the caller must apply and print.

    It writes only the files of this table, so it can run on a worker thread.
    """
    table_path = db_path / f"schema={schema}" / f"table={table}"
    table_path.mkdir(parents=True, exist_ok=True)
    ensure_annotations_file(table_path)
    messages: list[str] = []
    errors = 0

    active_conn = conn_pool.get() if conn_pool is not None else conn
    ctx = db_config.create_context(active_conn, schema, table)
    ctx.set_exclude_columns(db_config.exclude_columns)
    ctx.set_preview_max_value_length(db_config.preview_max_value_length)
    table_usage = usage_stats.get(f"{schema}.{table}", TableUsageStats())
    has_profiling = DatabaseTemplate.PROFILING in db_config.templates
    has_ai_summary = DatabaseTemplate.AI_SUMMARY in db_config.templates
    profiling_due = has_profiling and _should_refresh(
        table_path / "profiling.md",
        db_config.profiling,
    )
    summary_due = has_ai_summary and _should_refresh(
        table_path / "ai_summary.md",
        db_config.ai_summary,
    )
    profiling_data = ctx.profiling() if (profiling_due or (has_profiling and summary_due)) else None

    for template_name in templates:
        output_filename = Path(template_name).stem
        tpl_name = output_filename.replace(".md", "")
        output_file = table_path / output_filename

        extra_ctx: dict[str, Any] = {}
        if tpl_name == "query_history":
            extra_ctx["usage_stats"] = table_usage

        if tpl_name == "profiling":
            if not profiling_due:
                messages.append(
                    f"    [dim]⏭ {schema}.{table} profiling skipped "
                    f"(policy: {db_config.profiling.refresh_policy.value})[/dim]"
                )
                continue
            extra_ctx["profiling"] = profiling_data
        if tpl_name == "ai_summary":
            if not summary_due:
                messages.append(
                    f"    [dim]⏭ {schema}.{table} ai_summary skipped "
                    f"(policy: {db_config.ai_summary.refresh_policy.value})[/dim]"
                )
                continue
            extra_ctx["profiling"] = profiling_data
            extra_ctx["computed_at"] = datetime.now(timezone.utc).isoformat()
            extra_ctx["project_rules"] = project_rules
            extra_ctx["table_annotations"] = _load_table_annotations_for_summary(table_path, messages)

        t_render = time.monotonic()
        try:
            content: str | None = engine.render(
                template_name,
                db=ctx,
                table_name=table,
                dataset=schema,
                **({"nao": nao_ctx} if nao_ctx else {}),
                **extra_ctx,
            )
            render_dur = time.monotonic() - t_render
            if render_dur > 5:
                messages.append(
                    f"    [yellow]⏱[/yellow] [dim]{schema}.{table}[/dim] "
                    f"[yellow]{tpl_name}[/yellow] [dim]took {_fmt_duration(render_dur)}[/dim]"
                )
        except Exception as e:
            render_dur = time.monotonic() - t_render
            errors += 1
            messages.append(
                f"    [bold red]✗[/bold red] [dim]{schema}.{table}[/dim] "
                f"[red]{tpl_name}[/red] [dim]failed after "
                f"{_fmt_duration(render_dur)}:[/dim] {_fmt_error(e)}"
            )
            content = _placeholder_for_failed_render(table, tpl_name, output_file, e, messages.append)

        if content is not None:
            output_file.write_text(with_generated_marker(content), encoding="utf-8")

    return RenderedTable(columns=ctx.all_columns(), errors=errors, messages=messages)


def _load_project_rules_for_summary(
    db_config: AnyDatabaseConfig, project_path: Path, rules_file: str | None
) -> str | None:
    if DatabaseTemplate.AI_SUMMARY not in db_config.templates:
        return None
    warnings: list[str] = []
    project_rules = load_project_rules(project_path, rules_file, warnings.append)
    for warning in warnings:
        UI.print(_format_summary_guidance_warning(warning))
    return project_rules


def _load_table_annotations_for_summary(table_path: Path, messages: list[str]) -> str | None:
    warnings: list[str] = []
    table_annotations = load_table_annotations(table_path, warnings.append)
    messages.extend(_format_summary_guidance_warning(warning) for warning in warnings)
    return table_annotations


def _format_summary_guidance_warning(warning: str) -> str:
    return f"    [yellow]⚠[/yellow] [dim]{escape(warning)}[/dim]"


class DatabaseSyncProvider(SyncProvider):
    """Provider for syncing database schemas to markdown documentation."""

    def __init__(self) -> None:
        self._nao_config: NaoConfig | None = None

    @property
    def name(self) -> str:
        return "Databases"

    @property
    def emoji(self) -> str:
        return "🗄️"

    @property
    def default_output_dir(self) -> str:
        return "databases"

    def pre_sync(self, config: NaoConfig, output_path: Path) -> None:
        self._nao_config = config
        cleanup_stale_databases(config.databases, output_path, verbose=True)

    def get_items(self, config: NaoConfig) -> list[AnyDatabaseConfig]:
        return config.databases

    def sync(
        self,
        items: list[Any],
        output_path: Path,
        project_path: Path | None = None,
        *,
        threads: int = 1,
        select: list[str] | None = None,
    ) -> SyncResult:
        if not items:
            UI.print("\n[dim]No databases configured[/dim]")
            return SyncResult(provider_name=self.name, items_synced=0)

        total_datasets = 0
        total_tables = 0
        total_removed = 0
        total_render_errors = 0
        total_access_denied = 0
        sync_states: list[DatabaseSyncState] = []
        failures: list[str] = []

        nao_ctx = create_nao_context(self._nao_config, project_path=project_path) if self._nao_config else None
        llm_config = self._nao_config.llm if self._nao_config else None
        rules_file = self._nao_config.rules_file if self._nao_config else None

        UI.print(f"\n[bold cyan]{self.emoji}  Syncing {self.name}[/bold cyan]")
        UI.print(f"[dim]Location:[/dim] {output_path.absolute()}")

        for db in items:
            template_names = [t.value for t in db.templates]
            UI.print(f"[dim]{escape(db.name)}:[/dim] {', '.join(template_names)}")
        if threads > 1:
            UI.print(f"[dim]Threads:[/dim] {threads}")
        if select:
            UI.print(f"[dim]Select:[/dim] {', '.join(select)} [dim](stale cleanup skipped)[/dim]")
        UI.print()

        sync_start = time.monotonic()

        with Progress(
            SpinnerColumn(style="dim"),
            TextColumn("[progress.description]{task.description}"),
            BarColumn(bar_width=30, style="dim", complete_style="cyan", finished_style="green"),
            MofNCompleteColumn(),
            TaskProgressColumn(),
            TimeElapsedColumn(),
            console=console,
            transient=False,
        ) as progress:
            configured_databases = self._nao_config.databases if self._nao_config else items
            db_folders = _database_folders_for(items, configured_databases)
            if threads <= 1:
                for db, db_folder in zip(items, db_folders, strict=False):
                    try:
                        state = sync_database(
                            db,
                            output_path,
                            progress,
                            project_path,
                            llm_config,
                            db_folder=db_folder,
                            nao_ctx=nao_ctx,
                            select=select,
                            rules_file=rules_file,
                        )
                        sync_states.append(state)
                        total_datasets += state.schemas_synced
                        total_tables += state.tables_synced
                        total_render_errors += state.render_errors
                        total_access_denied += state.tables_access_denied
                    except Exception as e:
                        failures.append(f"{db.name}: {e}")
                        UI.print(f"[bold red]✗[/bold red] Failed to sync {escape(db.name)}: {_fmt_error(e)}")
            else:
                with (
                    ThreadPoolExecutor(max_workers=threads) as pool,
                    ThreadPoolExecutor(max_workers=min(threads, len(items))) as coordinator_pool,
                ):
                    database_futures = [
                        _database_executor_for(db, pool, coordinator_pool).submit(
                            sync_database,
                            db,
                            output_path,
                            progress,
                            project_path,
                            llm_config,
                            db_folder=db_folder,
                            nao_ctx=nao_ctx,
                            select=select,
                            pool=_table_pool_for(db, pool),
                            rules_file=rules_file,
                        )
                        for db, db_folder in zip(items, db_folders, strict=False)
                    ]
                    for db, future in zip(items, database_futures, strict=False):
                        try:
                            state = future.result()
                            sync_states.append(state)
                            total_datasets += state.schemas_synced
                            total_tables += state.tables_synced
                            total_render_errors += state.render_errors
                            total_access_denied += state.tables_access_denied
                        except Exception as e:
                            failures.append(f"{db.name}: {e}")
                            UI.print(f"[bold red]✗[/bold red] Failed to sync {escape(db.name)}: {_fmt_error(e)}")

        if not select:
            for state in sync_states:
                removed = cleanup_stale_paths(state, verbose=True)
                total_removed += removed

        total_dur = _fmt_duration(time.monotonic() - sync_start)
        summary = f"{total_tables} tables across {total_datasets} datasets in {total_dur}"
        if total_removed > 0:
            summary += f", {total_removed} stale removed"
        if total_render_errors > 0:
            summary += f", {total_render_errors} files not generated"
        if total_access_denied > 0:
            summary += f", {total_access_denied} skipped (access denied)"

        error = None
        if failures:
            database_label = "database" if len(failures) == 1 else "databases"
            error = f"Failed to sync {len(failures)} {database_label}: {'; '.join(failures)}"

        return SyncResult(
            provider_name=self.name,
            items_synced=total_tables,
            details={
                "datasets": total_datasets,
                "tables": total_tables,
                "removed": total_removed,
            },
            summary=summary,
            error=error,
        )
