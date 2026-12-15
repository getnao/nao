import pytest

from nao_core.commands.test.case import InvalidTestFileError, discover_tests
from nao_core.commands.test.case import TestCase as NaoTestCase


def test_discover_tests_sends_recursive_files_to_backend_validation(tmp_path):
    (tmp_path / "tests" / "revenue").mkdir(parents=True)
    (tmp_path / "tests" / "revenue" / "mrr.yml").write_text("prompt: how much mrr\n")
    (tmp_path / "tests" / "ops" / "sla").mkdir(parents=True)
    (tmp_path / "tests" / "ops" / "sla" / "uptime.yaml").write_text("prompt: uptime\n")
    received = []

    def validate(files):
        received.extend(files)
        return {
            "tests": [
                {
                    "path": file["path"],
                    "name": file["path"].split("/")[-1].split(".")[0],
                    "prompt": file["content"].removeprefix("prompt: ").strip(),
                    "checks": [],
                }
                for file in files
            ],
            "invalidFiles": [],
        }

    cases = discover_tests(tmp_path, validate)

    assert received == [
        {"path": "ops/sla/uptime.yaml", "content": "prompt: uptime\n"},
        {"path": "revenue/mrr.yml", "content": "prompt: how much mrr\n"},
    ]
    assert {case.name for case in cases} == {"mrr", "uptime"}


def test_discover_tests_uses_backend_validated_fields(tmp_path):
    test_file = tmp_path / "tests" / "revenue.yml"
    test_file.parent.mkdir()
    test_file.write_text("legacy yaml is opaque to the cli")
    checks = [{"type": "data", "sql": "select 1"}, {"type": "judge", "criteria": "clear"}]

    cases = discover_tests(
        tmp_path,
        lambda files: {
            "tests": [
                {
                    "path": "revenue.yml",
                    "name": "Revenue",
                    "prompt": "total revenue",
                    "hint": "Net of refunds",
                    "checks": checks,
                }
            ],
            "invalidFiles": [],
        },
    )

    assert cases == [
        NaoTestCase(name="Revenue", prompt="total revenue", file_path=test_file, checks=checks, hint="Net of refunds")
    ]
    assert cases[0].reference_sql == "select 1"


def test_discover_tests_ignores_outputs_dir(tmp_path):
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests" / "real.yml").write_text("prompt: real\n")
    (tmp_path / "tests" / "outputs").mkdir()
    (tmp_path / "tests" / "outputs" / "results.yml").write_text("prompt: not a test\n")

    received = []

    def validate(files):
        received.extend(files)
        return {
            "tests": [{"path": "real.yml", "name": "real", "prompt": "real", "checks": []}],
            "invalidFiles": [],
        }

    cases = discover_tests(tmp_path, validate)

    assert {c.name for c in cases} == {"real"}
    assert [file["path"] for file in received] == ["real.yml"]


def test_discover_tests_reports_every_read_and_backend_validation_error(tmp_path):
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests" / "first.yml").write_text("prompt: p\n")
    (tmp_path / "tests" / "second.yml").write_text("sql: select 1\n")
    (tmp_path / "tests" / "unreadable.yml").mkdir()
    received = []

    def validate(files):
        received.extend(file["path"] for file in files)
        return {
            "tests": [],
            "invalidFiles": [
                {"path": "first.yml", "error": "checks must be a list"},
                {"path": "second.yml", "error": "prompt is required"},
            ],
        }

    with pytest.raises(InvalidTestFileError) as excinfo:
        discover_tests(tmp_path, validate)

    assert "first.yml" in str(excinfo.value)
    assert "checks must be a list" in str(excinfo.value)
    assert "second.yml" in str(excinfo.value)
    assert "prompt is required" in str(excinfo.value)
    assert "unreadable.yml" in str(excinfo.value)
    assert received == ["first.yml", "second.yml"]
