"""Project rules and table annotations that the ai_summary prompt must stay consistent with."""

from __future__ import annotations

import re
import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path

from nao_core.commands.chat import bundled_server_binary_path

DEFAULT_RULES_FILE = "RULES.md"
MAX_PROJECT_RULES_CHARS = 20_000
MAX_TABLE_ANNOTATIONS_CHARS = 10_000
TRUNCATION_NOTICE = "\n[... truncated]"
RENDER_RULES_TIMEOUT_SECONDS = 30

_FRONT_MATTER = re.compile(r"\A---[ \t]*\r?\n(?:.*?\r?\n)??---[ \t]*(?:\r?\n|\Z)", re.DOTALL)


def load_project_rules(project_path: Path, rules_file: str | None, warn: Callable[[str], None]) -> str | None:
    """Read the rules file content that every user sees, bounded in size.

    Blocks wrapped in `{% if group(...) %}` are left out: ai_summary.md is readable by
    every user, so it must not be written from rules restricted to some groups. The file
    is skipped when the backend cannot render it.
    """
    rules_name = rules_file or DEFAULT_RULES_FILE
    rules_path = project_path / rules_name
    if not rules_path.is_file():
        return None
    try:
        rules = render_shared_rules(rules_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, RulesRenderError) as error:
        warn(f"{rules_name} not used in ai_summary prompts: {error}")
        return None
    return _bounded(rules_name, rules, MAX_PROJECT_RULES_CHARS, warn)


def load_table_annotations(table_path: Path, warn: Callable[[str], None]) -> str | None:
    """Read the manual notes of a table, without their front matter, bounded in size."""
    annotations_file = table_path / "annotations.md"
    if not annotations_file.is_file():
        return None
    try:
        annotations = strip_front_matter(annotations_file.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError) as error:
        warn(f"{annotations_file} not used in the ai_summary prompt: {error}")
        return None
    return _bounded(str(annotations_file), annotations, MAX_TABLE_ANNOTATIONS_CHARS, warn)


def render_shared_rules(source: str) -> str:
    """Render RULES.md for a user in no group with the backend's own parser, `nao-chat-server render-rules`."""
    if "{%" not in source:
        return source
    command = _rules_renderer_command()
    if command is None:
        raise RulesRenderError("nao-chat-server was not found to render its group conditionals")
    try:
        result = subprocess.run(
            [*command, "render-rules"],
            input=source.encode("utf-8"),
            capture_output=True,
            timeout=RENDER_RULES_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RulesRenderError(f"nao-chat-server render-rules failed: {error}") from error
    if result.returncode != 0:
        stderr = result.stderr.decode("utf-8", errors="replace").strip()
        raise RulesRenderError(stderr or f"nao-chat-server render-rules exited with code {result.returncode}")
    return result.stdout.decode("utf-8")


def strip_front_matter(content: str) -> str:
    front_matter = _FRONT_MATTER.match(content)
    return content[front_matter.end() :] if front_matter else content


class RulesRenderError(RuntimeError):
    """The backend could not render RULES.md."""


def _rules_renderer_command() -> list[str] | None:
    """The bundled binary for pip installs, or the `nao-chat-server` on PATH, like in the Docker image."""
    bundled_binary = bundled_server_binary_path()
    if bundled_binary.is_file():
        return [str(bundled_binary)]
    binary_on_path = shutil.which("nao-chat-server")
    return [binary_on_path] if binary_on_path else None


def _bounded(label: str, text: str, max_chars: int, warn: Callable[[str], None]) -> str | None:
    text = text.strip()
    if not text:
        return None
    if len(text) <= max_chars:
        return text
    warn(f"{label} has {len(text):,} characters; only the first {max_chars:,} are sent to the ai_summary prompt")
    return text[:max_chars] + TRUNCATION_NOTICE
