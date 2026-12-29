import asyncio
import hashlib
import json
import os
import secrets
import sys
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable, Iterable, Sequence
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass, field
from datetime import date, datetime
from decimal import Decimal, localcontext
from math import fsum, isfinite, isinf
from pathlib import Path
from typing import Annotated, Any, TypeVar

import numpy as np
import pandas as pd
import uvicorn
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, ValidationError
from pydantic_core import to_json, to_jsonable_python
from sqlglot import exp

__all__ = ["BlockedRowAccessTable", "EnforcedRowSecurity", "PredicateRowAccessTable"]

load_dotenv()

fastapi_path = Path(__file__).resolve().parent
cli_path = fastapi_path.parent.parent.parent / "cli"
sys.path.insert(0, str(fastapi_path))
sys.path.insert(0, str(cli_path))

from api_models import (  # noqa: E402
    BlockedRowAccessTable,
    ColumnSecurity,
    EnforcedRowSecurity,
    ExecuteSQLRequest,
    ExecuteSQLResponse,
    HealthResponse,
    ListBoardsRequest,
    PredicateRowAccessTable,
    QueryTag,
    RenderBoardRequest,
    RowSecurity,
    TableAccess,
    TableTotalsOptions,
    TableTotalsOptionsRequest,
    TableTotalsRequest,
    TableTotalsResult,
    ValidateRowPredicateRequest,
    ValidateRowPredicateResponse,
    ValidateSQLResponse,
)
from nao_core.cloud import is_nao_cloud  # noqa: E402
from nao_core.commands.sync.cleanup import get_database_folder_names  # noqa: E402
from nao_core.config import NaoConfig, NaoConfigError  # noqa: E402
from nao_core.config.databases.allow_listed_only_guard import (  # noqa: E402
    AllowListedOnlyGuardError,
    clear_allowed_context_tables_cache,
    enforce_allow_listed_only,
    query_references_base_tables,
)
from nao_core.config.databases.base import DatabaseConfig, TabularResult  # noqa: E402
from nao_core.config.databases.bigquery import (  # noqa: E402
    BigQueryConfig,
    BigQueryServiceAccountRequired,
)
from nao_core.config.databases.column_access import (  # noqa: E402
    ColumnAccessError,
    validate_column_access,
)
from nao_core.config.databases.column_catalog import clear_column_catalog_cache  # noqa: E402
from nao_core.config.databases.duckdb import DuckDBConfig  # noqa: E402
from nao_core.config.databases.ducklake import DuckLakeConfig  # noqa: E402
from nao_core.config.databases.query_guard import (  # noqa: E402
    SQLGLOT_DIALECTS,
    LiveSchemaMetadataCache,
    parse_query,
)
from nao_core.config.databases.result_totals import (  # noqa: E402
    ResultTotalsPlan,
    build_result_totals_sql,
    plan_result_totals,
)
from nao_core.config.databases.row_security_guard import (  # noqa: E402
    RowSecurityGuardError,
    RowSecurityPolicy,
    enforce_row_security,
    validate_row_security_predicate,
)
from nao_core.config.databases.snowflake import SnowflakeConfig  # noqa: E402
from nao_core.config.secrets import (  # noqa: E402
    extract_env_references,
    has_remote_secret_reference,
    remote_secret_cache_ttl,
)
from nao_core.context import get_context_provider  # noqa: E402
from nao_core.semantic_layer import (  # noqa: E402
    MetricFlowSemanticLayer,
    SemanticLayerError,
    SemanticLayerUnavailableError,
    SemanticQuery,
    SemanticQueryError,
    load_sum_measure_columns,
    metricflow_dialect_for,
    runtime_manifest_path,
)
from warehouse_provisioning import (  # noqa: E402
    ConfluenceContextValidationError,
    NotionContextValidationError,
    infer_warehouse_error_fields,
    prepare_warehouse_config,
    validate_confluence_context,
    validate_notion_context,
    validate_warehouse_credentials,
)

port = int(os.environ.get("PORT", 8005))

# Global scheduler instance
scheduler = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage application lifespan - setup scheduler on startup."""
    global scheduler
    stop_pool_sweep = _start_idle_connection_sweep()

    # Setup periodic refresh if configured
    refresh_schedule = os.environ.get("NAO_REFRESH_SCHEDULE")
    if refresh_schedule:
        from apscheduler.schedulers.asyncio import AsyncIOScheduler
        from apscheduler.triggers.cron import CronTrigger

        scheduler = AsyncIOScheduler()

        try:
            trigger = CronTrigger.from_crontab(refresh_schedule)
            scheduler.add_job(
                _refresh_context_task,
                trigger,
                id="context_refresh",
                name="Periodic context refresh",
            )
            scheduler.start()
            print(f"[Scheduler] Periodic refresh enabled: {refresh_schedule}")
        except ValueError as e:
            print(f"[Scheduler] Invalid cron expression '{refresh_schedule}': {e}")

    yield

    # Shutdown scheduler and pooled warehouse connections
    if scheduler:
        scheduler.shutdown(wait=False)
    stop_pool_sweep()
    _CONNECTION_POOL.close_all()
    _CONFIG_CACHE.clear()


async def _refresh_context_task():
    """Background task for scheduled context refresh."""
    try:
        provider = get_context_provider()
        updated = await asyncio.to_thread(provider.refresh)
        if updated:
            print(f"[Scheduler] Context refreshed at {datetime.now().isoformat()}")
        else:
            print(
                f"[Scheduler] Context already up-to-date at {datetime.now().isoformat()}"
            )
    except Exception as e:
        print(f"[Scheduler] Failed to refresh context: {e}")


app = FastAPI(lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class CompileSemanticQueryRequest(BaseModel):
    nao_project_folder: str
    metrics: list[str]
    group_by: list[str] = []
    where: list[str] = []
    order_by: list[str] = []
    limit: int | None = None
    start_time: str | None = None
    end_time: str | None = None
    env_vars: dict[str, str] | None = None


class CompileSemanticQueryResponse(BaseModel):
    sql: str
    database_id: str
    dialect: str


class SemanticLayerCatalogRequest(BaseModel):
    nao_project_folder: str
    env_vars: dict[str, str] | None = None


class SemanticLayerMetric(BaseModel):
    name: str
    label: str | None
    description: str | None
    dimensions: list[str]


class SemanticLayerDimension(BaseModel):
    name: str
    type: str
    granularity: str | None
    description: str | None


class SemanticLayerCatalogResponse(BaseModel):
    metrics: list[SemanticLayerMetric]
    dimensions: list[SemanticLayerDimension]


class PrepareWarehouseRequest(BaseModel):
    provider: str
    credentials: dict[str, object]


class PrepareWarehouseResponse(BaseModel):
    database_config: dict[str, object]
    env_vars: dict[str, str]


class WarehouseSchemaInventory(BaseModel):
    schema_name: str = Field(alias="schema", serialization_alias="schema")
    tables: list[str]


class ValidateWarehouseResponse(BaseModel):
    valid: bool
    schemas: list[WarehouseSchemaInventory]


class ValidateNotionRequest(BaseModel):
    api_key: str
    pages: list[str]


class ValidatedNotionPage(BaseModel):
    url: str
    title: str


class ValidateNotionResponse(BaseModel):
    valid: bool
    pages: list[ValidatedNotionPage]


class ValidateConfluenceRequest(BaseModel):
    base_url: str
    email: str
    api_token: str
    pages: list[str]


class ValidateConfluenceResponse(BaseModel):
    valid: bool
    pages: list[ValidatedNotionPage]


_FileSig = tuple[int, int, int, int]
_MAX_CONFIG_CACHE_ENTRIES = 128
_POOL_MAX_IDLE_PER_KEY = 4
_POOL_MAX_KEYS = 64
_POOL_IDLE_TTL_SECONDS = 300.0
_POOL_MAX_AGE_SECONDS = 1800.0
_POOL_SWEEP_INTERVAL_SECONDS = 60.0
_RACY_FILE_WINDOW_NS = 2_000_000_000

_RunResult = TypeVar("_RunResult")
_GUARD_ERRORS = (AllowListedOnlyGuardError, ColumnAccessError, RowSecurityGuardError)
_CONNECTION_ERROR_SUBSTRINGS = (
    "closed",
    "broken pipe",
    "connection reset",
    "connection refused",
    "connection aborted",
    "server closed the connection",
    "terminating connection",
    "lost connection",
    "not connected",
    "session expired",
    "session no longer exists",
    "eof",
    "socket",
    "ssl",
    "timed out",
    "timeout",
    "transport",
    "disconnected",
)


def _stat_file(path: Path) -> _FileSig | None:
    try:
        st = os.stat(path)
    except OSError:
        return None
    return (st.st_ino, st.st_mtime_ns, st.st_ctime_ns, st.st_size)


def _changed_since(file_sigs: tuple[tuple[Path, _FileSig | None], ...], started_ns: int) -> bool:
    """A `from_file` is only known once loaded, so its signature is taken after the load read it.

    One changed around the load, allowing for coarse filesystem timestamps, may hold other content than the
    one loaded, so the config is not cached then.
    """
    threshold_ns = started_ns - _RACY_FILE_WINDOW_NS
    return any(sig is not None and max(sig[1], sig[2]) >= threshold_ns for _, sig in file_sigs)


def _safe_disconnect(conn: Any) -> None:
    try:
        conn.disconnect()
    except Exception:
        pass


def _is_connection_error(error: Exception) -> bool:
    if isinstance(error, (ConnectionError, TimeoutError, EOFError, BrokenPipeError)):
        return True
    name = type(error).__name__.lower()
    if any(token in name for token in ("operationalerror", "interfaceerror", "connection", "timeout", "disconnect")):
        return True
    message = str(error).lower()
    return any(token in message for token in _CONNECTION_ERROR_SUBSTRINGS)


@dataclass
class _CachedProjectConfig:
    config: NaoConfig
    config_sig: _FileSig
    file_ref_sigs: tuple[tuple[Path, _FileSig | None], ...]
    env_snapshot: tuple[tuple[str, str | None], ...]
    expires_at: float | None


class _ProjectConfigCache:
    """Thread-safe LRU cache for loaded NaoConfig instances validated by file mtimes and referenced env vars."""

    def __init__(self, max_entries: int = _MAX_CONFIG_CACHE_ENTRIES) -> None:
        self._max_entries = max_entries
        self._lock = threading.Lock()
        self._entries: OrderedDict[tuple[Any, ...], _CachedProjectConfig] = OrderedDict()

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()

    def get_or_load(self, project_path: Path, env_vars: dict[str, str] | None) -> NaoConfig:
        process_env = not is_nao_cloud()
        config_file = project_path / "nao_config.yaml"
        config_sig = _stat_file(config_file)
        if config_sig is None:
            config = NaoConfig.try_load(
                project_path,
                raise_on_error=True,
                extra_env=env_vars,
                process_env=process_env,
            )
            assert config is not None
            return config

        try_load_callable = getattr(NaoConfig.try_load, "__func__", NaoConfig.try_load)
        frozen_env = tuple(sorted(env_vars.items())) if env_vars else ()
        cache_key = (str(project_path.resolve()), process_env, frozen_env, id(try_load_callable))

        now = time.monotonic()
        with self._lock:
            cached = self._entries.get(cache_key)
        if cached is not None and self._is_valid(cached, config_sig, process_env, now):
            with self._lock:
                if cache_key in self._entries:
                    self._entries.move_to_end(cache_key)
            return cached.config

        raw_content: str | None = None
        try:
            raw_content = config_file.read_text(encoding="utf-8-sig")
        except OSError:
            pass
        env_snapshot: tuple[tuple[str, str | None], ...] = ()
        if raw_content is not None and process_env:
            env_snapshot = tuple((var, os.environ.get(var)) for var in sorted(extract_env_references(raw_content)))
        load_started_ns = time.time_ns()

        config = NaoConfig.try_load(
            project_path,
            raise_on_error=True,
            extra_env=env_vars,
            process_env=process_env,
        )
        assert config is not None

        if isinstance(config, NaoConfig):
            project_root = project_path.resolve()
            file_ref_sigs = tuple(
                (ref_path, _stat_file(ref_path))
                for ref_path in ((project_root / rel).resolve() for rel in config.file_references)
            )
            expires_at: float | None = None
            if raw_content is not None and has_remote_secret_reference(raw_content):
                ttl = remote_secret_cache_ttl()
                expires_at = (time.monotonic() + ttl) if ttl > 0 else 0.0
            if expires_at != 0.0 and not _changed_since(file_ref_sigs, load_started_ns):
                entry = _CachedProjectConfig(
                    config=config,
                    config_sig=config_sig,
                    file_ref_sigs=file_ref_sigs,
                    env_snapshot=env_snapshot,
                    expires_at=expires_at,
                )
                with self._lock:
                    self._entries[cache_key] = entry
                    self._entries.move_to_end(cache_key)
                    while len(self._entries) > self._max_entries:
                        self._entries.popitem(last=False)

        return config

    @staticmethod
    def _is_valid(
        entry: _CachedProjectConfig,
        config_sig: _FileSig,
        process_env: bool,
        now: float,
    ) -> bool:
        if entry.config_sig != config_sig:
            return False
        if entry.expires_at is not None and now >= entry.expires_at:
            return False
        if process_env:
            for var, expected in entry.env_snapshot:
                if os.environ.get(var) != expected:
                    return False
        for ref_path, expected_sig in entry.file_ref_sigs:
            if _stat_file(ref_path) != expected_sig:
                return False
        return True


@dataclass(slots=True)
class _PooledConnection:
    conn: Any
    created_at: float
    last_used: float


@dataclass
class _PoolBucket:
    idle: deque[_PooledConnection] = field(default_factory=deque)
    last_used: float = field(default_factory=time.monotonic)


class _WarehouseConnectionPool:
    """Thread-safe checkout/checkin warehouse connection pool with per-warehouse live schema TTL cache."""

    def __init__(
        self,
        *,
        max_idle_per_key: int = _POOL_MAX_IDLE_PER_KEY,
        max_keys: int = _POOL_MAX_KEYS,
        idle_ttl_seconds: float = _POOL_IDLE_TTL_SECONDS,
        max_age_seconds: float = _POOL_MAX_AGE_SECONDS,
    ) -> None:
        self._max_idle_per_key = max_idle_per_key
        self._max_keys = max_keys
        self._idle_ttl = idle_ttl_seconds
        self._max_age = max_age_seconds
        self._lock = threading.Lock()
        self._buckets: OrderedDict[tuple[Any, ...], _PoolBucket] = OrderedDict()

    @staticmethod
    def is_poolable(db_config: Any, *, for_validation: bool = False) -> bool:
        if not isinstance(db_config, DatabaseConfig):
            return False
        if not for_validation and db_config.requires_user_access_token():
            return False
        if isinstance(db_config, DuckDBConfig) and not DuckDBConfig._is_motherduck_path(db_config.path):
            return False
        if isinstance(db_config, DuckLakeConfig) and db_config.catalog.type in ("sqlite", "duckdb"):
            return False
        return True

    @staticmethod
    def _pool_key(db_config: DatabaseConfig) -> tuple[Any, ...]:
        serialized = json.dumps(
            db_config.model_dump(mode="json", by_alias=True),
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
        digest = hashlib.sha256(serialized).hexdigest()
        return (
            type(db_config).__qualname__,
            digest,
            id(type(db_config).connect),
            id(type(db_config).get_schemas),
            str(getattr(db_config, "_project_path", "") or ""),
        )

    def checkout(
        self, db_config: Any, *, for_validation: bool = False
    ) -> tuple[Any, bool, float, tuple[Any, ...] | None]:
        if not self.is_poolable(db_config, for_validation=for_validation):
            return db_config.connect(), False, time.monotonic(), None

        pool_key = self._pool_key(db_config)
        now = time.monotonic()
        expired: list[Any] = []
        reused_entry: _PooledConnection | None = None

        with self._lock:
            bucket = self._buckets.get(pool_key)
            if bucket is None:
                bucket = _PoolBucket(last_used=now)
                self._buckets[pool_key] = bucket
                while len(self._buckets) > self._max_keys:
                    _, evicted = self._buckets.popitem(last=False)
                    expired.extend(item.conn for item in evicted.idle)
                    evicted.idle.clear()
            else:
                self._buckets.move_to_end(pool_key)
                bucket.last_used = now
                while bucket.idle:
                    candidate = bucket.idle.pop()
                    if self._is_fresh(candidate, now):
                        reused_entry = candidate
                        break
                    expired.append(candidate.conn)

        for stale in expired:
            _safe_disconnect(stale)

        if reused_entry is not None:
            return reused_entry.conn, True, reused_entry.created_at, pool_key

        conn = db_config.connect()
        return conn, False, time.monotonic(), pool_key

    def checkin(
        self,
        pool_key: tuple[Any, ...] | None,
        conn: Any,
        *,
        created_at: float,
        healthy: bool,
    ) -> None:
        now = time.monotonic()
        if pool_key is None or not healthy or (now - created_at) > self._max_age or not _end_transaction(conn):
            _safe_disconnect(conn)
            return

        returned = False
        with self._lock:
            bucket = self._buckets.get(pool_key)
            if bucket is not None and len(bucket.idle) < self._max_idle_per_key:
                bucket.idle.append(_PooledConnection(conn=conn, created_at=created_at, last_used=now))
                bucket.last_used = now
                self._buckets.move_to_end(pool_key)
                returned = True

        if not returned:
            _safe_disconnect(conn)

    def close_idle(self) -> None:
        """Close the connections idle past their TTL, so none holds a warehouse session while the pool is unused."""
        now = time.monotonic()
        to_close: list[Any] = []
        with self._lock:
            for bucket in self._buckets.values():
                fresh = [item for item in bucket.idle if self._is_fresh(item, now)]
                to_close.extend(item.conn for item in bucket.idle if not self._is_fresh(item, now))
                bucket.idle = deque(fresh)
        for conn in to_close:
            _safe_disconnect(conn)

    def close_all(self) -> None:
        to_close: list[Any] = []
        with self._lock:
            for bucket in self._buckets.values():
                to_close.extend(item.conn for item in bucket.idle)
                bucket.idle.clear()
            self._buckets.clear()
        for conn in to_close:
            _safe_disconnect(conn)

    def _is_fresh(self, entry: _PooledConnection, now: float) -> bool:
        return (now - entry.last_used) <= self._idle_ttl and (now - entry.created_at) <= self._max_age


def _end_transaction(conn: Any) -> bool:
    """Roll back the transaction a driver without autocommit (pyodbc for MSSQL and Fabric, oracledb) leaves open.

    Each query otherwise keeps its transaction, and its locks, while the connection waits in the pool.
    """
    driver_connection = getattr(conn, "con", conn)
    if getattr(driver_connection, "autocommit", None) is not False:
        return True
    try:
        driver_connection.rollback()
        return True
    except Exception:
        return False


def _start_idle_connection_sweep(every_seconds: float = _POOL_SWEEP_INTERVAL_SECONDS) -> Callable[[], None]:
    stop = threading.Event()

    def sweep() -> None:
        while not stop.wait(every_seconds):
            try:
                _CONNECTION_POOL.close_idle()
            except Exception as error:
                print(f"[Pool] Idle connection sweep failed: {error}")

    threading.Thread(target=sweep, name="warehouse-pool-sweep", daemon=True).start()
    return stop.set


_CONFIG_CACHE = _ProjectConfigCache()
_CONNECTION_POOL = _WarehouseConnectionPool()


def clear_runtime_caches() -> None:
    """Clear all FastAPI runtime caches and close pooled warehouse connections."""
    _CONNECTION_POOL.close_all()
    _CONFIG_CACHE.clear()
    clear_column_catalog_cache()
    clear_allowed_context_tables_cache()


def _parse_shared_query(sql: str, db_config: Any):
    dialect = SQLGLOT_DIALECTS.get(db_config.type)
    if dialect is None:
        return None
    try:
        return parse_query(sql, dialect, ValueError)
    except Exception:
        return None


def _validate_sql(
    sql: str,
    db_config,
    project_path: Path,
    enforce_excluded_columns: bool,
    conn=None,
    group_allowed_tables: set[tuple[str, str]] | None = None,
    column_security_policies: dict[tuple[str, str], dict[str, Any]] | None = None,
    row_security_policies: dict[tuple[str, str], RowSecurityPolicy] | None = None,
    database_folder: str | None = None,
) -> str:
    needs_allow_listed = db_config.allow_listed_only or group_allowed_tables is not None
    needs_column_access = enforce_excluded_columns or bool(column_security_policies)
    needs_row_security = row_security_policies is not None
    if not (needs_allow_listed or needs_column_access or needs_row_security):
        return sql

    shared_expression = _parse_shared_query(sql, db_config)
    schema_cache = _request_schema_cache(needs_allow_listed, needs_row_security)

    validated_sql = enforce_allow_listed_only(
        sql,
        db_config,
        project_path,
        conn=conn,
        group_allowed_tables=group_allowed_tables,
        database_folder=database_folder,
        parsed_expression=shared_expression,
        schema_cache=schema_cache,
    )
    if needs_column_access:
        validated_sql = validate_column_access(
            validated_sql,
            db_config,
            project_path,
            database_folder,
            column_security_policies,
            enforce_static_exclusions=enforce_excluded_columns,
            parsed_expression=shared_expression,
        )
    validated_sql = enforce_row_security(
        validated_sql,
        db_config,
        row_security_policies,
        conn=conn,
        parsed_expression=shared_expression,
        schema_cache=schema_cache,
    )
    return validated_sql


def _request_schema_cache(needs_allow_listed: bool, needs_row_security: bool) -> LiveSchemaMetadataCache | None:
    """Guards resolve tables on live metadata so a newly created or protected table is never missed.

    This per-request cache only shares one lookup between the two guards.
    """
    return LiveSchemaMetadataCache(ttl_seconds=60.0) if needs_allow_listed and needs_row_security else None


def _can_use_tabular_execution(db_config: Any) -> bool:
    if not isinstance(db_config, DatabaseConfig):
        return False
    if "execute_sql" in db_config.__dict__:
        return False
    return type(db_config).execute_sql in (DatabaseConfig.execute_sql, SnowflakeConfig.execute_sql)


def _execute_on_connection(
    db_config: Any,
    sql: str,
    conn: Any,
    *,
    prefer_tabular: bool,
) -> TabularResult | pd.DataFrame:
    if prefer_tabular and _can_use_tabular_execution(db_config):
        return db_config.execute_sql_tabular(sql, conn=conn)
    return db_config.execute_sql(sql, conn=conn)


def _execute_sql_with_guards(
    sql: str,
    db_config,
    project_path: Path,
    enforce_excluded_columns: bool,
    group_allowed_tables: set[tuple[str, str]] | None,
    column_security_policies: dict[tuple[str, str], dict[str, Any]] | None,
    row_security_policies: dict[tuple[str, str], RowSecurityPolicy] | None,
    database_folder: str,
    query_tag: QueryTag | None,
    *,
    prefer_tabular: bool = False,
) -> TabularResult | pd.DataFrame:
    def validate_and_execute(conn: Any) -> TabularResult | pd.DataFrame:
        validated_sql = _validate_sql(
            sql,
            db_config,
            project_path,
            enforce_excluded_columns,
            conn=conn,
            group_allowed_tables=group_allowed_tables,
            column_security_policies=column_security_policies,
            row_security_policies=row_security_policies,
            database_folder=database_folder,
        )
        return _execute_on_connection(
            db_config, _tag_sql(validated_sql, query_tag), conn, prefer_tabular=prefer_tabular
        )

    return _run_on_pooled_connection(db_config, sql, validate_and_execute)


def _execute_sql_unguarded_pooled(
    db_config: Any,
    tagged_sql: str,
    *,
    prefer_tabular: bool,
) -> TabularResult | pd.DataFrame:
    if not _CONNECTION_POOL.is_poolable(db_config):
        if prefer_tabular and _can_use_tabular_execution(db_config):
            return db_config.execute_sql_tabular(tagged_sql)
        return db_config.execute_sql(tagged_sql)

    def execute(conn: Any) -> TabularResult | pd.DataFrame:
        return _execute_on_connection(db_config, tagged_sql, conn, prefer_tabular=prefer_tabular)

    return _run_on_pooled_connection(db_config, tagged_sql, execute)


def _run_on_pooled_connection(
    db_config: Any,
    sql: str,
    run: Callable[[Any], _RunResult],
    *,
    for_validation: bool = False,
) -> _RunResult:
    """Run on a pooled connection and replace a dead reused one once.

    Only a stateless read goes back to the pool, so session changes never reach a later request, and the
    statement is replayed only when it is such a read or when a guard failed on the dead connection before it ran.
    A validation never runs the statement itself, so its connection always goes back.
    """
    stateless_read = for_validation or _is_stateless_read(sql, db_config)
    conn, was_reused, created_at, pool_key = _CONNECTION_POOL.checkout(db_config, for_validation=for_validation)
    try:
        return _run_and_checkin(run, conn, created_at, pool_key, stateless_read)
    except Exception as error:
        if not (was_reused and pool_key is not None and _is_safe_to_replay(error, stateless_read)):
            raise
    fresh_conn = db_config.connect()
    return _run_and_checkin(run, fresh_conn, time.monotonic(), pool_key, stateless_read)


def _run_and_checkin(
    run: Callable[[Any], _RunResult],
    conn: Any,
    created_at: float,
    pool_key: tuple[Any, ...] | None,
    stateless_read: bool,
) -> _RunResult:
    healthy = False
    try:
        result = run(conn)
        healthy = stateless_read
        return result
    except _GUARD_ERRORS as error:
        healthy = not _is_guard_connection_failure(error)
        raise
    finally:
        _CONNECTION_POOL.checkin(pool_key, conn, created_at=created_at, healthy=healthy)


def _is_safe_to_replay(error: Exception, stateless_read: bool) -> bool:
    if isinstance(error, _GUARD_ERRORS):
        return _is_guard_connection_failure(error)
    return stateless_read and _is_connection_error(error)


def _is_guard_connection_failure(error: Exception) -> bool:
    cause = error.__cause__
    return isinstance(cause, Exception) and _is_connection_error(cause)


def _is_stateless_read(sql: str, db_config: Any) -> bool:
    """A single query whose every function SQLGlot knows as a pure one, so it can be replayed and its session reused.

    A function SQLGlot does not know (nextval, set_config, pg_advisory_lock, a UDF) may write or change the session,
    and so may Oracle and Snowflake `sequence.NEXTVAL`, which parses as a column. Locks and table hints hold the
    session's locks, `@v := ...` and `@@x` read or set session variables, and a MySQL `/*! ... */` comment runs
    code that SQLGlot drops as a comment.
    """
    if "/*!" in sql:
        return False
    expression = _parse_shared_query(sql, db_config)
    if expression is None or any(expression.find_all(*_SESSION_STATE_EXPRESSIONS)):
        return False
    return not any(column.name.casefold() == "nextval" for column in expression.find_all(exp.Column))


_SESSION_STATE_EXPRESSIONS = (
    exp.Into,
    exp.DML,
    exp.DDL,
    exp.Anonymous,
    exp.NextValueFor,
    exp.Lock,
    exp.WithTableHint,
    exp.PropertyEQ,
    exp.Parameter,
    exp.SessionParameter,
)


def _tag_sql(sql: str, query_tag: QueryTag | None) -> str:
    """Tag the query with a comment for the warehouse's query history, once validated so no guard rewrites it away.

    The text cannot close the comment or open a nested one, and the space after the opening delimiter
    keeps it from reading as a hint or as MySQL executable code.
    """
    if query_tag is None:
        return sql
    text = query_tag.comment.replace("*/", "* /").replace("/*", "/ *")
    comment = f"/* {text} */"
    if query_tag.position == "start":
        return f"{comment}\n{sql}"
    statement = sql.rstrip()
    if statement.endswith(";"):
        return f"{statement[:-1]}\n{comment};"
    return f"{statement}\n{comment}"


def _query_result_response(
    result: TabularResult | pd.DataFrame,
    dialect: str,
    extra_fields: dict[str, Any] | None = None,
) -> Response:
    """Results can hold hundreds of thousands of rows: serialize directly to JSON and skip response model validation."""
    rows: Iterable[Sequence[Any]]
    if isinstance(result, TabularResult):
        columns = [str(column) for column in result.columns]
        preserves_nan = set(columns)
        rows = result.rows
    else:
        columns = [str(column) for column in result.columns]
        preserves_nan = {
            column
            for column, dtype in zip(columns, result.dtypes, strict=True)
            if isinstance(dtype, pd.ArrowDtype)
        }
        column_values = [_column_values(result.iloc[:, index]) for index in range(len(columns))]
        rows = zip(*column_values)
    data = []
    non_finite_value_counts: dict[str, int] = {}
    non_finite_row_indexes: dict[str, list[int]] = {}
    exact_sums: dict[str, int | Decimal] = {}
    approximate_columns: set[str] = set()
    inexact_columns: set[str] = set()
    for row_index, row in enumerate(rows):
        record = dict(zip(columns, row))
        for column, raw_value in record.items():
            value = _json_value(raw_value)
            record[column] = value
            if isinstance(value, float) and not isfinite(value):
                # DataFrame drivers can use float NaN for SQL NULL, so only mark unambiguous cells.
                if column in preserves_nan or isinf(value) or isinstance(raw_value, Decimal):
                    non_finite_row_indexes.setdefault(column, []).append(row_index)
                if not (isinstance(raw_value, Decimal) and raw_value.is_finite()):
                    non_finite_value_counts[column] = non_finite_value_counts.get(column, 0) + 1
                    continue
            if raw_value is not None and raw_value is not pd.NA and column not in inexact_columns:
                exact_value = _exact_numeric_value(raw_value)
                if exact_value is None:
                    exact_sums.pop(column, None)
                    if isinstance(raw_value, (float, np.floating)) and isfinite(raw_value):
                        approximate_columns.add(column)
                    else:
                        inexact_columns.add(column)
                elif column not in approximate_columns:
                    exact_sums[column] = _add_exact(exact_sums.get(column, 0), exact_value)
        data.append(record)
    payload: dict[str, Any] = {
        "data": data,
        "row_count": len(data),
        "columns": columns,
        "dialect": dialect,
        "non_finite_value_counts": sorted(non_finite_value_counts.items()),
        "non_finite_row_indexes": sorted(non_finite_row_indexes.items()),
        "exact_column_sums": [(key, _format_exact_value(value)) for key, value in exact_sums.items()],
        "approximate_column_sums": [
            (column, total)
            for column in sorted(approximate_columns - inexact_columns)
            if (total := _sum_approximate_column(data, column, set(non_finite_row_indexes.get(column, ())))) is not None
        ],
    }
    if extra_fields:
        payload.update({key: _json_value(value) for key, value in extra_fields.items()})
    content = to_json(payload, inf_nan_mode="null")
    return Response(content=content, media_type="application/json")


def _exact_numeric_value(value: object) -> int | Decimal | None:
    if type(value) is int or (isinstance(value, np.integer) and not isinstance(value, np.timedelta64)):
        return int(value)
    if isinstance(value, Decimal) and value.is_finite():
        return value
    return None


def _add_exact(left: int | Decimal, right: int | Decimal) -> int | Decimal:
    if isinstance(left, int) and isinstance(right, int):
        return left + right
    left, right = Decimal(left), Decimal(right)
    precision = max(left.adjusted(), right.adjusted()) - min(left.as_tuple().exponent, right.as_tuple().exponent) + 2
    with localcontext(prec=precision):
        return left + right


def _format_exact_value(value: int | Decimal | None) -> str | None:
    if isinstance(value, Decimal):
        return format(value, "f")
    return str(value) if value is not None else None


def _sum_approximate_column(rows: list[dict[str, Any]], column: str, skipped_indexes: set[int]) -> str | None:
    try:
        total = fsum(
            value
            for index, row in enumerate(rows)
            if index not in skipped_indexes and (value := row[column]) is not None
        )
    except (OverflowError, ValueError):
        return None
    return _format_approximate_value(total)


def _format_approximate_value(value: object) -> str | None:
    if not isinstance(value, (float, np.floating)) or not isfinite(value):
        return None
    return format(Decimal(str(float(value))), "f")


def _column_values(column: pd.Series) -> list:
    """Python datetimes serialize natively but drop nanoseconds, which only `pd.Timestamp` keeps."""
    if pd.api.types.is_datetime64_any_dtype(column.dtype) and not column.dt.nanosecond.gt(0).any():
        return column.array.to_pydatetime().tolist()
    return column.tolist()


def _json_value(value: object) -> Any:
    """Convert SQL result values while preserving the response's date and binary formats."""
    if value is None or type(value) in (str, int, bool, float):
        return value
    if isinstance(value, dict):
        return {key: _json_value(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return [_json_value(item) for item in value]
    if value is pd.NA or value is pd.NaT:
        return None
    if isinstance(value, Decimal):
        return float(value) if value.is_finite() else float("nan")
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    if isinstance(value, np.datetime64):
        return None if np.isnat(value) else np.datetime_as_string(value)
    if isinstance(value, np.ndarray):
        if value.ndim == 0:
            return _json_value(value[()])
        return [_json_value(item) for item in value]
    if isinstance(value, np.floating):
        return float(value)
    if isinstance(value, np.generic):
        item = value.item()
        if not isinstance(item, np.generic):
            return _json_value(item)
    return to_jsonable_python(value, inf_nan_mode="null")


def require_internal_secret(
    provided: Annotated[str | None, Header(alias="X-Nao-Internal-Secret")] = None,
):
    """Only the nao backend, which shares BETTER_AUTH_SECRET, may call internal routes."""
    expected = os.environ.get("BETTER_AUTH_SECRET")
    if not expected:
        raise HTTPException(
            status_code=503, detail="BETTER_AUTH_SECRET is not configured"
        )
    if provided is None or not secrets.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="Invalid internal secret")


internal_only = [Depends(require_internal_secret)]


def _load_project_config(
    project_path: Path, env_vars: dict[str, str] | None
) -> NaoConfig:
    """On nao Cloud the config is a tenant's: it resolves from the project's variables, never from this process."""
    return _CONFIG_CACHE.get_or_load(project_path, env_vars)


def _load_database(request: ExecuteSQLRequest, *, project_config: NaoConfig | None = None) -> tuple[Path, Any, str]:
    project_path = Path(request.nao_project_folder)
    config = project_config if project_config is not None else _load_project_config(project_path, request.env_vars)
    db_config, database_folder = _resolve_database(config, request.database_id)
    if isinstance(db_config, BigQueryConfig):
        db_config.ensure_explicit_credentials_on_cloud()
    return project_path, db_config, database_folder


def _resolve_database(config: Any, database_id: str | None) -> tuple[Any, str]:
    if len(config.databases) == 0:
        raise HTTPException(
            status_code=400,
            detail="No databases configured in nao_config.yaml",
        )

    names = [db.name for db in config.databases]
    duplicate_names = sorted({name for name in names if names.count(name) > 1})
    if duplicate_names:
        raise HTTPException(
            status_code=400,
            detail=(
                "Database connection names must be unique. Duplicate name(s): "
                + ", ".join(duplicate_names)
            ),
        )

    if len(config.databases) == 1:
        selected_index = 0
    elif database_id:
        selected_index = next(
            (
                index
                for index, db in enumerate(config.databases)
                if db.name == database_id
            ),
            None,
        )
        if selected_index is None:
            raise HTTPException(
                status_code=400,
                detail={
                    "message": f"Database '{database_id}' not found",
                    "available_databases": [db.name for db in config.databases],
                },
            )
    else:
        raise HTTPException(
            status_code=400,
            detail={
                "message": "Multiple databases configured. Please specify database_id.",
                "available_databases": [db.name for db in config.databases],
            },
        )

    db_config = config.databases[selected_index]
    database_folders = get_database_folder_names(config.databases)
    database_folder = database_folders[selected_index]
    authorization_identity = (str(db_config.type).lower(), database_folder)
    matching_identities = [
        index
        for index, (candidate, candidate_folder) in enumerate(
            zip(config.databases, database_folders, strict=True)
        )
        if (str(candidate.type).lower(), candidate_folder) == authorization_identity
    ]
    if len(matching_identities) != 1:
        raise HTTPException(
            status_code=400,
            detail=(
                "Database authorization identity is ambiguous for connection "
                f"'{db_config.name}' ({authorization_identity[0]}, {database_folder})."
            ),
        )

    return db_config, database_folder


def _active_group_allowed_tables(
    table_access: TableAccess,
    db_config: Any,
    database_folder: str,
) -> set[tuple[str, str]] | None:
    if not table_access.enforced:
        return None

    database_folder_name = database_folder.removeprefix("database=")
    database_type = str(db_config.type).lower()
    return {
        (entry.schema_name, entry.table)
        for entry in table_access.tables
        if entry.database_type.lower() == database_type
        and entry.database == database_folder_name
    }


def _active_column_security_policies(
    column_security: ColumnSecurity,
    db_config: Any,
    database_folder: str,
) -> dict[tuple[str, str], dict[str, Any]] | None:
    if not column_security.enforced:
        return None

    database_folder_name = database_folder.removeprefix("database=")
    database_type = str(db_config.type).lower()
    policies: dict[tuple[str, str], dict[str, Any]] = {}
    active_identities: set[tuple[str, str]] = set()
    for entry in column_security.tables:
        if (
            entry.database_type.lower() != database_type
            or entry.database != database_folder_name
        ):
            continue
        identity = (entry.schema_name, entry.table)
        if identity in active_identities:
            raise HTTPException(
                status_code=400,
                detail=f"Duplicate column security policy for {entry.schema_name}.{entry.table}.",
            )
        active_identities.add(identity)
        if entry.access == "full":
            continue
        if entry.access == "blocked":
            policies[identity] = {"access": "blocked", "reason": entry.reason}
        else:
            policies[identity] = {
                "access": "restricted",
                "denied_columns": entry.denied_columns,
            }
    return policies


def _active_row_security_policies(
    row_security: RowSecurity,
    db_config: Any,
    database_folder: str,
) -> dict[tuple[str, str], RowSecurityPolicy] | None:
    if not row_security.enforced:
        return None

    database_folder_name = database_folder.removeprefix("database=")
    database_type = str(db_config.type).lower()
    policies: dict[tuple[str, str], RowSecurityPolicy] = {}
    for entry in row_security.tables:
        if (
            entry.database_type.lower() != database_type
            or entry.database != database_folder_name
        ):
            continue
        identity = (entry.schema_name, entry.table)
        if identity in policies:
            raise HTTPException(
                status_code=400,
                detail=f"Duplicate row security policy for {entry.schema_name}.{entry.table}.",
            )
        if entry.access == "blocked":
            policies[identity] = {
                "access": "blocked",
                "constraint_columns": entry.constraint_columns,
                "reason": entry.reason,
            }
        else:
            policies[identity] = {
                "access": entry.access,
                "constraint_columns": entry.constraint_columns,
                "predicate": getattr(entry, "predicate", None),
            }
    return policies


def _assert_token_request_can_validate(
    request: ExecuteSQLRequest,
    db_config: Any,
    group_allowed_tables: set[tuple[str, str]] | None,
    column_security_policies: dict[tuple[str, str], dict[str, Any]] | None,
    row_security_policies: dict[tuple[str, str], RowSecurityPolicy] | None,
) -> None:
    if not db_config.requires_user_access_token():
        return
    if not request.user_access_token:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Database '{db_config.name}' runs queries as the signed-in user, "
                "but nao has no access token for them. Sign in to nao with the "
                "identity provider connected to the warehouse; the configured "
                "credentials are only used by nao sync."
            ),
        )

    table_validation_enabled = (
        db_config.allow_listed_only
        or group_allowed_tables is not None
        or column_security_policies is not None
        or row_security_policies is not None
    )
    if (
        table_validation_enabled
        and query_references_base_tables(request.sql, db_config.type)
        and not db_config.has_sync_credentials()
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "Queries that reference tables require sync credentials when "
                "table access validation is enabled on a database that runs "
                "queries as the signed-in user. These credentials are used only "
                "to validate the query against the live schema and context rules; "
                "the query still executes with the end user's access token."
            ),
        )


def _validate_request(
    request: ExecuteSQLRequest,
    db_config: Any,
    project_path: Path,
    group_allowed_tables: set[tuple[str, str]] | None,
    column_security_policies: dict[tuple[str, str], dict[str, Any]] | None,
    row_security_policies: dict[tuple[str, str], RowSecurityPolicy] | None,
    database_folder: str,
) -> str:
    _assert_token_request_can_validate(
        request,
        db_config,
        group_allowed_tables,
        column_security_policies,
        row_security_policies,
    )
    needs_live_connection = (
        db_config.allow_listed_only
        or group_allowed_tables is not None
        or row_security_policies is not None
    ) and query_references_base_tables(request.sql, db_config.type)
    if not needs_live_connection:
        return _validate_sql(
            request.sql,
            db_config,
            project_path,
            request.enforce_excluded_columns,
            group_allowed_tables=group_allowed_tables,
            column_security_policies=column_security_policies,
            row_security_policies=row_security_policies,
            database_folder=database_folder,
        )

    def validate(conn: Any) -> str:
        return _validate_sql(
            request.sql,
            db_config,
            project_path,
            request.enforce_excluded_columns,
            conn=conn,
            group_allowed_tables=group_allowed_tables,
            column_security_policies=column_security_policies,
            row_security_policies=row_security_policies,
            database_folder=database_folder,
        )

    return _run_on_pooled_connection(db_config, request.sql, validate, for_validation=True)


# =============================================================================
# API Endpoints
# =============================================================================


@app.get("/health", response_model=HealthResponse)
async def health_check():
    """Health check endpoint with context status."""
    try:
        provider = get_context_provider()
        context_source = os.environ.get("NAO_CONTEXT_SOURCE", "local")
        return HealthResponse(
            status="ok",
            context_source=context_source,
            context_initialized=provider.is_initialized(),
            refresh_schedule=os.environ.get("NAO_REFRESH_SCHEDULE"),
        )
    except Exception:
        return HealthResponse(
            status="error",
            context_source=os.environ.get("NAO_CONTEXT_SOURCE", "local"),
            context_initialized=False,
            refresh_schedule=os.environ.get("NAO_REFRESH_SCHEDULE"),
        )


@app.post("/execute_sql", response_model=ExecuteSQLResponse, dependencies=internal_only)
def execute_sql(request: ExecuteSQLRequest):
    try:
        result, dialect = _run_sql_tabular(request)
        return _query_result_response(result, dialect)
    except HTTPException:
        raise
    except (
        AllowListedOnlyGuardError,
        ColumnAccessError,
        RowSecurityGuardError,
    ) as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except NaoConfigError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except BigQueryServiceAccountRequired as e:
        raise HTTPException(status_code=403, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/table_totals_options", dependencies=internal_only)
def table_totals_options(request: TableTotalsOptionsRequest) -> TableTotalsOptions:
    try:
        config = _load_project_config(Path(request.nao_project_folder), request.env_vars)
    except NaoConfigError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    database, _ = _resolve_database(config, request.database_id)
    if request.dialect is not None and request.dialect != database.type:
        return TableTotalsOptions(summable_columns=[])
    plan = _plan_table_totals(request, config, database)
    return TableTotalsOptions(
        summable_columns=plan.columns,
        can_total_all_matching_rows=plan.sql_without_outer_limit is not None,
    )


@app.post("/table_totals", dependencies=internal_only)
def table_totals(request: TableTotalsRequest) -> TableTotalsResult:
    try:
        config = _load_project_config(Path(request.nao_project_folder), request.env_vars)
        project_path, database, database_folder = _load_database(request, project_config=config)
        if request.dialect is not None and request.dialect != database.type:
            raise HTTPException(
                status_code=400,
                detail="The saved query's dialect no longer matches the database.",
            )
        plan = _plan_table_totals(request, config, database)
        if plan.sql_without_outer_limit is None:
            raise HTTPException(
                status_code=400,
                detail="All matching rows is unavailable for this query.",
            )
        result, _ = _run_sql_for_database(
            request.model_copy(update={"sql": build_result_totals_sql(plan, database.type)}),
            project_path,
            database,
            database_folder,
            prefer_tabular=True,
        )
    except (
        AllowListedOnlyGuardError,
        ColumnAccessError,
        RowSecurityGuardError,
        BigQueryServiceAccountRequired,
    ) as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except NaoConfigError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error

    rows = result.rows if isinstance(result, TabularResult) else result.itertuples(index=False, name=None)
    (row,) = rows
    count = _exact_numeric_value(row[0])
    if count is None or count < 0 or count != int(count):
        raise HTTPException(status_code=502, detail="The database did not return an exact row count.")
    sums = []
    approximate_columns = []
    for column, raw_value in zip(plan.columns, row[1:], strict=True):
        total = _format_exact_value(_exact_numeric_value(raw_value))
        if total is None and (total := _format_approximate_value(raw_value)) is not None:
            approximate_columns.append(column)
        sums.append((column, total))
    return TableTotalsResult(count=str(int(count)), sums=sums, approximate_columns=approximate_columns)


def _plan_table_totals(
    request: TableTotalsOptionsRequest | TableTotalsRequest, config: NaoConfig, database: DatabaseConfig
) -> ResultTotalsPlan:
    semantic_layer = config.semantic_layer
    measures = {}
    if semantic_layer is not None and (
        semantic_layer.database == database.name or (semantic_layer.database is None and len(config.databases) == 1)
    ):
        measures = load_sum_measure_columns(runtime_manifest_path(semantic_layer, Path(request.nao_project_folder)))
    catalogs = database.get_catalog_names() if measures else []
    return plan_result_totals(
        request.sql,
        database.type,
        request.columns,
        sum_measures=measures,
        default_catalog=catalogs[0] if len(catalogs) == 1 else "",
    )


def _run_sql_for_database(
    request: ExecuteSQLRequest,
    project_path: Path,
    db_config: Any,
    database_folder: str,
    *,
    prefer_tabular: bool,
) -> tuple[TabularResult | pd.DataFrame, str]:
    group_allowed_tables = _active_group_allowed_tables(
        request.table_access, db_config, database_folder
    )
    column_security_policies = _active_column_security_policies(
        request.column_security, db_config, database_folder
    )
    row_security_policies = _active_row_security_policies(
        request.row_security, db_config, database_folder
    )
    if db_config.requires_user_access_token():
        validated_sql = _validate_request(
            request,
            db_config,
            project_path,
            group_allowed_tables,
            column_security_policies,
            row_security_policies,
            database_folder,
        )
        result: TabularResult | pd.DataFrame = db_config.execute_sql_with_token(
            _tag_sql(validated_sql, request.query_tag),
            request.user_access_token,
        )
    elif (
        db_config.allow_listed_only
        or group_allowed_tables is not None
        or column_security_policies is not None
        or row_security_policies is not None
    ):
        result = _execute_sql_with_guards(
            request.sql,
            db_config,
            project_path,
            request.enforce_excluded_columns,
            group_allowed_tables,
            column_security_policies,
            row_security_policies,
            database_folder,
            request.query_tag,
            prefer_tabular=prefer_tabular,
        )
    else:
        validated_sql = _validate_request(
            request,
            db_config,
            project_path,
            group_allowed_tables,
            column_security_policies,
            row_security_policies,
            database_folder,
        )
        result = _execute_sql_unguarded_pooled(
            db_config,
            _tag_sql(validated_sql, request.query_tag),
            prefer_tabular=prefer_tabular,
        )
    return result, db_config.type


def _run_sql_tabular(
    request: ExecuteSQLRequest,
) -> tuple[TabularResult | pd.DataFrame, str]:
    project_path, db_config, database_folder = _load_database(request)
    return _run_sql_for_database(
        request, project_path, db_config, database_folder, prefer_tabular=True
    )


def _run_sql(request: ExecuteSQLRequest) -> tuple[pd.DataFrame, str]:
    """Runs the request's SQL on its database under every guard the request enforces."""
    project_path, db_config, database_folder = _load_database(request)
    result, dialect = _run_sql_for_database(
        request, project_path, db_config, database_folder, prefer_tabular=False
    )
    assert isinstance(result, pd.DataFrame)
    return result, dialect


@app.post("/dbt_charts/render", dependencies=internal_only)
def render_dbt_charts_board(request: RenderBoardRequest):
    """Each query of the board runs as its own guarded `/execute_sql` request on the database it names."""
    dbt_charts = _load_dbt_charts()
    try:
        project_path = Path(request.nao_project_folder)
        config = _load_project_config(project_path, request.env_vars)

        def run_sql(database: str, sql: str) -> pd.DataFrame:
            query_tag = request.query_tags.get(database, request.query_tag)
            query = request.model_copy(
                update={"sql": sql, "database_id": database, "query_tag": query_tag}
            )
            return _run_sql(query)[0]

        return asdict(
            dbt_charts.render_board(
                request.board,
                path=request.path,
                project_path=project_path,
                databases={db.name: db.type for db in config.databases},
                run_sql=run_sql,
                variables=request.variables,
                format=request.format,
            )
        )
    except NaoConfigError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/dbt_charts/boards", dependencies=internal_only)
def list_dbt_charts_boards(request: ListBoardsRequest):
    """The board files of the project, wherever its folders and synced repositories keep them."""
    boards = _load_dbt_charts().list_boards(Path(request.nao_project_folder))
    return {"boards": [asdict(board) for board in boards]}


@app.get("/dbt_charts/skills/{name}", dependencies=internal_only)
def read_dbt_charts_skill(name: str):
    body = _load_dbt_charts().read_skill(name)
    if body is None:
        raise HTTPException(status_code=404, detail=f"dbt Charts has no skill '{name}'")
    return {"body": body}


def _load_dbt_charts():
    """dbt Charts is an optional dependency, and a heavy one: it loads with the first board."""
    try:
        from nao_core import dbt_charts
    except ImportError as error:
        raise HTTPException(
            status_code=501,
            detail='dbt Charts is not installed: pip install "nao-core[dbt-charts]"',
        ) from error
    return dbt_charts


@app.post(
    "/validate_sql",
    response_model=ValidateSQLResponse,
    dependencies=internal_only,
)
def validate_sql(request: ExecuteSQLRequest):
    try:
        project_path, db_config, database_folder = _load_database(request)
        group_allowed_tables = _active_group_allowed_tables(
            request.table_access, db_config, database_folder
        )
        column_security_policies = _active_column_security_policies(
            request.column_security, db_config, database_folder
        )
        row_security_policies = _active_row_security_policies(
            request.row_security, db_config, database_folder
        )
        try:
            _validate_request(
                request,
                db_config,
                project_path,
                group_allowed_tables,
                column_security_policies,
                row_security_policies,
                database_folder,
            )
        except (
            AllowListedOnlyGuardError,
            ColumnAccessError,
            RowSecurityGuardError,
        ) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        return ValidateSQLResponse(valid=True, dialect=db_config.type)
    except HTTPException:
        raise
    except NaoConfigError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except BigQueryServiceAccountRequired as e:
        raise HTTPException(status_code=403, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post(
    "/validate_row_predicate",
    response_model=ValidateRowPredicateResponse,
    dependencies=internal_only,
)
async def validate_row_predicate(request: ValidateRowPredicateRequest):
    try:
        normalized = validate_row_security_predicate(
            request.predicate,
            request.constraint_columns,
            request.database_type.lower(),
        )
        return ValidateRowPredicateResponse(
            valid=True,
            normalized_predicate=normalized,
        )
    except RowSecurityGuardError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error


@app.post(
    "/semantic_layer/compile",
    response_model=CompileSemanticQueryResponse,
    dependencies=internal_only,
)
def compile_semantic_query(request: CompileSemanticQueryRequest):
    """Compile a metric query to SQL with the project's semantic layer. Execution stays with /execute_sql."""
    try:
        engine, db_config, _ = _load_semantic_layer(
            request.nao_project_folder, request.env_vars
        )
        sql = engine.compile(
            SemanticQuery(
                metrics=request.metrics,
                group_by=request.group_by,
                where=request.where,
                order_by=request.order_by,
                limit=request.limit,
                start_time=request.start_time,
                end_time=request.end_time,
            )
        )
        return CompileSemanticQueryResponse(
            sql=sql, database_id=db_config.name, dialect=db_config.type
        )
    except HTTPException:
        raise
    except SemanticLayerUnavailableError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except SemanticQueryError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except (NaoConfigError, SemanticLayerError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post(
    "/semantic_layer/catalog",
    response_model=SemanticLayerCatalogResponse,
    dependencies=internal_only,
)
def describe_semantic_layer(request: SemanticLayerCatalogRequest):
    """List the metrics and dimensions a semantic query can reference, e.g. to autocomplete an editor."""
    try:
        engine, _, _ = _load_semantic_layer(
            request.nao_project_folder, request.env_vars
        )
        return SemanticLayerCatalogResponse(
            metrics=[
                SemanticLayerMetric(
                    name=metric.name,
                    label=metric.label,
                    description=metric.description,
                    dimensions=metric.dimensions,
                )
                for metric in engine.list_metrics()
            ],
            dimensions=[
                SemanticLayerDimension(
                    name=dimension.name,
                    type=dimension.type,
                    granularity=dimension.granularity,
                    description=dimension.description,
                )
                for dimension in engine.list_dimensions()
            ],
        )
    except HTTPException:
        raise
    except SemanticLayerUnavailableError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except (NaoConfigError, SemanticLayerError) as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def _load_semantic_layer(project_folder: str, env_vars: dict[str, str] | None):
    """The project's semantic layer engine, rendering SQL for the database that runs semantic queries."""
    project_path = Path(project_folder)
    config = _load_project_config(project_path, env_vars)

    semantic_layer = config.semantic_layer
    if semantic_layer is None:
        raise HTTPException(
            status_code=400,
            detail="No semantic_layer configured in nao_config.yaml",
        )

    db_config = _resolve_semantic_layer_database(config, semantic_layer.database)
    dialect = metricflow_dialect_for(db_config.type)
    engine = MetricFlowSemanticLayer.load(
        runtime_manifest_path(semantic_layer, project_path), dialect
    )
    return engine, db_config, config


def _resolve_semantic_layer_database(config: NaoConfig, database_name: str | None):
    if database_name is not None:
        db_config = next(
            (db for db in config.databases if db.name == database_name), None
        )
        if db_config is None:
            raise HTTPException(
                status_code=400,
                detail=f"semantic_layer.database '{database_name}' is not a configured database",
            )
        return db_config
    if len(config.databases) == 1:
        return config.databases[0]
    raise HTTPException(
        status_code=400,
        detail="semantic_layer.database must name the database that runs semantic queries when several are configured",
    )


@app.post(
    "/warehouse/validate",
    response_model=ValidateWarehouseResponse,
    dependencies=internal_only,
)
async def validate_warehouse(request: PrepareWarehouseRequest):
    try:
        schemas = await asyncio.to_thread(
            validate_warehouse_credentials, request.provider, request.credentials
        )
        return ValidateWarehouseResponse(valid=True, schemas=schemas)
    except ValidationError as error:
        fields = sorted(
            {
                ".".join(str(part) for part in issue["loc"])
                for issue in error.errors(include_input=False)
            }
        )
        raise HTTPException(
            status_code=422,
            detail={
                "code": "invalid_warehouse_credentials",
                "fields": fields,
            },
        ) from error
    except Exception as error:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "warehouse_connection_failed",
                "fields": infer_warehouse_error_fields(
                    request.provider, error, request.credentials
                ),
            },
        ) from error


@app.post(
    "/warehouse/prepare",
    response_model=PrepareWarehouseResponse,
    dependencies=internal_only,
)
async def prepare_warehouse(request: PrepareWarehouseRequest):
    try:
        database_config, env_vars = prepare_warehouse_config(
            request.provider,
            request.credentials,
        )
        return PrepareWarehouseResponse(
            database_config=database_config,
            env_vars=env_vars,
        )
    except ValidationError as error:
        fields = sorted(
            {
                ".".join(str(part) for part in issue["loc"])
                for issue in error.errors(include_input=False)
            }
        )
        raise HTTPException(
            status_code=422,
            detail={
                "code": "invalid_warehouse_credentials",
                "fields": fields,
            },
        ) from error
    except (ValueError, TypeError) as error:
        raise HTTPException(
            status_code=422,
            detail="Invalid warehouse credentials",
        ) from error


@app.post(
    "/context/notion/validate",
    response_model=ValidateNotionResponse,
    dependencies=internal_only,
)
async def validate_notion(request: ValidateNotionRequest):
    try:
        pages = await asyncio.to_thread(
            validate_notion_context,
            request.api_key,
            request.pages,
        )
        return ValidateNotionResponse(valid=True, pages=pages)
    except NotionContextValidationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(
            status_code=422,
            detail="Could not access the selected Notion pages",
        ) from error


@app.post(
    "/context/confluence/validate",
    response_model=ValidateConfluenceResponse,
    dependencies=internal_only,
)
async def validate_confluence(request: ValidateConfluenceRequest):
    try:
        pages = await asyncio.to_thread(
            validate_confluence_context,
            request.base_url,
            request.email,
            request.api_token,
            request.pages,
        )
        return ValidateConfluenceResponse(valid=True, pages=pages)
    except ConfluenceContextValidationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(
            status_code=422,
            detail="Could not access the selected Confluence pages",
        ) from error


if __name__ == "__main__":
    should_reload = "--reload" in sys.argv[1:]
    uvicorn.run(
        "main:app",
        host="127.0.0.1",
        port=port,
        reload=should_reload,
        reload_dirs=[str(fastapi_path), str(cli_path / "nao_core")]
        if should_reload
        else None,
    )
