"""dbt Charts boards rendered by nao, with every query running through a nao connection.

dbt Charts (https://github.com/dbt-labs/dbt-charts) turns a YAML board into SQL queries and charts.
nao hosts it the way its own Streamlit and Cloud integrations do: a board's `source:` names a nao
database, and the SQL dbt Charts composes for it (variables, `filter()`, `ref()` already rendered) is
handed to the caller's `SqlRunner`, so it goes through the same connection and guards as any nao query.

Importing this module requires the optional dependency: `pip install "nao-core[dbt-charts]"`.
"""

from __future__ import annotations

import math
import os
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator, Literal

import numpy as np
import pandas as pd
from dbt_charts.agent_api import ProjectSession
from dbt_charts.agent_api.boards import list_boards as list_project_boards
from dbt_charts.agent_api.cache import open_cache
from dbt_charts.agent_api.skills import SkillNotFound, get_skill
from dbt_charts.cli.filesystem_project import FilesystemProject
from dbt_charts.core.column_types import ColumnType, TypedRows, literal_schema
from dbt_charts.core.compile.config import ProjectSourcesConfig
from dbt_charts.core.compile.models.source import DbtTargetSourceConfig, ResolvedSourceConfig
from dbt_charts.core.diagnostics.base import DbtChartsError
from dbt_charts.core.diagnostics.diagnostic import Diagnostic
from dbt_charts.core.execute.backends.base import Backend
from dbt_charts.core.execute.compose import ResolvedQuery
from dbt_charts.core.execute.env import build_exec_env
from dbt_charts.core.execute.query_result import RowFetchLimit, take
from dbt_charts.core.execute.sql_literals import INLINE_PLACEHOLDERS
from dbt_charts.core.project import (
    CHARTS_SUBDIR,
    PROJECT_CONFIG_NAME,
    SKIP_SCAN_DIRS,
    InMemoryBoard,
    ProjectPath,
    stored_relpath,
)

SqlRunner = Callable[[str, str], pd.DataFrame]
"""Runs `sql` on the nao database named by the first argument."""

RenderFormat = Literal["html", "text"]
"""`html` is a standalone page with live variable controls; `text` is the summary an agent reads."""

DBT_PROJECT_GLOBS = ("dbt_project.yml", "repos/*/dbt_project.yml", "repos/*/*/dbt_project.yml")

BOARD_ROOT_MAX_DEPTH = 5
"""How deep under the nao project a folder of boards is looked for: a dbt project nested in a synced repository."""

NEVER_BOARD_FOLDERS = SKIP_SCAN_DIRS | {"databases"}
"""`databases` holds the synced warehouse metadata: thousands of folders, and never a board."""

NAO_TYPE_TO_DIALECT = {"ducklake": "duckdb", "motherduck": "duckdb", "starburst": "trino", "starrocks": "mysql"}

PASSTHROUGH_CALL = re.compile(
    r"""(?<![\w"])"?(postgres_(query|execute|scan|scan_pushdown)|mysql_(query|execute)|sqlite_(query|scan)|json_execute_serialized_sql)"?\s*\(""",
    re.IGNORECASE,
)
"""DuckDB functions that run SQL on another server, which nao blocks on every raw SQL path."""


@dataclass
class BoardFile:
    """A board kept as a file of the nao project, such as `repos/shop/charts/revenue.yml`."""

    path: str
    title: str
    notes: str
    chart_types: list[str]
    updated_at: str


@dataclass
class RenderedBoard:
    output: str | None
    """None when the board could not be drawn at all; `errors` then says why."""
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def render_board(
    board: str | None = None,
    *,
    path: str | None = None,
    project_path: Path,
    databases: dict[str, str],
    run_sql: SqlRunner,
    variables: dict[str, Any] | None = None,
    format: RenderFormat = "html",
) -> RenderedBoard:
    """Compile a board, run its queries through `run_sql` and render it.

    The board is either its YAML or the `path` of one of the project's board files, which renders with
    what its own folder shares with it (`meta.yml`, partials). `databases` maps each nao database name
    to its nao type. A board that names no `source:` runs on the project's database when there is only one.
    """
    if path is None:
        project = NaoProject(project_path, databases)
        board_file = InMemoryBoard(board or "", path=None)
    else:
        places = ((root, relpath) for listed, root, relpath in _board_files(project_path) if listed.path == path)
        place = next(places, None)
        if place is None:
            return RenderedBoard(output=None, errors=[f"There is no dbt Charts board at {path}."])
        project = NaoProject(place[0], databases)
        board_file = ProjectPath(project, place[1]).read_board()
    backend: Backend = NaoBackend(run_sql)
    env = build_exec_env(
        project,
        resolver=NaoSourceResolver(databases),
        extra_routes=dict.fromkeys(set(project.dialects.values()), backend),
    )
    page_options = {"standalone": True, "controls": True} if format == "html" else {}
    cache = open_cache(None)
    try:
        with ProjectSession.from_project(project, cache=cache, env=env, owns_env=True) as session:
            result = session.render_board(
                board_file,
                variables=variables or {},
                strict_variables=False,
                format=format,
                **page_options,
            )
    finally:
        cache.close()
    board_errors = [*result.validation_errors, *([result.board_error] if result.board_error else [])]
    return RenderedBoard(
        output=result.data if isinstance(result.data, str) else None,
        errors=[describe_diagnostic(error) for error in [*board_errors, *result.chart_errors]],
        warnings=[describe_diagnostic(warning) for warning in result.warnings],
    )


def list_boards(project_path: Path) -> list[BoardFile]:
    """The board files of the nao project: those of every `charts/` folder it holds, synced repositories included."""
    return sorted((board for board, _, _ in _board_files(project_path)), key=lambda board: board.path)


def find_board_roots(project_path: Path) -> list[Path]:
    """Folders dbt Charts treats as a project: they hold a `charts/` folder or a `dbt_charts.yml`."""
    roots: list[Path] = []
    for folder, subfolders, files in os.walk(project_path):
        depth = len(Path(folder).relative_to(project_path).parts)
        if CHARTS_SUBDIR in subfolders or PROJECT_CONFIG_NAME in files:
            roots.append(Path(folder))
        subfolders[:] = (
            []
            if depth >= BOARD_ROOT_MAX_DEPTH
            else [name for name in subfolders if name not in NEVER_BOARD_FOLDERS and not name.startswith(".")]
        )
    return roots


def read_skill(name: str) -> str | None:
    """The guide dbt Charts ships for agents writing boards, or None when it has no skill of that name."""
    try:
        return get_skill(name, surface="tool").body
    except SkillNotFound:
        return None


def describe_diagnostic(diagnostic: Diagnostic) -> str:
    location = diagnostic.path or diagnostic.chart or diagnostic.query
    parts = [f"{diagnostic.code}{f' ({location})' if location else ''}: {diagnostic.message}"]
    parts += [advice for advice in (diagnostic.fix, diagnostic.hint) if advice]
    return " ".join(parts)


class NaoProject(FilesystemProject):
    """The nao project folder as a dbt Charts project whose sources are the nao databases.

    `ref()` and `source()` resolve against the first dbt project found in the folder or its synced repositories.
    """

    def __init__(self, root: Path, databases: dict[str, str]) -> None:
        super().__init__(root, find_dbt_project(root))
        self.dialects = {name: NAO_TYPE_TO_DIALECT.get(nao_type, nao_type) for name, nao_type in databases.items()}

    @property
    def sources(self) -> ProjectSourcesConfig:
        names = list(self.dialects)
        return ProjectSourcesConfig(
            sources={name: {"type": dialect} for name, dialect in self.dialects.items()},
            implicit_source=names[0] if len(names) == 1 else None,
        )

    declared_sources = sources


def find_dbt_project(project_path: Path) -> Path | None:
    for pattern in DBT_PROJECT_GLOBS:
        for dbt_project_file in sorted(project_path.glob(pattern)):
            return dbt_project_file.parent
    return None


class NaoSource(DbtTargetSourceConfig):
    """A nao database as a resolved dbt Charts source: `type` is its SQL dialect."""

    nao_database: str


class NaoSourceResolver:
    """Resolves a board's `source:` to a nao database, and refuses files and inline connections."""

    def __init__(self, databases: dict[str, str]) -> None:
        self._databases = databases

    def resolve(
        self,
        authored: Any,
        board_sources: dict[str, dict[str, Any]],
        project_sources: ProjectSourcesConfig,
        dbt_context: Any,
        query_name: str = "ad-hoc query",
    ) -> NaoSource | None:
        if authored is None or isinstance(authored, NaoSource):
            return authored
        if not isinstance(authored, str) or authored not in self._databases:
            available = ", ".join(sorted(self._databases)) or "none"
            raise DbtChartsError(
                f"Query '{query_name}': source {authored!r} is not a database of this nao project. "
                f"Set `source:` to one of: {available}."
            )
        nao_type = self._databases[authored]
        return NaoSource(type=NAO_TYPE_TO_DIALECT.get(nao_type, nao_type), nao_database=authored)


class NaoBackend:
    """The dbt Charts backend of every nao database: it runs the composed SQL through the `SqlRunner`.

    The connection belongs to nao, so the board's `regional.time_zone` is not applied to its session.
    """

    param_style = INLINE_PLACEHOLDERS

    def __init__(self, run_sql: SqlRunner) -> None:
        self._run_sql = run_sql

    def execute(self, source: ResolvedSourceConfig, query: ResolvedQuery) -> TypedRows:
        if not isinstance(source, NaoSource):
            raise DbtChartsError("Boards can only read the databases of this nao project.")
        if query.setup_sql:
            raise DbtChartsError("setup_sql is not supported in nao. Remove the setup_sql block.")
        sql = query.inline(source.type)
        if PASSTHROUGH_CALL.search(sql):
            raise DbtChartsError("Boards cannot call catalog or server-passthrough functions.")
        return typed_rows(self._run_sql(source.nao_database, sql), query.limit)

    def interrupt(self) -> None:
        pass

    def close(self) -> None:
        pass


def _board_files(project_path: Path) -> Iterator[tuple[BoardFile, Path, str]]:
    """Each board file with where dbt Charts reads it: the folder of its dbt Charts project, and its path there.

    A file under two nested projects belongs to the nearest one.
    """
    listed: set[Path] = set()
    for root in sorted(find_board_roots(project_path), key=lambda root: len(root.parts), reverse=True):
        project = FilesystemProject(root)
        for board in list_project_boards(project).boards:
            file = project.root / stored_relpath(board.file.relpath, project.boards_dir)
            if file in listed:
                continue
            listed.add(file)
            charts = board.file.read_yaml().get("charts", {})
            yield (
                BoardFile(
                    path=file.relative_to(project_path.resolve()).as_posix(),
                    title=str(board.title),
                    notes=str(board.notes),
                    chart_types=[str(chart.get("type", "")) for chart in charts.values() if isinstance(chart, dict)],
                    updated_at=datetime.fromtimestamp(file.stat().st_mtime, timezone.utc).isoformat(),
                ),
                project.root,
                board.file.relpath,
            )


def typed_rows(frame: pd.DataFrame, limit: RowFetchLimit) -> TypedRows:
    """dbt Charts draws from each column's declared type, so cells keep their Python type (a date stays a date)."""
    columns = [str(column) for column in frame.columns]
    records = [
        dict(zip(columns, (_python_cell(cell) for cell in row)))
        for row in frame.head(limit.fetch_limit).itertuples(index=False, name=None)
    ]
    types = literal_schema(records, columns, untyped=ColumnType(kind="string"))
    rows, truncated_reason = take((tuple(record.values()) for record in records), columns, limit)
    return TypedRows(columns, rows, [types[column] for column in columns], truncated_reason)


def _python_cell(cell: Any) -> Any:
    if cell is None or cell is pd.NaT or cell is pd.NA:
        return None
    if isinstance(cell, np.ndarray):
        return [_python_cell(item) for item in cell.tolist()]
    if isinstance(cell, np.generic):
        cell = cell.item()
    if isinstance(cell, float) and math.isnan(cell):
        return None
    return cell.to_pydatetime() if isinstance(cell, pd.Timestamp) else cell
