import asyncio
import math
import os
import secrets
import sys
from collections.abc import Iterator
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Any

import numpy as np
import orjson
import pandas as pd
import uvicorn
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, ValidationError
from pydantic_core import to_jsonable_python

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
    ValidateRowPredicateRequest,
    ValidateRowPredicateResponse,
    ValidateSQLResponse,
)
from nao_core.cloud import is_nao_cloud  # noqa: E402
from nao_core.commands.sync.cleanup import get_database_folder_names  # noqa: E402
from nao_core.config import NaoConfig, NaoConfigError  # noqa: E402
from nao_core.config.databases.allow_listed_only_guard import (  # noqa: E402
    AllowListedOnlyGuardError,
    enforce_allow_listed_only,
    query_references_base_tables,
)
from nao_core.config.databases.base import QueryResultTooLargeError  # noqa: E402
from nao_core.config.databases.bigquery import (  # noqa: E402
    BigQueryConfig,
    BigQueryServiceAccountRequired,
)
from nao_core.config.databases.column_access import (  # noqa: E402
    ColumnAccessError,
    validate_column_access,
)
from nao_core.config.databases.row_security_guard import (  # noqa: E402
    RowSecurityGuardError,
    RowSecurityPolicy,
    enforce_row_security,
    validate_row_security_predicate,
)
from nao_core.context import get_context_provider  # noqa: E402
from nao_core.semantic_layer import (  # noqa: E402
    MetricFlowSemanticLayer,
    SemanticLayerError,
    SemanticLayerUnavailableError,
    SemanticQuery,
    SemanticQueryError,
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

SQL_MAX_RESULT_SIZE_MB = float(os.environ.get("NAO_SQL_MAX_RESULT_SIZE_MB", "10"))
SQL_MAX_RESULT_SIZE_BYTES = int(SQL_MAX_RESULT_SIZE_MB * 1024**2)
SQL_RESULT_SERIALIZATION_CHUNK_ROWS = 1_000

# Global scheduler instance
scheduler = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage application lifespan - setup scheduler on startup."""
    global scheduler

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

    # Shutdown scheduler
    if scheduler:
        scheduler.shutdown(wait=False)


async def _refresh_context_task():
    """Background task for scheduled context refresh."""
    try:
        provider = get_context_provider()
        updated = provider.refresh()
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
    validated_sql = enforce_allow_listed_only(
        sql,
        db_config,
        project_path,
        conn=conn,
        group_allowed_tables=group_allowed_tables,
        database_folder=database_folder,
    )
    if enforce_excluded_columns or column_security_policies:
        validated_sql = validate_column_access(
            validated_sql,
            db_config,
            project_path,
            database_folder,
            column_security_policies,
            enforce_static_exclusions=enforce_excluded_columns,
        )
    validated_sql = enforce_row_security(
        validated_sql,
        db_config,
        row_security_policies,
        conn=conn,
    )
    return validated_sql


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
) -> pd.DataFrame:
    conn = db_config.connect()
    try:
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
        return db_config.execute_sql(
            _tag_sql(validated_sql, query_tag),
            conn=conn,
            max_result_size_bytes=SQL_MAX_RESULT_SIZE_BYTES,
        )
    finally:
        conn.disconnect()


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


def _query_result_response(df: pd.DataFrame, dialect: str) -> Response:
    """Serialize a bounded result in row chunks and skip response model validation."""
    columns = [str(column) for column in df.columns]
    prefix = b'{"data":['
    envelope = orjson.dumps(
        {"row_count": len(df), "columns": columns, "dialect": dialect}
    )
    suffix = b"]," + envelope[1:]
    rows = b",".join(
        _serialized_row_chunks(
            df,
            columns,
            fixed_size_bytes=len(prefix) + len(suffix),
        )
    )
    content = b"".join((prefix, rows, suffix))
    return Response(content=content, media_type="application/json")


def _query_result_too_large_http_exception(
    error: QueryResultTooLargeError,
) -> HTTPException:
    limit_mb = error.max_result_size_bytes / 1024**2
    return HTTPException(
        status_code=413,
        detail=(
            f"Query result is larger than the {limit_mb:g} MB limit. "
            "Aggregate, filter or LIMIT the query, or ask an admin to raise "
            "NAO_SQL_MAX_RESULT_SIZE_MB."
        ),
    )


def _serialized_row_chunks(
    df: pd.DataFrame,
    columns: list[str],
    *,
    fixed_size_bytes: int,
) -> Iterator[bytes]:
    serialized_size_bytes = fixed_size_bytes
    first_chunk = True

    if serialized_size_bytes > SQL_MAX_RESULT_SIZE_BYTES:
        raise QueryResultTooLargeError(SQL_MAX_RESULT_SIZE_BYTES)

    for start in range(0, len(df), SQL_RESULT_SERIALIZATION_CHUNK_ROWS):
        chunk = df.iloc[start : start + SQL_RESULT_SERIALIZATION_CHUNK_ROWS]
        column_values = [
            _column_values(chunk.iloc[:, index]) for index in range(len(columns))
        ]
        rows = [dict(zip(columns, row)) for row in zip(*column_values)]
        serialized = orjson.dumps(
            rows, default=_json_fallback, option=orjson.OPT_SERIALIZE_NUMPY
        )[1:-1]
        serialized_size_bytes += len(serialized) + (0 if first_chunk else 1)

        if serialized_size_bytes > SQL_MAX_RESULT_SIZE_BYTES:
            raise QueryResultTooLargeError(SQL_MAX_RESULT_SIZE_BYTES)

        first_chunk = False
        yield serialized


def _column_values(column: pd.Series) -> list:
    """Python datetimes serialize natively but drop nanoseconds, which only `pd.Timestamp` keeps."""
    if (
        pd.api.types.is_datetime64_any_dtype(column.dtype)
        and not column.dt.nanosecond.gt(0).any()
    ):
        return column.array.to_pydatetime().tolist()
    return column.tolist()


def _json_fallback(value: object):
    converted = _convert_value(value)
    if converted is value:
        return to_jsonable_python(value)
    return converted


def _convert_value(v: object):
    """Convert a DataFrame cell to a JSON-serializable Python type."""
    if v is None:
        return None

    # Handle float NaN / Infinity early (common in pandas output)
    if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
        return None

    # Handle pandas NA / NaT sentinels
    if v is pd.NA or v is pd.NaT:
        return None

    # Numpy scalar types
    if isinstance(v, np.bool_):
        return bool(v)
    if isinstance(v, np.integer):
        return int(v)
    if isinstance(v, np.floating):
        val = float(v)
        return None if math.isnan(val) or math.isinf(val) else val
    if isinstance(v, np.ndarray):
        return v.tolist()

    # Python / DB types that aren't JSON-serializable by default
    if isinstance(v, Decimal):
        if v.is_nan() or v.is_infinite():
            return None
        return float(v)
    if isinstance(v, (datetime, date)):
        return v.isoformat()
    if isinstance(v, bytes):
        return v.decode("utf-8", errors="replace")

    # Catch-all for remaining numpy scalars (e.g. np.str_, np.bytes_)
    item_method = getattr(v, "item", None)
    if callable(item_method):
        return item_method()

    return v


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
    config = NaoConfig.try_load(
        project_path,
        raise_on_error=True,
        extra_env=env_vars,
        process_env=not is_nao_cloud(),
    )
    assert config is not None
    return config


def _load_database(request: ExecuteSQLRequest) -> tuple[Path, Any, str]:
    project_path = Path(request.nao_project_folder)
    config = _load_project_config(project_path, request.env_vars)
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
        df, dialect = _run_sql(request)
        return _query_result_response(df, dialect)
    except HTTPException:
        raise
    except QueryResultTooLargeError as error:
        raise _query_result_too_large_http_exception(error) from error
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


def _run_sql(request: ExecuteSQLRequest) -> tuple[pd.DataFrame, str]:
    """Runs the request's SQL on its database under every guard the request enforces."""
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
        df = db_config.execute_sql_with_token(
            _tag_sql(validated_sql, request.query_tag),
            request.user_access_token,
            max_result_size_bytes=SQL_MAX_RESULT_SIZE_BYTES,
        )
    elif (
        db_config.allow_listed_only
        or group_allowed_tables is not None
        or column_security_policies is not None
        or row_security_policies is not None
    ):
        df = _execute_sql_with_guards(
            request.sql,
            db_config,
            project_path,
            request.enforce_excluded_columns,
            group_allowed_tables,
            column_security_policies,
            row_security_policies,
            database_folder,
            request.query_tag,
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
        df = db_config.execute_sql(
            _tag_sql(validated_sql, request.query_tag),
            max_result_size_bytes=SQL_MAX_RESULT_SIZE_BYTES,
        )
    return df, db_config.type


@app.post("/dbt_charts/render", dependencies=internal_only)
def render_dbt_charts_board(request: RenderBoardRequest):
    """Each query of the board runs as its own guarded `/execute_sql` request on the database it names."""
    dbt_charts = _load_dbt_charts()
    try:
        project_path = Path(request.nao_project_folder)
        config = _load_project_config(project_path, request.env_vars)
        result_too_large_error: QueryResultTooLargeError | None = None

        def run_sql(database: str, sql: str) -> pd.DataFrame:
            nonlocal result_too_large_error
            query_tag = request.query_tags.get(database, request.query_tag)
            query = request.model_copy(
                update={"sql": sql, "database_id": database, "query_tag": query_tag}
            )
            try:
                return _run_sql(query)[0]
            except QueryResultTooLargeError as error:
                result_too_large_error = error
                raise

        rendered_board = dbt_charts.render_board(
            request.board,
            path=request.path,
            project_path=project_path,
            databases={db.name: db.type for db in config.databases},
            run_sql=run_sql,
            variables=request.variables,
            format=request.format,
        )
        if result_too_large_error is not None:
            raise result_too_large_error
        return asdict(rendered_board)
    except QueryResultTooLargeError as error:
        raise _query_result_too_large_http_exception(error) from error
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
        engine, db_config = _load_semantic_layer(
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
        engine, _ = _load_semantic_layer(request.nao_project_folder, request.env_vars)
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
    return engine, db_config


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
