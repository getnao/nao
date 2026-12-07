"""Boots the Python sidecar as the image does and calls it, so that a build stops when it cannot answer.

The image installs the dependencies of nao-core without a lock file: a release of any of them can break
every request without a change in this repository. Run from the repository root, on the image's packages.
"""

import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import NamedTuple

import yaml

PORT = 8765
SECRET = "sidecar-smoke-test"
STARTUP_TIMEOUT_SECONDS = 120
REPOSITORY = Path(__file__).resolve().parent.parent
SEMANTIC_MANIFEST = REPOSITORY / "cli" / "tests" / "nao_core" / "semantic_layer" / "semantic_manifest.json"
UNENFORCED = {"enforced": False}


class Check(NamedTuple):
    name: str
    path: str
    posted_body: dict | None
    expected_text: str


def main() -> int:
    with tempfile.TemporaryDirectory() as folder, tempfile.TemporaryFile("w+") as log:
        project = create_project(Path(folder))
        sidecar = start_sidecar(log)
        try:
            failures = [failure for check in checks(project) if (failure := run_check(check))]
        finally:
            stop(sidecar)
        if failures:
            log.seek(0)
            print("\n".join(failures), "\n--- sidecar log ---", log.read()[-6000:], sep="\n")
    return 1 if failures else 0


def checks(project: str) -> list[Check]:
    return [
        Check("health", "/health", None, '"status":"ok"'),
        Check(
            "execute_sql",
            "/execute_sql",
            {
                "sql": "SELECT 42 AS answer",
                "nao_project_folder": project,
                "database_id": "warehouse",
                "table_access": UNENFORCED,
                "column_security": UNENFORCED,
                "row_security": UNENFORCED,
            },
            "42",
        ),
        Check(
            "semantic layer compile",
            "/semantic_layer/compile",
            {"nao_project_folder": project, "metrics": ["revenue"], "group_by": ["metric_time__month"]},
            "AS revenue",
        ),
    ]


def run_check(check: Check) -> str | None:
    status, answer = call(check.path, check.posted_body)
    if status == 200 and check.expected_text in answer:
        print(f"ok: {check.name}")
        return None
    return f"FAILED: {check.name} answered {status}: {answer[:500]}"


def create_project(folder: Path) -> str:
    manifest = folder / ".meta" / "semantic_layer" / "semantic_manifest.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text(SEMANTIC_MANIFEST.read_text())
    config = {
        "project_name": "sidecar-smoke-test",
        "databases": [{"name": "warehouse", "type": "duckdb", "path": ":memory:"}],
        "semantic_layer": {
            "type": "metricflow",
            "manifest_path": "dbt/target/semantic_manifest.json",
            "database": "warehouse",
        },
    }
    (folder / "nao_config.yaml").write_text(yaml.dump(config))
    return str(folder)


def start_sidecar(log) -> subprocess.Popen:
    """Runs the command of docker/supervisord.conf and waits for the sidecar to accept connections."""
    sidecar = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "apps.backend.fastapi.main:app", "--host", "127.0.0.1", "--port", str(PORT)],
        cwd=REPOSITORY,
        env={**os.environ, "BETTER_AUTH_SECRET": SECRET, "PYTHONDONTWRITEBYTECODE": "1"},
        stdout=log,
        stderr=subprocess.STDOUT,
    )
    deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS
    while not is_reachable() and sidecar.poll() is None and time.monotonic() < deadline:
        time.sleep(1)
    return sidecar


def stop(sidecar: subprocess.Popen) -> None:
    sidecar.terminate()
    try:
        sidecar.wait(timeout=30)
    except subprocess.TimeoutExpired:
        sidecar.kill()


def is_reachable() -> bool:
    return call("/health", None)[0] is not None


def call(path: str, body: dict | None) -> tuple[int | None, str]:
    request = urllib.request.Request(
        f"http://127.0.0.1:{PORT}{path}",
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "X-Nao-Internal-Secret": SECRET},
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()
    except OSError as error:
        return None, str(error)


if __name__ == "__main__":
    sys.exit(main())
