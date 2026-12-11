"""Unit tests for Starburst database config."""

from unittest.mock import MagicMock, patch

import pytest
from trino.auth import BasicAuthentication

from nao_core.config.databases import StarburstConfig, parse_database_config
from nao_core.config.databases.starburst import _default_port
from nao_core.config.databases.trino import TrinoDatabaseContext
from nao_core.deps import get_required_extras

GALAXY_HOST = "nao.trino.galaxy.starburst.io"


@pytest.fixture
def galaxy_config() -> StarburstConfig:
    config = parse_database_config(
        {
            "type": "starburst",
            "name": "starburst",
            "host": GALAXY_HOST,
            "catalog": "sample",
            "user": "me@example.com/accountadmin",
            "password": "secret",
        }
    )
    assert isinstance(config, StarburstConfig)
    return config


def test_connect_defaults_to_https_on_443_with_basic_auth(galaxy_config: StarburstConfig) -> None:
    call_kw = _connect_kwargs(galaxy_config)
    assert call_kw["host"] == GALAXY_HOST
    assert call_kw["port"] == 443
    assert call_kw["http_scheme"] == "https"
    assert call_kw["verify"] is True
    assert call_kw["database"] == "sample"
    assert isinstance(call_kw["auth"], BasicAuthentication)


def test_create_context_reuses_trino_context(galaxy_config: StarburstConfig) -> None:
    assert isinstance(galaxy_config.create_context(MagicMock(), "burstbank", "customer"), TrinoDatabaseContext)


def test_required_extra_is_trino(galaxy_config: StarburstConfig) -> None:
    config = MagicMock(databases=[galaxy_config], llm=None)
    assert "trino" in get_required_extras(config)


@pytest.mark.parametrize(
    ("host", "user", "expects_hint"),
    [
        (GALAXY_HOST, "me@example.com", True),
        (GALAXY_HOST, "me@example.com/accountadmin", False),
        ("starburst.internal", "me", False),
    ],
)
def test_check_connection_hints_at_galaxy_role(
    galaxy_config: StarburstConfig, host: str, user: str, expects_hint: bool
) -> None:
    config = galaxy_config.model_copy(update={"host": host, "user": user})
    with patch("nao_core.config.databases.trino.TrinoConfig.connect", side_effect=Exception("Unauthorized")):
        connected, message = config.check_connection()
    assert not connected
    assert ("email/role" in message) is expects_hint


@pytest.mark.parametrize(
    ("host", "use_https", "expected"),
    [(GALAXY_HOST, True, "443"), ("starburst.internal", True, "8443"), ("starburst.internal", False, "8080")],
)
def test_prompt_default_port_follows_host_and_scheme(host: str, use_https: bool, expected: str) -> None:
    assert _default_port(host, use_https) == expected


def _connect_kwargs(config: StarburstConfig) -> dict:
    mock_connect = MagicMock()
    with (
        patch("nao_core.deps.require_database_backend"),
        patch("ibis.trino.connect", mock_connect),
    ):
        config.connect()
    mock_connect.assert_called_once()
    return dict(mock_connect.call_args.kwargs)
