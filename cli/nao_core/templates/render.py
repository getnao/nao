"""Render user Jinja templates in the context folder.

This module discovers and renders `.j2` files in the nao context folder,
making the `nao` object available for accessing provider data.

Template files are rendered to the same location without the `.j2` extension.
For example: `docs/report.md.j2` → `docs/report.md`
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from jinja2 import Environment, FileSystemLoader, TemplateError

from .context import create_nao_context

if TYPE_CHECKING:
    from rich.console import Console

    from nao_core.config.base import NaoConfig

DEFAULT_EXCLUDE_DIRS = frozenset(
    {
        "templates",
        "databases",
        ".git",
        ".venv",
        "venv",
        "node_modules",
        "__pycache__",
        ".nao",
    }
)


@dataclass
class TemplateRenderResult:
    """Result of rendering user templates."""

    templates_rendered: int
    templates_failed: int
    rendered_files: list[str]
    errors: list[str]

    def get_summary(self) -> str:
        """Get a human-readable summary of the render result."""
        if self.templates_rendered == 0 and self.templates_failed == 0:
            return "No templates found"

        parts = []
        if self.templates_rendered > 0:
            parts.append(f"{self.templates_rendered} rendered")
        if self.templates_failed > 0:
            parts.append(f"{self.templates_failed} failed")
        return ", ".join(parts)


def discover_templates(
    project_path: Path,
    exclude_dirs: set[str] | None = None,
) -> list[Path]:
    """Discover all `.j2` template files in the project, pruning excluded subtrees in-place."""
    excluded = DEFAULT_EXCLUDE_DIRS if exclude_dirs is None else exclude_dirs
    templates: list[Path] = []
    root_str = str(project_path)

    for dirpath, dirnames, filenames in os.walk(root_str):
        dirnames[:] = [name for name in dirnames if name not in excluded]
        rel_dir = os.path.relpath(dirpath, root_str)
        for filename in filenames:
            if filename.endswith(".j2"):
                templates.append(Path(filename) if rel_dir == "." else Path(rel_dir, filename))

    return sorted(templates)


def _create_render_environment(project_path: Path, config: NaoConfig) -> tuple[Environment, Any]:
    env = Environment(
        loader=FileSystemLoader(str(project_path)),
        autoescape=False,
        trim_blocks=True,
        lstrip_blocks=True,
        keep_trailing_newline=True,
    )
    nao = create_nao_context(config, project_path=project_path)
    env.filters["to_json"] = lambda v, indent=None: json.dumps(v, indent=indent, default=str, ensure_ascii=False)
    nao.file.register_filters(env)
    return env, nao


def render_template(
    template_path: Path,
    project_path: Path,
    config: NaoConfig,
    *,
    env: Environment | None = None,
    nao: Any | None = None,
) -> Path:
    """Render a single template file."""
    if env is None or nao is None:
        env, nao = _create_render_environment(project_path, config)

    template = env.get_template(str(template_path))
    rendered = template.render(nao=nao)

    output_path = project_path / str(template_path)[:-3]
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(rendered, encoding="utf-8")

    return output_path


def render_all_templates(
    project_path: Path,
    config: NaoConfig,
    console: "Console | None" = None,
) -> TemplateRenderResult:
    """Discover and render all user templates in the project."""
    from rich.console import Console

    if console is None:
        console = Console()

    templates = discover_templates(project_path)

    if not templates:
        return TemplateRenderResult(
            templates_rendered=0,
            templates_failed=0,
            rendered_files=[],
            errors=[],
        )

    env, nao = _create_render_environment(project_path, config)
    rendered_files: list[str] = []
    errors: list[str] = []

    for template_path in templates:
        nao.file.clear_cache()
        try:
            output_path = render_template(template_path, project_path, config, env=env, nao=nao)
            rendered_files.append(str(output_path.relative_to(project_path)))
            console.print(f"  [dim]→[/dim] {template_path} [dim]→[/dim] {output_path.name}")
        except TemplateError as e:
            error_msg = f"{template_path}: {e}"
            errors.append(error_msg)
            console.print(f"  [red]✗[/red] {template_path}: {e}")
        except Exception as e:
            error_msg = f"{template_path}: {type(e).__name__}: {e}"
            errors.append(error_msg)
            console.print(f"  [red]✗[/red] {template_path}: {e}")

    return TemplateRenderResult(
        templates_rendered=len(rendered_files),
        templates_failed=len(errors),
        rendered_files=rendered_files,
        errors=errors,
    )


__all__ = [
    "TemplateRenderResult",
    "discover_templates",
    "render_template",
    "render_all_templates",
]
