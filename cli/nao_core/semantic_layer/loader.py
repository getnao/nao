"""Picks the engine that reads the semantic layer a project declares."""

from pathlib import Path

from nao_core.config.semantic_layer import SemanticLayerConfig, SemanticLayerType

from .metricflow import SYNCED_MANIFEST_RELATIVE_PATH, MetricFlowSemanticLayer, metricflow_dialect_for
from .ossie import OssieSemanticLayer

# One file per format, so a project that changes format never reads the copy of the previous one.
SYNCED_DEFINITIONS_RELATIVE_PATHS = {
    SemanticLayerType.METRICFLOW: SYNCED_MANIFEST_RELATIVE_PATH,
    SemanticLayerType.OSSIE: SYNCED_MANIFEST_RELATIVE_PATH.with_name("ossie_model.yaml"),
}


def load_semantic_layer(
    semantic_layer: SemanticLayerConfig, project_path: Path, database_type: str
) -> MetricFlowSemanticLayer | OssieSemanticLayer:
    """The project's semantic layer, compiling SQL for the given type of database."""
    path = runtime_manifest_path(semantic_layer, project_path)
    if semantic_layer.type == SemanticLayerType.OSSIE:
        return OssieSemanticLayer.load(path, database_type)
    return MetricFlowSemanticLayer.load(path, metricflow_dialect_for(database_type))


def runtime_manifest_path(semantic_layer: SemanticLayerConfig, project_path: Path) -> Path:
    """Prefer the synced copy of the definitions, falling back to the configured source path."""
    synced = project_path / SYNCED_DEFINITIONS_RELATIVE_PATHS[semantic_layer.type]
    if synced.is_file():
        return synced
    return semantic_layer.resolve_manifest_path(project_path)
