"""Unit tests for the user template renderer (render.py)."""

import json
from pathlib import Path
from unittest.mock import MagicMock, patch

from nao_core.templates.render import discover_templates, render_all_templates, render_template


class TestDiscoverAndBatchRender:
    def test_discover_templates_prunes_excluded_directories(self, tmp_path: Path):
        (tmp_path / "docs").mkdir()
        (tmp_path / "docs" / "summary.md.j2").write_text("hi")
        for excluded in ("databases", ".git", "templates", "node_modules"):
            excluded_dir = tmp_path / excluded / "nested"
            excluded_dir.mkdir(parents=True)
            (excluded_dir / "ignored.md.j2").write_text("skip")

        found = discover_templates(tmp_path)

        assert found == [Path("docs/summary.md.j2")]

    def test_render_all_templates_reuses_single_nao_context(self, tmp_path: Path):
        (tmp_path / "one.md.j2").write_text("A: {{ nao.label }}")
        (tmp_path / "two.md.j2").write_text("B: {{ nao.label }}")
        nao = MagicMock(label="shared")

        with patch("nao_core.templates.render.create_nao_context", return_value=nao) as mock_ctx:
            result = render_all_templates(tmp_path, config=None, console=MagicMock())  # type: ignore[arg-type]

        assert result.templates_rendered == 2
        assert result.templates_failed == 0
        mock_ctx.assert_called_once()
        assert (tmp_path / "one.md").read_text() == "A: shared"
        assert (tmp_path / "two.md").read_text() == "B: shared"

    def test_render_all_templates_sees_files_written_by_earlier_templates(self, tmp_path: Path):
        (tmp_path / "docs").mkdir()
        (tmp_path / "a.md.j2").write_text("{{ nao.file.glob('docs/*.md') | length }}")
        (tmp_path / "docs" / "report.md.j2").write_text("report")
        (tmp_path / "z.md.j2").write_text("{{ nao.file.glob('docs/*.md') | length }}")

        result = render_all_templates(tmp_path, config=None, console=MagicMock())  # type: ignore[arg-type]

        assert result.templates_failed == 0
        assert (tmp_path / "a.md").read_text() == "0"
        assert (tmp_path / "z.md").read_text() == "1"


class TestRenderTemplateToJsonFilter:
    def test_to_json_preserves_non_ascii(self, tmp_path: Path):
        rendered = _render(tmp_path, "{{ nao.data | to_json }}", data={"name": "テスト", "emoji": "🎉"})

        assert "テスト" in rendered
        assert "🎉" in rendered
        assert "\\u" not in rendered
        parsed = json.loads(rendered)
        assert parsed == {"name": "テスト", "emoji": "🎉"}

    def test_to_json_non_ascii_roundtrips(self, tmp_path: Path):
        rows = [
            {"id": 1, "city": "東京"},
            {"id": 2, "city": "서울"},
            {"id": 3, "city": "القاهرة"},
        ]

        rendered = _render(tmp_path, "{{ nao.rows | to_json(indent=2) }}", rows=rows)

        assert "東京" in rendered
        assert "서울" in rendered
        assert "القاهرة" in rendered
        assert "\\u" not in rendered
        parsed = json.loads(rendered)
        assert parsed == rows


def _render(project_path: Path, template_source: str, **nao_attributes: object) -> str:
    (project_path / "test.md.j2").write_text(template_source)
    nao = MagicMock()
    for name, value in nao_attributes.items():
        setattr(nao, name, value)

    with patch("nao_core.templates.render.create_nao_context", return_value=nao):
        output_path = render_template(
            template_path=Path("test.md.j2"),
            project_path=project_path,
            config=None,  # type: ignore[arg-type]
        )
    return output_path.read_text()
