from pathlib import Path
from unittest.mock import patch

import pytest
import yaml
from dotenv import dotenv_values

from nao_core.commands.migrate.powerbi.configure import configure
from nao_core.commands.migrate.powerbi.migrate_powerbi import load_powerbi_config


def test_configure_stores_credentials_in_dotenv_and_keeps_semantic_models(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "nao_config.yaml").write_text(
        """project_name: example
powerbi:
  # Service principal
  tenant_id: old-tenant
  client_id: old-client
  client_secret: old-secret
  semantic_models:
    - name: sales
      workspace_id: workspace
      semantic_model_id: model
""",
        encoding="utf-8",
    )
    (tmp_path / ".env").write_text("OTHER=kept\n", encoding="utf-8")
    monkeypatch.chdir(tmp_path)

    with patch(
        "nao_core.commands.migrate.powerbi.configure.ask_text",
        side_effect=["tenant", "client", "new-secret"],
    ):
        configure()

    config_text = (tmp_path / "nao_config.yaml").read_text(encoding="utf-8")
    assert "# Service principal" in config_text
    assert {
        key: value for key, value in yaml.safe_load(config_text)["powerbi"].items() if key != "semantic_models"
    } == {
        "tenant_id": "${{ env('POWERBI_TENANT_ID') }}",
        "client_id": "${{ env('POWERBI_CLIENT_ID') }}",
        "client_secret": "${{ env('POWERBI_CLIENT_SECRET') }}",
    }
    environment = {"POWERBI_TENANT_ID": "tenant", "POWERBI_CLIENT_ID": "client", "POWERBI_CLIENT_SECRET": "new-secret"}
    assert dotenv_values(tmp_path / ".env") == {"OTHER": "kept", **environment}

    for variable, value in environment.items():
        monkeypatch.setenv(variable, value)
    config = load_powerbi_config()
    assert (config.tenant_id, config.client_id, config.client_secret) == ("tenant", "client", "new-secret")
    assert [model.name for model in config.semantic_models] == ["sales"]
