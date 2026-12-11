import importlib
import json
import socket
from unittest.mock import MagicMock, Mock

import pytest
import yaml
from fastapi.testclient import TestClient
from main import app
from nao_core.config import NaoConfig
from pydantic import ValidationError
from warehouse_provisioning import (
    ConfluenceContextValidationError,
    NotionContextValidationError,
    infer_warehouse_error_fields,
    prepare_warehouse_config,
    validate_confluence_context,
    validate_notion_context,
    validate_warehouse_credentials,
)

INTERNAL_SECRET = "test-internal-secret-at-least-20-characters"
INTERNAL_HEADERS = {"X-Nao-Internal-Secret": INTERNAL_SECRET}
POSTGRES_REQUEST = {
    "provider": "postgres",
    "credentials": {
        "host": "localhost",
        "port": 5433,
        "database": "analytics",
        "user": "nao",
        "password": "secret",
        "schema_name": "warehouse",
    },
}
BIGQUERY_CREDENTIALS_JSON = {
    "type": "service_account",
    "project_id": "nao-analytics",
    "private_key_id": "key-id",
    "private_key": "-----BEGIN PRIVATE KEY-----\nprivate-key\n-----END PRIVATE KEY-----\n",
    "client_email": "nao@nao-analytics.iam.gserviceaccount.com",
    "token_uri": "https://oauth2.googleapis.com/token",
}
SNOWFLAKE_PRIVATE_KEY = "-----BEGIN ENCRYPTED PRIVATE KEY-----\nprivate-key\n-----END ENCRYPTED PRIVATE KEY-----\n"

SCALAR_WAREHOUSE_CASES = [
    pytest.param(
        "athena",
        {
            "s3_staging_dir": "s3://nao-results",
            "region_name": "us-east-1",
            "aws_access_key_id": "access-key",
            "aws_secret_access_key": "secret-key",
        },
        id="athena",
    ),
    pytest.param(
        "clickhouse",
        {
            "host": "clickhouse.example.com",
            "port": 8443,
            "database": "analytics",
            "user": "nao",
            "password": "secret",
            "secure": True,
        },
        id="clickhouse",
    ),
    pytest.param(
        "databricks",
        {
            "server_hostname": "workspace.databricks.com",
            "http_path": "/sql/1.0/warehouses/example",
            "access_token": "token",
            "catalog": "analytics",
        },
        id="databricks",
    ),
    pytest.param(
        "fabric",
        {
            "host": "warehouse.fabric.microsoft.com",
            "database": "analytics",
            "auth_mode": "azure_service_principal",
            "client_id": "client-id",
            "client_secret": "client-secret",
        },
        id="fabric",
    ),
    pytest.param(
        "motherduck",
        {"database": "analytics", "token": "token"},
        id="motherduck",
    ),
    pytest.param(
        "mssql",
        {
            "host": "mssql.example.com",
            "port": 1433,
            "database": "analytics",
            "user": "nao",
            "password": "secret",
        },
        id="mssql",
    ),
    pytest.param(
        "mysql",
        {
            "host": "mysql.example.com",
            "port": 3306,
            "database": "analytics",
            "user": "nao",
            "password": "secret",
        },
        id="mysql",
    ),
    pytest.param(
        "oracle",
        {
            "host": "oracle.example.com",
            "port": 1521,
            "service_name": "reporting",
            "user": "nao",
            "password": "secret",
        },
        id="oracle",
    ),
    pytest.param(
        "redshift",
        {
            "host": "cluster.redshift.amazonaws.com",
            "database": "analytics",
            "auth_mode": "password",
            "user": "nao",
            "password": "secret",
        },
        id="redshift",
    ),
    pytest.param(
        "snowflake",
        {
            "username": "nao",
            "account_id": "xy12345.us-east-1",
            "database": "analytics",
            "password": "secret",
            "warehouse": "compute_wh",
            "schema_name": "public",
            "role": "ANALYTICS_READER",
        },
        id="snowflake",
    ),
    pytest.param(
        "snowflake",
        {
            "username": "nao",
            "account_id": "xy12345.us-east-1",
            "database": "analytics",
            "private_key": SNOWFLAKE_PRIVATE_KEY,
            "passphrase": "key-passphrase",
        },
        id="snowflake-key-pair",
    ),
    pytest.param(
        "snowflake",
        {
            "username": "nao",
            "account_id": "xy12345.us-east-1",
            "database": "analytics",
            "token": "programmatic-access-token",
        },
        id="snowflake-programmatic-access-token",
    ),
    pytest.param(
        "starburst",
        {
            "host": "nao.trino.galaxy.starburst.io",
            "port": 443,
            "catalog": "sample",
            "user": "nao@example.com/accountadmin",
            "password": "secret",
        },
        id="starburst",
    ),
    pytest.param(
        "starrocks",
        {
            "host": "starrocks.example.com",
            "port": 9030,
            "user": "nao",
            "password": "secret",
            "database": "analytics",
        },
        id="starrocks",
    ),
    pytest.param(
        "trino",
        {
            "host": "trino.example.com",
            "port": 8443,
            "catalog": "analytics",
            "user": "nao",
            "password": "secret",
            "http_scheme": "https",
        },
        id="trino",
    ),
]


@pytest.fixture(autouse=True)
def internal_secret(monkeypatch):
    monkeypatch.setenv("BETTER_AUTH_SECRET", INTERNAL_SECRET)


def test_prepare_postgres_warehouse_config():
    database_config, env_vars = prepare_warehouse_config(
        provider="postgres",
        credentials={
            "host": "localhost",
            "port": 5433,
            "database": "analytics",
            "user": "nao",
            "password": "secret",
            "schema_name": "warehouse",
        },
    )

    assert database_config == {
        "type": "postgres",
        "name": "postgres",
        "database": "${{ env('NAO_ONBOARDING_POSTGRES_DATABASE') }}",
        "host": "${{ env('NAO_ONBOARDING_POSTGRES_HOST') }}",
        "password": "${{ env('NAO_ONBOARDING_POSTGRES_PASSWORD') }}",
        "port": "${{ env('NAO_ONBOARDING_POSTGRES_PORT') }}",
        "schema_name": "${{ env('NAO_ONBOARDING_POSTGRES_SCHEMA_NAME') }}",
        "user": "${{ env('NAO_ONBOARDING_POSTGRES_USER') }}",
    }
    assert env_vars["NAO_ONBOARDING_POSTGRES_PASSWORD"] == json.dumps("secret")
    assert env_vars["NAO_ONBOARDING_POSTGRES_PORT"] == "5433"
    assert "secret" not in json.dumps(database_config)


@pytest.mark.parametrize(
    ("provider", "credentials"),
    [
        (
            "mssql",
            {
                "host": "mssql.internal",
                "database": "analytics",
                "user": "nao",
                "password": "secret",
            },
        ),
        (
            "mysql",
            {
                "host": "mysql.internal",
                "database": "analytics",
                "user": "nao",
                "password": "secret",
            },
        ),
        (
            "postgres",
            {
                "host": "postgres.internal",
                "database": "analytics",
                "user": "nao",
                "password": "secret",
            },
        ),
        (
            "redshift",
            {
                "host": "redshift.internal",
                "database": "analytics",
                "user": "nao",
                "password": "secret",
            },
        ),
    ],
)
def test_prepare_requires_bastion_host_key(provider, credentials):
    credentials["ssh_tunnel"] = {
        "ssh_host": "bastion.example.com",
        "ssh_username": "nao",
        "ssh_private_key": "private-key-contents",
    }

    with pytest.raises(ValidationError) as error:
        prepare_warehouse_config(provider, credentials)

    assert ("ssh_tunnel", "ssh_host_key") in {tuple(issue["loc"]) for issue in error.value.errors()}


def test_prepare_ssh_tunnel_credentials_round_trip(tmp_path):
    private_key = "private-key-contents"
    host_key = "bastion.example.com ssh-ed25519 host-key"
    database_config, env_vars = prepare_warehouse_config(
        provider="postgres",
        credentials={
            "host": "postgres.internal",
            "database": "analytics",
            "user": "nao",
            "password": "secret",
            "ssh_tunnel": {
                "ssh_host": "bastion.example.com",
                "ssh_username": "nao",
                "ssh_private_key": private_key,
                "ssh_host_key": host_key,
            },
        },
    )

    config_file = tmp_path / "nao_config.yaml"
    config_file.write_text(
        yaml.safe_dump(
            {
                "project_name": "Analytics",
                "databases": [database_config],
            },
            sort_keys=False,
        )
    )

    loaded_config = NaoConfig.load(tmp_path, extra_env=env_vars)
    ssh_tunnel = loaded_config.databases[0].ssh_tunnel

    assert ssh_tunnel is not None
    assert ssh_tunnel.ssh_private_key == private_key
    assert ssh_tunnel.ssh_host_key == host_key
    assert private_key not in json.dumps(database_config)
    assert host_key not in json.dumps(database_config)


@pytest.mark.parametrize(
    ("provider", "message", "expected"),
    [
        ("postgres", "connection refused", ["host", "port"]),
        ("postgres", 'FATAL: role "nao" does not exist', ["user"]),
        (
            "snowflake",
            "Role 'ANALYTICS_READER' specified in the connect string does not exist or not authorized",
            ["role"],
        ),
        ("postgres", "unexpected failure", []),
    ],
)
def test_infer_warehouse_error_fields(provider, message, expected):
    assert infer_warehouse_error_fields(provider, ValueError(message)) == expected


def test_validate_warehouse_credentials_returns_sorted_inventory(monkeypatch):
    monkeypatch.delenv("NAO_MODE", raising=False)
    connection = Mock()
    connection.list_tables.side_effect = lambda database: {
        "sales": ["orders", "customers"],
        "public": ["users"],
    }[database]
    config = Mock()
    config.connect.return_value = connection
    config.get_schemas.return_value = ["sales", "public"]
    monkeypatch.setattr("warehouse_provisioning.parse_database_config", lambda _: config)

    result = validate_warehouse_credentials(
        POSTGRES_REQUEST["provider"],
        POSTGRES_REQUEST["credentials"],
    )

    assert result == [
        {"schema": "public", "tables": ["users"]},
        {"schema": "sales", "tables": ["customers", "orders"]},
    ]
    assert connection.list_tables.call_count == 2
    connection.disconnect.assert_called_once_with()


def test_validate_warehouse_credentials_skips_inaccessible_schemas(monkeypatch):
    monkeypatch.delenv("NAO_MODE", raising=False)

    def list_tables(database):
        if database == "restricted":
            raise RuntimeError("table discovery failed")
        return ["users"]

    connection = Mock()
    connection.list_tables.side_effect = list_tables
    config = Mock()
    config.connect.return_value = connection
    config.get_schemas.return_value = ["restricted", "public"]
    monkeypatch.setattr("warehouse_provisioning.parse_database_config", lambda _: config)

    assert validate_warehouse_credentials(
        POSTGRES_REQUEST["provider"],
        POSTGRES_REQUEST["credentials"],
    ) == [{"schema": "public", "tables": ["users"]}]

    connection.disconnect.assert_called_once_with()


def test_cloud_validation_rechecks_public_host_before_connecting(monkeypatch):
    connection = Mock()
    config = Mock()
    config.connect.return_value = connection
    config.get_schemas.return_value = []
    getaddrinfo = Mock(return_value=[(None, None, None, "", ("52.10.20.30", 0))])
    monkeypatch.setenv("NAO_MODE", "cloud")
    monkeypatch.setattr(
        "warehouse_provisioning.parse_database_config", lambda _: config
    )
    monkeypatch.setattr("warehouse_provisioning.socket.getaddrinfo", getaddrinfo)

    assert (
        validate_warehouse_credentials(
            "postgres",
            {**POSTGRES_REQUEST["credentials"], "host": "db.example.com"},
        )
        == []
    )

    getaddrinfo.assert_called_once_with("db.example.com", None, type=socket.SOCK_STREAM)
    config.connect.assert_called_once_with()
    connection.disconnect.assert_called_once_with()


def test_cloud_validation_rejects_rebound_private_host(monkeypatch):
    config = Mock()
    monkeypatch.setenv("NAO_MODE", "cloud")
    monkeypatch.setattr(
        "warehouse_provisioning.parse_database_config", lambda _: config
    )
    monkeypatch.setattr(
        "warehouse_provisioning.socket.getaddrinfo",
        lambda *_args, **_kwargs: [(None, None, None, "", ("169.254.169.254", 0))],
    )

    with pytest.raises(ValueError, match="use a public address"):
        validate_warehouse_credentials(
            "postgres",
            {**POSTGRES_REQUEST["credentials"], "host": "db.example.com"},
        )

    config.connect.assert_not_called()


@pytest.mark.parametrize(
    ("token_uri", "is_allowed"),
    [
        ("https://oauth2.googleapis.com/token", True),
        ("http://10.0.0.8/internal/action", False),
    ],
)
def test_cloud_validation_requires_canonical_bigquery_token_uri(
    monkeypatch, token_uri, is_allowed
):
    connection = Mock()
    config = Mock()
    config.connect.return_value = connection
    config.get_schemas.return_value = []
    monkeypatch.setenv("NAO_MODE", "cloud")
    monkeypatch.setattr(
        "warehouse_provisioning.parse_database_config", lambda _: config
    )

    credentials = {
        "project_id": "nao-analytics",
        "credentials_json": json.dumps(
            {
                **BIGQUERY_CREDENTIALS_JSON,
                "token_uri": token_uri,
            }
        ),
    }
    if is_allowed:
        assert validate_warehouse_credentials("bigquery", credentials) == []
        config.connect.assert_called_once_with()
        connection.disconnect.assert_called_once_with()
        return

    with pytest.raises(ValueError, match="credentials_json.token_uri"):
        validate_warehouse_credentials("bigquery", credentials)

    config.connect.assert_not_called()


def test_validate_notion_context_returns_accessible_pages(monkeypatch):
    notion_provider = importlib.import_module("nao_core.commands.sync.providers.notion.provider")
    client = Mock()
    page_id = "a" * 32
    database_id = "b" * 32
    monkeypatch.setattr(notion_provider, "create_client", lambda api_key: client)
    monkeypatch.setattr(
        notion_provider,
        "retrieve_page",
        Mock(
            side_effect=[
                {
                    "icon": None,
                    "properties": {
                        "Name": {
                            "type": "title",
                            "title": [{"plain_text": "Company context"}],
                        }
                    },
                },
                None,
            ]
        ),
    )
    client.databases.retrieve.return_value = {
        "icon": None,
        "title": [{"plain_text": "Metrics"}],
    }

    assert validate_notion_context(
        "secret",
        [f"https://notion.so/company-{page_id}", database_id],
    ) == [
        {
            "url": f"https://notion.so/company-{page_id}",
            "title": "Company context",
        },
        {"url": database_id, "title": "Metrics"},
    ]
    client.databases.retrieve.assert_called_once_with(database_id=database_id)


def test_validate_confluence_context_returns_accessible_pages(monkeypatch):
    confluence_client = importlib.import_module("nao_core.commands.sync.providers.confluence.client")
    client_class = MagicMock()
    client = client_class.return_value.__enter__.return_value
    client.get_page.side_effect = lambda page_id: Mock(title=f"Page {page_id}")
    monkeypatch.setattr(confluence_client, "ConfluenceClient", client_class)

    assert validate_confluence_context(
        "https://acme.atlassian.net/wiki",
        "person@acme.com",
        "secret",
        ["https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Page", "456"],
    ) == [
        {
            "url": "https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Page",
            "title": "Page 123",
        },
        {"url": "456", "title": "Page 456"},
    ]
    assert [entry.args[0] for entry in client.get_page.call_args_list] == ["123", "456"]


@pytest.mark.parametrize(
    ("credentials", "expected"),
    [
        pytest.param(
            {"username": "nao", "password": "secret"},
            ["username", "password"],
            id="password",
        ),
        pytest.param(
            {
                "username": "nao",
                "private_key": SNOWFLAKE_PRIVATE_KEY,
                "passphrase": "pass",
            },
            ["username", "private_key", "passphrase"],
            id="key-pair",
        ),
        pytest.param(
            {"username": "nao", "token": "programmatic-access-token"},
            ["username", "token"],
            id="programmatic-access-token",
        ),
    ],
)
def test_infer_snowflake_error_fields_from_the_chosen_authentication(credentials, expected):
    error = ValueError("Incorrect username or password was specified.")

    assert infer_warehouse_error_fields("snowflake", error, credentials) == expected


@pytest.mark.parametrize(("provider", "credentials"), SCALAR_WAREHOUSE_CASES)
def test_prepare_scalar_warehouse_config(provider, credentials):
    database_config, env_vars = prepare_warehouse_config(
        provider=provider,
        credentials=credentials,
    )

    assert database_config["type"] == provider
    assert database_config["name"] == provider

    for field_name, value in credentials.items():
        env_name = f"NAO_ONBOARDING_{provider.upper()}_{field_name.upper()}"
        assert database_config[field_name] == f"${{{{ env('{env_name}') }}}}"
        assert env_vars[env_name] == json.dumps(value)


def test_prepare_nested_bigquery_credentials():
    database_config, env_vars = prepare_warehouse_config(
        provider="bigquery",
        credentials={
            "project_id": "nao-analytics",
            "credentials_json": BIGQUERY_CREDENTIALS_JSON,
        },
    )

    credentials_config = database_config["credentials_json"]
    assert isinstance(credentials_config, dict)

    for field_name, value in BIGQUERY_CREDENTIALS_JSON.items():
        env_name = "NAO_ONBOARDING_BIGQUERY_CREDENTIALS_JSON_" + field_name.upper()
        assert credentials_config[field_name] == f"${{{{ env('{env_name}') }}}}"
        assert env_vars[env_name] == json.dumps(value)

    assert BIGQUERY_CREDENTIALS_JSON["private_key"] not in json.dumps(database_config)


def test_prepare_nested_bigquery_credentials_round_trip(tmp_path):
    database_config, env_vars = prepare_warehouse_config(
        provider="bigquery",
        credentials={
            "project_id": "nao-analytics",
            "credentials_json": BIGQUERY_CREDENTIALS_JSON,
        },
    )
    config_file = tmp_path / "nao_config.yaml"
    config_file.write_text(
        yaml.safe_dump(
            {
                "project_name": "Analytics",
                "databases": [database_config],
            },
            sort_keys=False,
        )
    )

    loaded_config = NaoConfig.load(tmp_path, extra_env=env_vars)

    assert loaded_config.databases[0].credentials_json == BIGQUERY_CREDENTIALS_JSON


@pytest.mark.parametrize(
    ("provider", "credentials", "expected_fields"),
    [
        pytest.param(
            "bigquery",
            {"project_id": "nao-analytics"},
            ["credentials_json"],
            id="bigquery-ambient-credentials",
        ),
        pytest.param(
            "bigquery",
            {"project_id": "nao-analytics", "credentials_path": "/etc/key.json"},
            ["credentials_json", "credentials_path"],
            id="bigquery-server-file",
        ),
        pytest.param(
            "athena",
            {
                "region_name": "us-east-1",
                "s3_staging_dir": "s3://nao-results",
                "profile_name": "default",
            },
            ["aws_access_key_id", "aws_secret_access_key", "profile_name"],
            id="athena-server-profile",
        ),
        pytest.param(
            "motherduck",
            {"database": "analytics"},
            ["token"],
            id="motherduck-env-token",
        ),
        pytest.param(
            "redshift",
            {
                "host": "cluster.redshift.amazonaws.com",
                "database": "analytics",
                "user": "nao",
                "password": "secret",
                "ssh_tunnel": {
                    "ssh_private_key_path": "/root/.ssh/id_rsa",
                    "ssh_host_key": "bastion.example.com ssh-ed25519 host-key",
                },
            },
            ["ssh_tunnel"],
            id="redshift-server-ssh-key",
        ),
        pytest.param(
            "snowflake",
            {"username": "nao", "account_id": "xy12345.us-east-1"},
            ["password", "private_key", "token"],
            id="snowflake-missing-authentication",
        ),
        pytest.param(
            "snowflake",
            {
                "username": "nao",
                "account_id": "xy12345.us-east-1",
                "private_key_path": "/root/.ssh/rsa_key.p8",
            },
            ["password", "private_key", "private_key_path", "token"],
            id="snowflake-server-private-key-file",
        ),
        pytest.param(
            "snowflake",
            {
                "username": "nao",
                "account_id": "xy12345.us-east-1",
                "authenticator": "externalbrowser",
                "password": "secret",
            },
            ["authenticator"],
            id="snowflake-client-authenticator",
        ),
        pytest.param(
            "mssql",
            {
                "host": "mssql.example.com",
                "user": "nao",
                "password": "secret",
                "driver": "/tmp/evil.so",
            },
            ["driver"],
            id="mssql-driver-path",
        ),
    ],
)
def test_prepare_rejects_server_side_credentials(provider, credentials, expected_fields):
    with pytest.raises(ValidationError) as error:
        prepare_warehouse_config(provider=provider, credentials=credentials)

    assert sorted(issue["loc"][0] for issue in error.value.errors()) == expected_fields


def test_prepare_pins_server_independent_auth_mode():
    database_config, env_vars = prepare_warehouse_config(
        provider="redshift",
        credentials={
            "host": "cluster.redshift.amazonaws.com",
            "database": "analytics",
            "auth_mode": "iam",
            "user": "nao",
            "password": "secret",
        },
    )

    assert env_vars["NAO_ONBOARDING_REDSHIFT_AUTH_MODE"] == json.dumps("password")
    assert "auth_mode" in database_config


def test_prepare_snowflake_programmatic_access_token_sets_authenticator():
    database_config, env_vars = prepare_warehouse_config(
        provider="snowflake",
        credentials={
            "username": "nao",
            "account_id": "xy12345.us-east-1",
            "database": "analytics",
            "token": "programmatic-access-token",
        },
    )

    assert database_config["authenticator"] == "${{ env('NAO_ONBOARDING_SNOWFLAKE_AUTHENTICATOR') }}"
    assert env_vars["NAO_ONBOARDING_SNOWFLAKE_AUTHENTICATOR"] == json.dumps("programmatic_access_token")
    assert "programmatic-access-token" not in json.dumps(database_config)


def test_prepare_snowflake_private_key_round_trip(tmp_path):
    database_config, env_vars = prepare_warehouse_config(
        provider="snowflake",
        credentials={
            "username": "nao",
            "account_id": "xy12345.us-east-1",
            "database": "analytics",
            "private_key": SNOWFLAKE_PRIVATE_KEY,
        },
    )
    config_file = tmp_path / "nao_config.yaml"
    config_file.write_text(
        yaml.safe_dump(
            {"project_name": "Analytics", "databases": [database_config]},
            sort_keys=False,
        )
    )

    loaded_config = NaoConfig.load(tmp_path, extra_env=env_vars)

    assert loaded_config.databases[0].private_key == SNOWFLAKE_PRIVATE_KEY
    assert loaded_config.databases[0].authenticator is None


def test_validate_warehouse_endpoint_rejects_ambient_credentials():
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/warehouse/validate",
        json={"provider": "bigquery", "credentials": {"project_id": "nao-analytics"}},
    )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {
            "code": "invalid_warehouse_credentials",
            "fields": ["credentials_json"],
        }
    }


def test_prepare_postgres_warehouse_config_rejects_invalid_credentials():
    with pytest.raises(ValidationError):
        prepare_warehouse_config(
            provider="postgres",
            credentials={
                "database": "analytics",
                "user": "nao",
                "password": "secret",
            },
        )


def test_prepare_warehouse_endpoint_requires_internal_secret():
    response = TestClient(app).post("/warehouse/prepare", json=POSTGRES_REQUEST)

    assert response.status_code == 401


def test_validate_warehouse_endpoint_accepts_working_credentials(monkeypatch):
    monkeypatch.setattr(
        "main.validate_warehouse_credentials",
        lambda provider, credentials: [{"schema": "public", "tables": ["customers", "orders"]}],
    )

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/warehouse/validate",
        json=POSTGRES_REQUEST,
    )

    assert response.status_code == 200
    assert response.json() == {
        "valid": True,
        "schemas": [{"schema": "public", "tables": ["customers", "orders"]}],
    }


def test_validate_warehouse_endpoint_rejects_invalid_credentials(monkeypatch):
    def reject_credentials(provider, credentials):
        raise ValueError("password authentication failed")

    monkeypatch.setattr("main.validate_warehouse_credentials", reject_credentials)

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/warehouse/validate",
        json=POSTGRES_REQUEST,
    )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {
            "code": "warehouse_connection_failed",
            "fields": ["user", "password"],
        }
    }


def test_validate_notion_endpoint_returns_accessible_pages(monkeypatch):
    monkeypatch.setattr(
        "main.validate_notion_context",
        lambda api_key, pages: [{"url": pages[0], "title": "Company context"}],
    )

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/context/notion/validate",
        json={"api_key": "secret", "pages": ["https://notion.so/page"]},
    )

    assert response.status_code == 200
    assert response.json() == {
        "valid": True,
        "pages": [{"url": "https://notion.so/page", "title": "Company context"}],
    }


def test_validate_notion_endpoint_returns_actionable_error(monkeypatch):
    monkeypatch.setattr(
        "main.validate_notion_context",
        Mock(side_effect=NotionContextValidationError("Notion rejected the integration token.")),
    )

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/context/notion/validate",
        json={"api_key": "wrong", "pages": ["https://notion.so/page"]},
    )

    assert response.status_code == 422
    assert response.json() == {"detail": "Notion rejected the integration token."}


def test_validate_confluence_endpoint_returns_accessible_pages(monkeypatch):
    monkeypatch.setattr(
        "main.validate_confluence_context",
        lambda base_url, email, api_token, pages: [{"url": pages[0], "title": "Company handbook"}],
    )

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/context/confluence/validate",
        json={
            "base_url": "https://acme.atlassian.net/wiki",
            "email": "person@acme.com",
            "api_token": "secret",
            "pages": ["123"],
        },
    )

    assert response.status_code == 200
    assert response.json() == {
        "valid": True,
        "pages": [{"url": "123", "title": "Company handbook"}],
    }


def test_validate_confluence_endpoint_returns_actionable_error(monkeypatch):
    monkeypatch.setattr(
        "main.validate_confluence_context",
        Mock(side_effect=ConfluenceContextValidationError("Confluence rejected the email or API token.")),
    )

    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/context/confluence/validate",
        json={
            "base_url": "https://acme.atlassian.net/wiki",
            "email": "person@acme.com",
            "api_token": "wrong",
            "pages": ["123"],
        },
    )

    assert response.status_code == 422
    assert response.json() == {"detail": "Confluence rejected the email or API token."}


def test_prepare_warehouse_endpoint_returns_postgres_config():
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/warehouse/prepare",
        json=POSTGRES_REQUEST,
    )

    assert response.status_code == 200
    body = response.json()
    assert body["database_config"]["type"] == "postgres"
    assert body["database_config"]["host"] == "${{ env('NAO_ONBOARDING_POSTGRES_HOST') }}"
    assert body["env_vars"]["NAO_ONBOARDING_POSTGRES_PASSWORD"] == json.dumps("secret")
    assert "secret" not in json.dumps(body["database_config"])


def test_prepare_warehouse_endpoint_redacts_invalid_credentials():
    password = "must-not-leak"
    response = TestClient(app, headers=INTERNAL_HEADERS).post(
        "/warehouse/prepare",
        json={
            "provider": "postgres",
            "credentials": {
                "database": "analytics",
                "user": "nao",
                "password": password,
            },
        },
    )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {
            "code": "invalid_warehouse_credentials",
            "fields": ["host"],
        }
    }
    assert password not in response.text
