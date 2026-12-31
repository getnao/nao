"""Reads an Apache Ossie file, from the 0.1 exports of Snowflake to the current 0.3 development format."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from nao_core.semantic_layer.metricflow import SemanticLayerError
from nao_core.text_files import read_text

SUPPORTED_VERSIONS = ("0.1", "0.2", "0.3")
PORTABLE_DIALECT = "OSSIE_SQL_2026"
TEMPORAL_DATATYPES = ("Date", "DateTime", "DateTimeTz")


class OssieNode(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)


class DialectExpression(OssieNode):
    dialect: str
    expression: str


class Expression(OssieNode):
    """`sql` is the portable form. `dialects` holds the ones written for a given SQL engine or BI tool."""

    sql: str | None = None
    dialects: tuple[DialectExpression, ...] = ()

    @model_validator(mode="before")
    @classmethod
    def _read_every_version(cls, data: Any) -> Any:
        """0.3 renames `dialects`, and no longer lets one of its entries hold the portable form."""
        if not isinstance(data, dict):
            return data
        written = data.get("nonportable_dialects") or data.get("dialects") or []
        portable = [entry for entry in written if isinstance(entry, dict) and entry.get("dialect") == PORTABLE_DIALECT]
        sql = data.get("sql")
        if sql is None and portable and "nonportable_dialects" not in data:
            sql = portable[0].get("expression")
        return {"sql": sql, "dialects": [entry for entry in written if entry not in portable]}


class ExtendedMetadata(OssieNode):
    hidden: bool = False


class Described(OssieNode):
    name: str = Field(min_length=1)
    description: str | None = None
    display_name: str | None = None
    ai_context: str | dict[str, Any] | None = None
    extended_metadata: ExtendedMetadata | None = None

    @property
    def is_hidden(self) -> bool:
        return self.extended_metadata is not None and self.extended_metadata.hidden

    @property
    def ai_notes(self) -> dict[str, Any]:
        if isinstance(self.ai_context, str):
            return {"instructions": self.ai_context}
        return {key: value for key, value in (self.ai_context or {}).items() if value}


class FieldRole(OssieNode):
    is_time: bool | None = None


class OssieField(Described):
    expression: Expression
    dimension: FieldRole | None = None
    datatype: str | None = None

    @property
    def is_date(self) -> bool:
        """A time field nao can truncate. An untyped one counts, as Snowflake exports no data types."""
        is_time = self.dimension.is_time if self.dimension else None
        if self.datatype is None:
            return is_time is True
        return self.datatype in TEMPORAL_DATATYPES and is_time is not False


class OssieMetric(Described):
    expression: Expression


class TableSource(OssieNode):
    kind: Literal["table"]
    identifier: tuple[str, ...] = Field(min_length=1)


class OssieDataset(Described):
    source: str | TableSource | dict[str, Any] = Field(union_mode="left_to_right")
    primary_key: tuple[str, ...] | None = None
    unique_keys: tuple[tuple[str, ...], ...] | None = None
    fields: tuple[OssieField, ...] | None = None
    metrics: tuple[OssieMetric, ...] | None = None


class OssieRelationship(OssieNode):
    name: str
    from_dataset: str = Field(alias="from")
    to: str
    from_columns: tuple[str, ...] = Field(min_length=1)
    to_columns: tuple[str, ...] = Field(min_length=1)
    cardinality: Literal["ManyToOne", "OneToMany", "OneToOne"] | None = None

    @model_validator(mode="after")
    def _pair_columns(self) -> OssieRelationship:
        if len(self.from_columns) != len(self.to_columns):
            raise ValueError("from_columns and to_columns must have the same length")
        return self


class OssieDocument(Described):
    datasets: tuple[OssieDataset, ...] = Field(min_length=1)
    relationships: tuple[OssieRelationship, ...] | None = None
    metrics: tuple[OssieMetric, ...] | None = None


def read_document(path: Path) -> OssieDocument:
    """JSON is valid YAML, so one parser reads both."""
    try:
        content = yaml.safe_load(read_text(path))
    except yaml.YAMLError as error:
        raise SemanticLayerError(f"Could not parse the Ossie file {path}: {error}") from error
    if not isinstance(content, dict):
        raise SemanticLayerError(f"The Ossie file {path} does not hold a semantic model.")
    model = _single_model(content, path)
    _check_version(content.get("version") or model.get("version"), path)
    try:
        return OssieDocument.model_validate(model)
    except ValidationError as error:
        issues = "; ".join(f"{'.'.join(map(str, issue['loc']))}: {issue['msg']}" for issue in error.errors()[:5])
        raise SemanticLayerError(f"The Ossie file {path} is not valid: {issues}") from error


def _single_model(content: dict[str, Any], path: Path) -> dict[str, Any]:
    """Until 0.2, models were listed under `semantic_model`."""
    models = content.get("semantic_model", content)
    if isinstance(models, dict):
        return models
    if isinstance(models, list) and len(models) == 1 and isinstance(models[0], dict):
        return models[0]
    count = len(models) if isinstance(models, list) else 0
    raise SemanticLayerError(f"The Ossie file {path} must hold one semantic model, found {count}. Keep one per file.")


def _check_version(version: Any, path: Path) -> None:
    if not str(version).startswith(tuple(f"{supported}." for supported in SUPPORTED_VERSIONS)):
        raise SemanticLayerError(
            f"The Ossie file {path} declares version `{version}`. nao reads versions {', '.join(SUPPORTED_VERSIONS)}."
        )
