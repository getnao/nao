from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from nao_core.text_files import read_text
from nao_core.ui import UI

TESTS_FOLDER = "tests/"
DEFAULT_OUTPUT_FOLDER = Path(TESTS_FOLDER) / "outputs"


def resolve_output_dir(project_path: Path, output_dir: str | None) -> Path:
    """The folder results are saved to, relative to the project unless absolute."""
    return project_path / Path(output_dir or DEFAULT_OUTPUT_FOLDER).expanduser()


class InvalidTestFileError(Exception):
    """Raised when one or more test YAML files cannot be loaded."""


@dataclass
class TestCase:
    """A single test case loaded from a YAML file."""

    name: str
    prompt: str
    file_path: Path
    checks: list[dict[str, Any]]

    @property
    def reference_sql(self) -> str | None:
        data = next((check for check in self.checks if check.get("type") == "data"), None)
        return data.get("sql") if data else None


def discover_tests(
    project_path: Path,
    validate: Callable[[list[dict[str, str]]], dict[str, Any]],
) -> list[TestCase]:
    """Discover all test cases in the tests/ folder.

    Raises ``InvalidTestFileError`` when any test file fails to load, so that a malformed
    test cannot be silently skipped and leave the run green.
    """
    tests_dir = project_path / TESTS_FOLDER

    if not tests_dir.exists():
        UI.warn(f"Tests folder not found: {tests_dir}")
        return []

    test_files = [
        p
        for p in (*tests_dir.rglob("*.yml"), *tests_dir.rglob("*.yaml"))
        if "outputs" not in p.relative_to(tests_dir).parts
    ]

    if not test_files:
        UI.warn(f"No test files found in {tests_dir}")
        return []

    sorted_files = sorted(test_files)
    readable_files: list[dict[str, str]] = []
    load_errors: list[str] = []
    for file_path in sorted_files:
        path = str(file_path.relative_to(tests_dir))
        try:
            readable_files.append({"path": path, "content": read_text(file_path)})
        except (OSError, UnicodeError) as error:
            load_errors.append(f"{path}: {error}")

    validated = validate(readable_files)
    load_errors += [f"{file['path']}: {file['error']}" for file in validated.get("invalidFiles", [])]
    if load_errors:
        raise InvalidTestFileError(
            "Failed to load test file(s):\n" + "\n".join(f"  - {error}" for error in load_errors)
        )

    files_by_path = {str(file.relative_to(tests_dir)): file for file in sorted_files}
    return [
        TestCase(
            name=test["name"],
            prompt=test["prompt"],
            checks=test["checks"],
            file_path=files_by_path[test["path"]],
        )
        for test in validated["tests"]
    ]
