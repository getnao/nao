from importlib.metadata import requires

import pytest
from packaging.requirements import Requirement

from nao_core.config import NaoConfig
from nao_core.config.databases import DatabricksConfig
from nao_core.config.llm import LLMConfig, LLMProvider, ProviderConfig
from nao_core.config.semantic_layer import SemanticLayerConfig, SemanticLayerType
from nao_core.deps import MissingDependencyError, get_required_extras, require_database_backend, require_dependency


def test_require_database_backend_uses_public_extra_for_shared_ibis_backend(monkeypatch):
    def raise_missing_backend(module_name: str):
        assert module_name == "ibis.backends.postgres"
        raise ModuleNotFoundError(module_name)

    monkeypatch.setattr("nao_core.deps.importlib.import_module", raise_missing_backend)

    with pytest.raises(MissingDependencyError) as exc_info:
        require_database_backend("postgres", extra="redshift", database_type="redshift")

    message = str(exc_info.value)
    assert "to connect to redshift databases" in message
    assert "pip install 'nao-core[redshift]'" in message
    assert "uv pip install 'nao-core[redshift]'" in message


def test_missing_dependency_error_keeps_extra_brackets_in_pip_command():
    """Provider extras must keep [name] brackets — callers escape only at render time."""
    message = str(MissingDependencyError("anthropic", "anthropic", "for Anthropic LLM provider"))
    assert "pip install 'nao-core[anthropic]'" in message
    assert "uv pip install 'nao-core[anthropic]'" in message


def test_require_dependency_raises_missing_dependency_with_extra(monkeypatch):
    def raise_import_error(module_name: str):
        raise ImportError(module_name)

    monkeypatch.setattr("nao_core.deps.importlib.import_module", raise_import_error)

    with pytest.raises(MissingDependencyError) as exc_info:
        require_dependency("anthropic", "anthropic", "for Anthropic LLM provider")

    assert "pip install 'nao-core[anthropic]'" in str(exc_info.value)


def test_nao_core_declares_packaging_as_core_dependency():
    """ibis SQL backends import packaging, but extras like ibis-framework[mssql] don't declare it."""
    core_requirements = [Requirement(spec) for spec in requires("nao-core") or []]

    assert any(req.name == "packaging" and req.marker is None for req in core_requirements)


def test_semantic_layer_config_requires_semantic_layer_extra():
    config = NaoConfig(project_name="p", semantic_layer=SemanticLayerConfig(manifest_path="m.json"))

    assert "semantic-layer" in get_required_extras(config)
    assert "semantic-layer" not in get_required_extras(NaoConfig(project_name="p"))


def test_ossie_semantic_layer_needs_no_extra():
    semantic_layer = SemanticLayerConfig(type=SemanticLayerType.OSSIE, manifest_path="model.yaml")

    assert get_required_extras(NaoConfig(project_name="p", semantic_layer=semantic_layer)) == []


def test_databricks_llm_provider_requires_the_openai_extra_not_the_warehouse_one():
    """The Databricks LLM provider calls serving endpoints with the OpenAI client, unlike the Databricks warehouse."""
    llm_only = NaoConfig(
        project_name="p",
        llm=LLMConfig(providers=[ProviderConfig(provider=LLMProvider.DATABRICKS, base_url="https://dbc.example.com")]),
    )
    with_warehouse = llm_only.model_copy(
        update={
            "databases": [
                DatabricksConfig(name="dbx", server_hostname="dbc.example.com", http_path="/sql", access_token="t")
            ]
        }
    )

    assert get_required_extras(llm_only) == ["openai"]
    assert get_required_extras(with_warehouse) == ["databricks", "openai"]
