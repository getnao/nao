"""Validation tests for the Confluence configuration model."""

from typing import Any

import pytest
from pydantic import ValidationError

from nao_core.config.confluence import ConfluenceConfig


def test_cloud_config_requires_email_and_token():
    with pytest.raises(ValidationError):
        ConfluenceConfig(base_url="https://acme.atlassian.net/wiki", deployment="cloud", pages=["100"])


def test_cloud_config_is_valid_with_email_and_token():
    config = _cloud_config(spaces=["ENG"])
    assert config.deployment == "cloud"


def test_server_config_accepts_a_personal_access_token():
    config = _server_config(personal_access_token="pat")
    assert config.personal_access_token == "pat"


def test_server_config_accepts_username_and_password():
    config = _server_config(username="user", password="pass")
    assert config.username == "user"


def test_server_config_requires_some_credential():
    with pytest.raises(ValidationError):
        _server_config()


def test_config_requires_some_content_selector():
    with pytest.raises(ValidationError):
        _cloud_config()


def test_config_accepts_page_trees_or_labels_alone():
    trees = _cloud_config(page_trees=["164100"])
    labels = _cloud_config(labels=["DATA:glossary"])
    assert trees.page_trees == ["164100"]
    assert labels.labels == ["DATA:glossary"]


@pytest.mark.parametrize("base_url", ["", "   ", "acme.atlassian.net/wiki", "ftp://acme.atlassian.net"])
def test_config_rejects_a_non_absolute_http_base_url(base_url):
    with pytest.raises(ValidationError):
        _cloud_config(base_url=base_url, spaces=["ENG"])


@pytest.mark.parametrize("selectors", [{"pages": ["100", ""]}, {"spaces": ["  "]}, {"labels": ["ENG:glossary", ""]}])
def test_config_rejects_blank_selector_entries(selectors):
    with pytest.raises(ValidationError):
        _cloud_config(**selectors)


def _cloud_config(**overrides: Any) -> ConfluenceConfig:
    fields: dict[str, Any] = {
        "base_url": "https://acme.atlassian.net/wiki",
        "deployment": "cloud",
        "email": "me@acme.com",
        "api_token": "secret",
        **overrides,
    }
    return ConfluenceConfig(**fields)


def _server_config(**credentials: Any) -> ConfluenceConfig:
    return ConfluenceConfig(base_url="https://confluence.acme.com", deployment="server", pages=["100"], **credentials)
