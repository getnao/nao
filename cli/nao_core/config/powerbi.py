from pydantic import BaseModel, Field


class PowerBISemanticModel(BaseModel):
    """A Power BI semantic model whose definition is synced as agent context."""

    name: str = Field(
        pattern=r"^[A-Za-z0-9_-]+$",
        description="Folder name of the model under semantics/powerbi/ (letters, digits, '_' and '-')",
    )
    workspace_id: str = Field(description="ID of the Power BI / Fabric workspace that holds the semantic model")
    semantic_model_id: str = Field(description="ID of the semantic model (called dataset in older Power BI screens)")


class PowerBIConfig(BaseModel):
    """Power BI access through the Fabric and Power BI REST APIs with a service principal."""

    tenant_id: str = Field(description="Microsoft Entra (Azure AD) tenant ID")
    client_id: str = Field(description="Application (client) ID of the service principal")
    client_secret: str = Field(description="Client secret of the service principal")
    semantic_models: list[PowerBISemanticModel] = Field(
        default_factory=list,
        description="The semantic models to sync. Leave empty to only migrate reports with `nao migrate powerbi`",
    )
    database: str | None = Field(
        default=None,
        description=(
            "Name of the configured database that holds the models' tables, where measures translated to SQL run. "
            "Optional when a single database is configured."
        ),
    )
