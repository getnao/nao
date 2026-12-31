import pytest
from pydantic import ValidationError

from nao_core.config.powerbi import PowerBIConfig, PowerBISemanticModel


@pytest.mark.parametrize(
    "first_name, second_name",
    [
        ("sales", "sales"),
        ("sales", "Sales"),
        ("sales-us", "sales_us"),
    ],
)
def test_semantic_models_sharing_a_folder_or_a_metric_prefix_are_rejected(first_name: str, second_name: str):
    models = [
        PowerBISemanticModel(name=first_name, workspace_id="ws-1", semantic_model_id="sm-1"),
        PowerBISemanticModel(name=second_name, workspace_id="ws-1", semantic_model_id="sm-2"),
    ]

    with pytest.raises(ValidationError, match=f"'{first_name}' and '{second_name}' would share"):
        PowerBIConfig(tenant_id="tenant", client_id="client", client_secret="secret", semantic_models=models)
