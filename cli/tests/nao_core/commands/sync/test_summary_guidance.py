import shutil
import sys
from pathlib import Path

import pytest

from nao_core.commands.sync.markers import ensure_annotations_file
from nao_core.commands.sync.providers.databases import summary_guidance
from nao_core.commands.sync.providers.databases.summary_guidance import (
    MAX_PROJECT_RULES_CHARS,
    MAX_TABLE_ANNOTATIONS_CHARS,
    TRUNCATION_NOTICE,
    RulesRenderError,
    load_project_rules,
    load_table_annotations,
    render_shared_rules,
    strip_front_matter,
)

BACKEND_CLI = Path(__file__).resolve().parents[5] / "apps" / "backend" / "src" / "cli.ts"
GROUP_RULES = '- Shared.\n{% if group("ops") %}\n- Ops only.\n{% endif %}\n'


@pytest.fixture
def backend_renderer(monkeypatch: pytest.MonkeyPatch):
    bun = shutil.which("bun")
    if bun is None or not BACKEND_CLI.is_file():
        pytest.skip("needs bun and the monorepo checkout")
    monkeypatch.setattr(summary_guidance, "_rules_renderer_command", lambda: [bun, str(BACKEND_CLI)])


def use_fake_renderer(monkeypatch: pytest.MonkeyPatch, script: str | None):
    command = None if script is None else [sys.executable, "-c", script]
    monkeypatch.setattr(summary_guidance, "_rules_renderer_command", lambda: command)


class TestRenderSharedRules:
    def test_returns_rules_without_directives_without_a_renderer(self, monkeypatch: pytest.MonkeyPatch):
        use_fake_renderer(monkeypatch, None)
        source = "- Shared.\n```\ncode\n```\n"

        assert render_shared_rules(source) == source

    def test_returns_what_the_renderer_prints(self, monkeypatch: pytest.MonkeyPatch):
        use_fake_renderer(monkeypatch, "import sys; sys.stdout.write(sys.argv[-1] + ':' + sys.stdin.read().upper())")

        assert render_shared_rules(GROUP_RULES) == "render-rules:" + GROUP_RULES.upper()

    @pytest.mark.parametrize(
        ("script", "message"),
        [
            (None, "was not found"),
            ("import sys; sys.stderr.write('bad directive'); sys.exit(1)", "bad directive"),
            ("import sys; sys.exit(3)", "exited with code 3"),
        ],
        ids=["no-renderer", "renderer-error", "silent-failure"],
    )
    def test_raises_when_the_renderer_fails(self, monkeypatch: pytest.MonkeyPatch, script: str | None, message: str):
        use_fake_renderer(monkeypatch, script)

        with pytest.raises(RulesRenderError, match=message):
            render_shared_rules(GROUP_RULES)

    @pytest.mark.parametrize(
        ("source", "expected"),
        [
            (GROUP_RULES, "- Shared.\n"),
            ('Shared\n```\n{% if group("x") %}\n```\n', 'Shared\n```\n{% if group("x") %}\n```\n'),
            ('{% if group("a") %}\nUse `{% if group("x") %}` here.\n{% endif %}\nShared\n', "Shared\n"),
        ],
        ids=["group-block", "fenced-example", "nested-in-removed-block"],
    )
    def test_renders_with_the_backend_parser(self, backend_renderer, source: str, expected: str):
        assert render_shared_rules(source) == expected

    def test_raises_the_backend_error(self, backend_renderer):
        with pytest.raises(RulesRenderError, match="matching endif"):
            render_shared_rules('- Shared.\n{% if group("ops") %}\n- Ops only.\n')


class TestLoadProjectRules:
    def test_returns_none_without_rules_file(self, tmp_path: Path):
        warnings: list[str] = []

        assert load_project_rules(tmp_path, None, warnings.append) is None
        assert warnings == []

    def test_returns_none_for_blank_rules(self, tmp_path: Path):
        (tmp_path / "RULES.md").write_text("\n  \n")

        assert load_project_rules(tmp_path, None, [].append) is None

    def test_returns_shared_rules(self, tmp_path: Path, backend_renderer):
        (tmp_path / "RULES.md").write_text(GROUP_RULES)

        assert load_project_rules(tmp_path, None, [].append) == "- Shared."

    def test_reads_the_configured_rules_file(self, tmp_path: Path):
        (tmp_path / "RULES.md").write_text("- Default file.")
        (tmp_path / "context").mkdir()
        (tmp_path / "context" / "AGENT_RULES.md").write_text("- Configured file.")

        assert load_project_rules(tmp_path, "context/AGENT_RULES.md", [].append) == "- Configured file."

    def test_truncates_long_rules_with_a_warning(self, tmp_path: Path):
        (tmp_path / "RULES.md").write_text("r" * (MAX_PROJECT_RULES_CHARS + 50))
        warnings: list[str] = []

        rules = load_project_rules(tmp_path, None, warnings.append)

        assert rules == "r" * MAX_PROJECT_RULES_CHARS + TRUNCATION_NOTICE
        assert len(warnings) == 1
        assert "RULES.md" in warnings[0]

    def test_skips_rules_the_renderer_rejects_with_a_warning(self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
        use_fake_renderer(monkeypatch, "import sys; sys.stderr.write('no matching endif'); sys.exit(1)")
        (tmp_path / "RULES.md").write_text(GROUP_RULES)
        warnings: list[str] = []

        assert load_project_rules(tmp_path, None, warnings.append) is None
        assert warnings == ["RULES.md not used in ai_summary prompts: no matching endif"]


class TestStripFrontMatter:
    @pytest.mark.parametrize(
        ("content", "expected"),
        [
            ("---\ntype: manual\n---\nBody\n", "Body\n"),
            ("---\r\ntype: manual\r\n---\r\nBody\r\n", "Body\r\n"),
            ("---\n---\nBody\n", "Body\n"),
            ("---\ntype: manual\n---\nKeep this.\n\n---\n\nAnd this.\n", "Keep this.\n\n---\n\nAnd this.\n"),
            (
                "---\n---\nDo not use legacy_flag.\n\n---\nAmounts are in cents.\n",
                "Do not use legacy_flag.\n\n---\nAmounts are in cents.\n",
            ),
        ],
        ids=["standard", "crlf", "empty", "horizontal-rule-in-body", "empty-then-horizontal-rule"],
    )
    def test_strips_a_leading_front_matter_block(self, content: str, expected: str):
        assert strip_front_matter(content) == expected

    @pytest.mark.parametrize(
        "content",
        [
            "----\nDo not use legacy_flag.\n----\nAmounts are in cents.\n",
            "---\nNo closing delimiter.\n",
            "--- title\nBody\n---\n",
        ],
        ids=["longer-horizontal-rules", "unclosed", "text-after-opening-delimiter"],
    )
    def test_keeps_content_without_a_front_matter_block(self, content: str):
        assert strip_front_matter(content) == content


class TestLoadTableAnnotations:
    def test_returns_none_without_annotations_file(self, tmp_path: Path):
        assert load_table_annotations(tmp_path, [].append) is None

    def test_returns_none_for_the_default_annotations_file(self, tmp_path: Path):
        ensure_annotations_file(tmp_path)

        assert load_table_annotations(tmp_path, [].append) is None

    def test_strips_front_matter(self, tmp_path: Path):
        ensure_annotations_file(tmp_path)
        annotations_file = tmp_path / "annotations.md"
        annotations_file.write_text(annotations_file.read_text() + "\nstate is the current status.\n")

        assert load_table_annotations(tmp_path, [].append) == "state is the current status."

    def test_truncates_long_annotations_with_a_warning(self, tmp_path: Path):
        (tmp_path / "annotations.md").write_text("a" * (MAX_TABLE_ANNOTATIONS_CHARS + 1))
        warnings: list[str] = []

        annotations = load_table_annotations(tmp_path, warnings.append)

        assert annotations == "a" * MAX_TABLE_ANNOTATIONS_CHARS + TRUNCATION_NOTICE
        assert len(warnings) == 1
        assert "annotations.md" in warnings[0]
