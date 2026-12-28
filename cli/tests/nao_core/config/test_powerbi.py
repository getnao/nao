import pytest
from pydantic import ValidationError

from nao_core.config.powerbi import PowerBIConfig, PowerBISemanticModel


@pytest.mark.parametrize("second_name", ["sales", "Sales"])
def test_semantic_models_sharing_a_folder_are_rejected(second_name: str):
    models = [
        PowerBISemanticModel(name="sales", workspace_id="ws-1", semantic_model_id="sm-1"),
        PowerBISemanticModel(name=second_name, workspace_id="ws-1", semantic_model_id="sm-2"),
    ]

    with pytest.raises(ValidationError, match=f"'sales' and '{second_name}' would share a folder"):
        PowerBIConfig(tenant_id="tenant", client_id="client", client_secret="secret", semantic_models=models)
