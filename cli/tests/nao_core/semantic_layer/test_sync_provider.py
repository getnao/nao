from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from nao_core.commands.sync.providers.base import SyncResult
from nao_core.commands.sync.providers.semantic_layer.provider import SemanticLayerSyncProvider
from nao_core.config import NaoConfig
from nao_core.config.databases.duckdb import DuckDBConfig
from nao_core.config.semantic_layer import SemanticLayerConfig, SemanticLayerType

FIXTURE_MANIFEST = Path(__file__).parent / "semantic_manifest.json"
FIXTURE_OSSIE_MODEL = Path(__file__).parent / "ossie" / "shop.ossie.yaml"
MANIFEST_PATH = "dbt/target/semantic_manifest.json"
SEMANTIC_LAYER = SemanticLayerConfig(manifest_path=MANIFEST_PATH)


def _project_with_manifest(tmp_path: Path) -> Path:
    manifest = tmp_path / MANIFEST_PATH
    manifest.parent.mkdir(parents=True)
    shutil.copy(FIXTURE_MANIFEST, manifest)
    return tmp_path


def test_provider_only_syncs_when_configured() -> None:
    provider = SemanticLayerSyncProvider()

    assert provider.get_items(NaoConfig(project_name="p")) == []
    config = NaoConfig(project_name="p", semantic_layer=SemanticLayerConfig(manifest_path="m.json"))
    assert provider.get_items(config) == [config.semantic_layer]


def test_sync_writes_manifest_copy_and_docs(tmp_path: Path) -> None:
    project = _project_with_manifest(tmp_path)
    output = project / "semantics"
    (output / "metrics").mkdir(parents=True)
    (output / "metrics" / "stale_metric.md").write_text("old")
    (output / "my_notes.md").write_text("keep me")

    result = SemanticLayerSyncProvider().sync([SEMANTIC_LAYER], output, project_path=project)

    assert result.success
    assert result.items_synced == 3
    assert _synced_manifest(project).read_text() == FIXTURE_MANIFEST.read_text()
    assert sorted(path.name for path in (output / "metrics").iterdir()) == [
        "average_order_value.md",
        "orders.md",
        "revenue.md",
    ]
    assert (output / "my_notes.md").read_text() == "keep me"

    revenue_doc = (output / "metrics" / "revenue.md").read_text()
    assert "# revenue" in revenue_doc
    assert "**Label:** Revenue" in revenue_doc
    assert "Total revenue from orders" in revenue_doc
    assert "- `order__status`" in revenue_doc
    assert '{"metrics": ["revenue"], "group_by": ["metric_time__month"]' in revenue_doc
    assert "{{ Dimension('order__ordered_at') }} IS NOT NULL" in revenue_doc
    assert '"order_by": ["-revenue"], "limit": 10}' in revenue_doc

    ratio_doc = (output / "metrics" / "average_order_value.md").read_text()
    assert "**Type:** ratio" in ratio_doc
    assert "**Input metrics:** `revenue`, `orders`" in ratio_doc

    dimensions_doc = (output / "dimensions.md").read_text()
    assert "| `order__status` | categorical |  | `orders` | Order status |" in dimensions_doc
    assert "| `order__ordered_at` | time | day | `orders` |  |" in dimensions_doc

    readme = (output / "README.md").read_text()
    assert "3 metrics" in readme
    for parameter in ("`metrics`", "`group_by`", "`where`", "`order_by`", "`limit`", "`start_time`, `end_time`"):
        assert f"| {parameter} |" in readme


def test_metric_doc_renders_meta_section(tmp_path: Path) -> None:
    project = _project_with_manifest(tmp_path)
    semantic_layer = SemanticLayerConfig(manifest_path="dbt/target/semantic_manifest.json")
    output = project / "semantics"

    SemanticLayerSyncProvider().sync([semantic_layer], output, project_path=project)

    revenue_doc = (output / "metrics" / "revenue.md").read_text()
    meta_section = revenue_doc.split("## Meta\n\n")[1].split("\n\n## Dimensions")[0]
    assert meta_section.splitlines() == [
        "- `context`:",
        "  - `owner`: Finance Analytics",
        "  - `purpose`: Total revenue from completed orders, net of refunds",
        "- `decisions`:",
        "  - `when_this_drops`:",
        '    - {"action": "Page finance-oncall", "threshold": 0.92}',
        '    - {"action": "Escalate to VP Finance", "threshold": 0.89}',
        "- `expectations`:",
        "  - `healthy_range`: [0.94, 0.99]",
        "  - `seasonality`: Peaks in late November",
    ]


def test_metric_doc_without_meta_has_no_meta_section(tmp_path: Path) -> None:
    project = _project_with_manifest(tmp_path)
    semantic_layer = SemanticLayerConfig(manifest_path="dbt/target/semantic_manifest.json")
    output = project / "semantics"

    SemanticLayerSyncProvider().sync([semantic_layer], output, project_path=project)

    assert "## Meta" not in (output / "metrics" / "orders.md").read_text()


def test_sync_keeps_last_good_manifest_when_source_is_broken(tmp_path: Path) -> None:
    project = _project_with_manifest(tmp_path)
    output = project / "semantics"
    SemanticLayerSyncProvider().sync([SEMANTIC_LAYER], output, project_path=project)
    (project / MANIFEST_PATH).write_text("{ not json")

    result = SemanticLayerSyncProvider().sync([SEMANTIC_LAYER], output, project_path=project)

    assert not result.success
    assert _synced_manifest(project).read_text() == FIXTURE_MANIFEST.read_text()


def test_sync_reports_missing_manifest(tmp_path: Path) -> None:
    semantic_layer = SemanticLayerConfig(manifest_path="nowhere/semantic_manifest.json")

    result = SemanticLayerSyncProvider().sync([semantic_layer], tmp_path / "semantics", project_path=tmp_path)

    assert not result.success
    assert result.error is not None
    assert "not found" in result.error


def _sync_ossie(project: Path, database_names: list[str], capsys: pytest.CaptureFixture[str]) -> tuple[SyncResult, str]:
    shutil.copy(FIXTURE_OSSIE_MODEL, project / "model.yaml")
    config = NaoConfig(
        project_name="p",
        databases=[DuckDBConfig(name=name, path=":memory:") for name in database_names],
        semantic_layer=SemanticLayerConfig(type=SemanticLayerType.OSSIE, manifest_path="model.yaml"),
    )
    provider = SemanticLayerSyncProvider()
    provider.pre_sync(config, project / "semantics")
    result = provider.sync(provider.get_items(config), project / "semantics", project_path=project)
    return result, " ".join(capsys.readouterr().out.split())


def test_ossie_sync_lists_every_unsupported_metric(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    result, printed = _sync_ossie(tmp_path, ["warehouse"], capsys)

    output = tmp_path / "semantics"
    assert result.success
    assert result.get_summary() == "9 metrics, 16 dimensions, 4 not supported"
    assert "metric dax_revenue: it is only written for DAX" in printed
    unsupported = (output / "unsupported.md").read_text()
    assert "| `dax_revenue` | metric | it is only written for DAX | `SUM(Orders[Amount])` |" in unsupported
    assert unsupported.count("| metric |") == 4
    assert not (output / "metrics" / "dax_revenue.md").exists()
    assert "Revenue excludes taxes." in (output / "README.md").read_text()
    assert (tmp_path / ".meta" / "semantic_layer" / "ossie_model.yaml").read_text() == FIXTURE_OSSIE_MODEL.read_text()


def test_ossie_metric_docs_only_offer_metric_time_when_it_exists(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _sync_ossie(tmp_path, ["warehouse"], capsys)

    metrics = tmp_path / "semantics" / "metrics"
    assert '"group_by": ["metric_time__month"]' in (metrics / "orders__total_revenue.md").read_text()
    assert '"metric_time' not in (metrics / "customers__customer_count.md").read_text()


def test_ossie_sync_needs_to_know_the_database(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    result, _ = _sync_ossie(tmp_path, ["one", "two"], capsys)

    assert result.error is not None
    assert "semantic_layer.database" in result.error


def test_metricflow_sync_removes_the_unsupported_list_of_ossie(tmp_path: Path) -> None:
    project = _project_with_manifest(tmp_path)
    output = project / "semantics"
    output.mkdir()
    (output / "unsupported.md").write_text("old")

    SemanticLayerSyncProvider().sync([SEMANTIC_LAYER], output, project_path=project)

    assert not (output / "unsupported.md").exists()


def _synced_manifest(project: Path) -> Path:
    return project / ".meta" / "semantic_layer" / "semantic_manifest.json"
