from typing import cast

from dotenv import set_key

from nao_core.commands.migrate.config_section import update_config_section
from nao_core.config import resolve_project_path
from nao_core.text_files import read_text
from nao_core.ui import UI, ask_text

ENV_VARIABLES = {
    "tenant_id": "POWERBI_TENANT_ID",
    "client_id": "POWERBI_CLIENT_ID",
    "client_secret": "POWERBI_CLIENT_SECRET",
}


def configure() -> None:
    project_path = resolve_project_path()
    config_path = project_path / "nao_config.yaml"

    if not config_path.exists():
        raise ValueError(f"No nao_config.yaml found in {project_path}")

    answers = {
        "tenant_id": cast(str, ask_text("Microsoft Entra tenant ID:", required_field=True)),
        "client_id": cast(str, ask_text("Service principal client ID:", required_field=True)),
        "client_secret": cast(str, ask_text("Service principal client secret:", password=True, required_field=True)),
    }

    for key, variable in ENV_VARIABLES.items():
        set_key(project_path / ".env", variable, answers[key])
    references = {key: f"${{{{ env('{variable}') }}}}" for key, variable in ENV_VARIABLES.items()}
    config_path.write_text(update_config_section(read_text(config_path), "powerbi", references), encoding="utf-8")

    UI.success(f"Saved Power BI credentials to .env as {', '.join(ENV_VARIABLES.values())}")
    UI.warn(".env contains the Power BI client secret. Do not commit it.")
