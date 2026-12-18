import ipaddress
import json
import re
import socket

from nao_core.cloud import is_nao_cloud
from nao_core.config.databases import parse_database_config
from pydantic import ValidationError

BIGQUERY_TOKEN_URI = "https://oauth2.googleapis.com/token"

ALLOWED_SSH_TUNNEL_FIELDS = {
    "ssh_host",
    "ssh_port",
    "ssh_username",
    "ssh_private_key",
    "ssh_private_key_passphrase",
    "ssh_host_key",
}

ALLOWED_FIELDS = {
    "athena": {
        "region_name",
        "s3_staging_dir",
        "work_group",
        "schema_name",
        "aws_access_key_id",
        "aws_secret_access_key",
        "aws_session_token",
    },
    "bigquery": {"project_id", "dataset_id", "credentials_json", "location"},
    "clickhouse": {
        "host",
        "port",
        "user",
        "database",
        "password",
        "protocol",
        "secure",
    },
    "databricks": {
        "schema_name",
        "server_hostname",
        "http_path",
        "access_token",
        "catalog",
    },
    "fabric": {
        "host",
        "port",
        "database",
        "client_id",
        "client_secret",
        "auth_mode",
        "tenant_id",
    },
    "motherduck": {"database", "token"},
    "mssql": {
        "host",
        "port",
        "user",
        "database",
        "password",
        "schema_name",
        "driver",
        "ssh_tunnel",
    },
    "mysql": {
        "host",
        "port",
        "user",
        "database",
        "password",
        "schema_name",
        "ssh_tunnel",
    },
    "postgres": {
        "host",
        "port",
        "user",
        "database",
        "password",
        "schema_name",
        "ssh_tunnel",
    },
    "oracle": {"host", "port", "user", "password", "service_name", "schema_name"},
    "redshift": {
        "host",
        "port",
        "user",
        "database",
        "password",
        "schema_name",
        "auth_mode",
        "sslmode",
        "ssh_tunnel",
    },
    "snowflake": {
        "database",
        "password",
        "private_key",
        "passphrase",
        "token",
        "schema_name",
        "warehouse",
        "account_id",
        "username",
        "role",
    },
    "starburst": {"host", "port", "user", "catalog", "password", "schema_name"},
    "starrocks": {
        "host",
        "port",
        "user",
        "database",
        "password",
        "schema_name",
        "catalog",
    },
    "trino": {
        "host",
        "port",
        "user",
        "catalog",
        "http_scheme",
        "password",
        "schema_name",
    },
}

REQUIRED_SECRET_FIELDS = {
    "athena": ("aws_access_key_id", "aws_secret_access_key"),
    "bigquery": ("credentials_json",),
    "databricks": ("access_token",),
    "fabric": ("client_id", "client_secret"),
    "motherduck": ("token",),
}

ONE_OF_REQUIRED_SECRET_FIELDS = {
    "snowflake": ("password", "private_key", "token"),
}

PINNED_FIELDS = {
    "fabric": {"auth_mode": "azure_service_principal"},
    "redshift": {"auth_mode": "password"},
}

ODBC_DRIVER_NAME_PATTERN = re.compile(r"[A-Za-z0-9 ._-]+")


class NotionContextValidationError(Exception):
    pass


class ConfluenceContextValidationError(Exception):
    pass


AUTH_FIELDS = {
    "athena": ["aws_access_key_id", "aws_secret_access_key", "aws_session_token"],
    "bigquery": ["credentials_json"],
    "clickhouse": ["user", "password"],
    "databricks": ["access_token"],
    "fabric": ["client_id", "client_secret", "tenant_id"],
    "motherduck": ["token"],
    "mssql": ["user", "password"],
    "mysql": ["user", "password"],
    "oracle": ["user", "password"],
    "postgres": ["user", "password"],
    "redshift": ["user", "password"],
    "snowflake": ["username", "password", "private_key", "passphrase", "token"],
    "starburst": ["user", "password"],
    "starrocks": ["user", "password"],
    "trino": ["user", "password"],
}

ENDPOINT_FIELDS = {
    "athena": ["region_name", "s3_staging_dir"],
    "bigquery": ["project_id", "location"],
    "clickhouse": ["host", "port", "protocol"],
    "databricks": ["server_hostname", "http_path"],
    "fabric": ["host", "port"],
    "motherduck": ["database"],
    "mssql": ["host", "port"],
    "mysql": ["host", "port"],
    "oracle": ["host", "port", "service_name"],
    "postgres": ["host", "port"],
    "redshift": ["host", "port"],
    "snowflake": ["account_id"],
    "starburst": ["host", "port"],
    "starrocks": ["host", "port"],
    "trino": ["host", "port", "http_scheme"],
}


def sanitize_warehouse_credentials(
    provider: str,
    credentials: dict[str, object],
) -> dict[str, object]:
    if provider not in ALLOWED_FIELDS:
        raise ValueError(f"Unsupported warehouse provider: {provider}")

    issues = [
        {"type": "extra_forbidden", "loc": (field,), "input": None}
        for field in sorted(credentials.keys() - ALLOWED_FIELDS[provider])
    ]

    ssh_tunnel = credentials.get("ssh_tunnel")
    if (
        provider in ("redshift", "postgres", "mysql", "mssql")
        and ssh_tunnel is not None
    ):
        if not isinstance(ssh_tunnel, dict):
            issues.append(
                {
                    "type": "dict_type",
                    "loc": ("ssh_tunnel",),
                    "input": None,
                }
            )
        else:
            issues += [
                {
                    "type": "extra_forbidden",
                    "loc": ("ssh_tunnel", field),
                    "input": None,
                }
                for field in sorted(ssh_tunnel.keys() - ALLOWED_SSH_TUNNEL_FIELDS)
            ]
            if not ssh_tunnel.get("ssh_host_key"):
                issues.append(
                    {
                        "type": "missing",
                        "loc": ("ssh_tunnel", "ssh_host_key"),
                        "input": None,
                    }
                )

    issues += [
        {"type": "missing", "loc": (field,), "input": None}
        for field in REQUIRED_SECRET_FIELDS.get(provider, ())
        if not credentials.get(field)
    ]
    one_of_secret_fields = ONE_OF_REQUIRED_SECRET_FIELDS.get(provider, ())
    if one_of_secret_fields and not any(
        credentials.get(field) for field in one_of_secret_fields
    ):
        issues += [
            {"type": "missing", "loc": (field,), "input": None}
            for field in one_of_secret_fields
        ]
    driver = credentials.get("driver")
    if driver is not None and not (
        isinstance(driver, str) and ODBC_DRIVER_NAME_PATTERN.fullmatch(driver)
    ):
        issues.append(
            {
                "type": "value_error",
                "loc": ("driver",),
                "input": None,
                "ctx": {"error": ValueError("Invalid ODBC driver name")},
            }
        )
    if issues:
        raise ValidationError.from_exception_data("WarehouseCredentials", issues)

    return {
        **credentials,
        **PINNED_FIELDS.get(provider, {}),
        **derive_authentication_fields(provider, credentials),
    }


def derive_authentication_fields(
    provider: str,
    credentials: dict[str, object],
) -> dict[str, object]:
    """The authenticator is derived server-side so clients cannot pick interactive flows like SSO."""
    if provider == "snowflake" and credentials.get("token"):
        return {"authenticator": "programmatic_access_token"}
    return {}


def validate_warehouse_credentials(
    provider: str,
    credentials: dict[str, object],
) -> list[dict[str, object]]:
    sanitized_credentials = sanitize_warehouse_credentials(provider, credentials)
    config = parse_database_config(
        {
            **sanitized_credentials,
            "type": provider,
            "name": provider,
        }
    )
    _assert_safe_warehouse_endpoints(provider, sanitized_credentials)
    connection = config.connect()
    try:
        schemas = []
        for schema in config.get_schemas(connection):
            try:
                tables = connection.list_tables(database=schema)
            except Exception:
                continue

            schemas.append(
                {
                    "schema": str(schema),
                    "tables": sorted(map(str, tables), key=str.casefold),
                }
            )
        return sorted(schemas, key=lambda item: str(item["schema"]).casefold())
    finally:
        connection.disconnect()


def _assert_safe_warehouse_endpoints(
    provider: str, credentials: dict[str, object]
) -> None:
    if not is_nao_cloud():
        return

    if provider == "bigquery":
        credentials_json = credentials.get("credentials_json")
        if isinstance(credentials_json, str):
            credentials_json = json.loads(credentials_json)
        if (
            not isinstance(credentials_json, dict)
            or credentials_json.get("token_uri") != BIGQUERY_TOKEN_URI
        ):
            raise ValueError(
                f"BigQuery credentials_json.token_uri must be {BIGQUERY_TOKEN_URI!r}"
            )

    ssh_tunnel = credentials.get("ssh_tunnel")
    if isinstance(ssh_tunnel, dict):
        _assert_public_host(ssh_tunnel.get("ssh_host"), "SSH bastion")
        return

    for field in ("host", "server_hostname"):
        host = credentials.get(field)
        if host is not None:
            _assert_public_host(host, "warehouse")


def _assert_public_host(host: object, destination: str) -> None:
    if not isinstance(host, str):
        raise ValueError(f"The {destination} host is invalid")
    try:
        results = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as error:
        raise ValueError(f"Cannot resolve the {destination} host {host!r}") from error

    addresses = {str(result[4][0]).split("%")[0] for result in results}
    if not addresses or any(_is_internal_address(address) for address in addresses):
        raise ValueError(
            f"nao Cloud cannot connect to the {destination} host {host!r}: use a public address"
        )


def _is_internal_address(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    if isinstance(ip, ipaddress.IPv6Address) and ip.sixtofour:
        ip = ip.sixtofour
    return not ip.is_global or ip.is_multicast or ip.is_reserved


def validate_notion_context(
    api_key: str,
    pages: list[str],
) -> list[dict[str, str]]:
    from nao_core.commands.sync.providers.notion.database import join_rich_text
    from nao_core.commands.sync.providers.notion.provider import (
        create_client,
        extract_notion_id,
        extract_page_title,
        retrieve_page,
    )
    from notion_client.errors import APIResponseError

    client = create_client(api_key)
    validated_pages = []
    for reference in pages:
        try:
            object_id = extract_notion_id(reference)
        except ValueError as error:
            raise NotionContextValidationError(
                "One entry does not contain a valid Notion page or database ID."
            ) from error

        try:
            page = retrieve_page(client, object_id)
            if page is None:
                database = client.databases.retrieve(database_id=object_id)
                title = join_rich_text(database.get("title", [])) or object_id
            else:
                title = extract_page_title(page, object_id)
        except APIResponseError as error:
            if error.status == 401:
                message = "Notion rejected the integration token."
            elif error.status == 404:
                message = (
                    "Notion could not access one of the selected items. "
                    "Add the integration from the page's Connections menu."
                )
            elif error.status == 429:
                message = (
                    "Notion is rate limiting requests. Wait a moment and try again."
                )
            else:
                message = f"Notion rejected one of the selected items ({error.code})."
            raise NotionContextValidationError(message) from error

        validated_pages.append({"url": reference, "title": title})
    return validated_pages


def validate_confluence_context(
    base_url: str,
    email: str,
    api_token: str,
    pages: list[str],
) -> list[dict[str, str]]:
    import httpx

    from nao_core.commands.sync.providers.confluence.client import (
        ConfluenceClient,
        extract_page_id,
    )
    from nao_core.config.confluence import ConfluenceConfig

    try:
        config = ConfluenceConfig(
            base_url=base_url,
            deployment="cloud",
            email=email,
            api_token=api_token,
            pages=pages,
        )
        with ConfluenceClient(config) as client:
            return [
                {
                    "url": reference,
                    "title": client.get_page(extract_page_id(reference)).title,
                }
                for reference in pages
            ]
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        if status == 401:
            message = "Confluence rejected the email or API token."
        elif status == 403:
            message = "The Confluence account does not have access to one of the selected pages."
        elif status == 404:
            message = "Confluence could not find one of the selected pages."
        elif status == 429:
            message = (
                "Confluence is rate limiting requests. Wait a moment and try again."
            )
        else:
            message = f"Confluence rejected one of the selected pages (HTTP {status})."
        raise ConfluenceContextValidationError(message) from error
    except ValidationError as error:
        raise ConfluenceContextValidationError(
            "The Confluence site URL, account email, or page list is invalid."
        ) from error
    except ValueError as error:
        raise ConfluenceContextValidationError(str(error)) from error


def infer_warehouse_error_fields(
    provider: str,
    error: Exception,
    credentials: dict[str, object] | None = None,
) -> list[str]:
    message = str(error).lower()

    if provider == "postgres" and "role" in message and "does not exist" in message:
        return ["user"]
    if provider == "snowflake" and "role" in message and any(
        phrase in message for phrase in ("does not exist", "not authorized")
    ):
        return ["role"]
    if "dataset" in message:
        return ["dataset_id"]
    if "schema" in message:
        return ["schema_name"]
    if "catalog" in message:
        return ["catalog"]
    if "database" in message and any(
        phrase in message for phrase in ("does not exist", "not found", "unknown")
    ):
        return ["database"]
    if any(
        phrase in message
        for phrase in (
            "authentication",
            "access denied",
            "invalid credential",
            "invalid_grant",
            "login failed",
            "password",
            "unauthorized",
            "forbidden",
            "401",
            "403",
            "token",
            "private key",
            "could not deserialize key data",
        )
    ):
        return get_auth_fields(provider, credentials)
    if any(
        phrase in message
        for phrase in (
            "connection refused",
            "could not connect",
            "name or service not known",
            "network",
            "no route to host",
            "timed out",
            "timeout",
            "unknown host",
        )
    ):
        return ENDPOINT_FIELDS.get(provider, [])

    return []


def get_auth_fields(
    provider: str,
    credentials: dict[str, object] | None,
) -> list[str]:
    """Only blame the authentication fields the user actually filled in."""
    fields = AUTH_FIELDS.get(provider, [])
    if credentials is None:
        return fields
    return [
        field
        for field in fields
        if field in ("user", "username") or credentials.get(field)
    ]


def prepare_warehouse_config(
    provider: str,
    credentials: dict[str, object],
) -> tuple[dict[str, object], dict[str, str]]:
    config = parse_database_config(
        {
            **sanitize_warehouse_credentials(provider, credentials),
            "type": provider,
            "name": provider,
        }
    )

    database_config = {
        "type": provider,
        "name": provider,
    }
    env_vars: dict[str, str] = {}
    values = config.model_dump(include=config.model_fields_set, mode="json")

    for field_name in sorted(config.model_fields_set - {"type", "name"}):
        value = values[field_name]
        if value is None:
            continue

        database_config[field_name] = replace_with_env_references(
            value,
            [provider, field_name],
            env_vars,
        )

    return database_config, env_vars


def replace_with_env_references(
    value: object,
    path: list[str],
    env_vars: dict[str, str],
) -> object:
    if isinstance(value, dict):
        return {
            str(key): replace_with_env_references(
                nested_value,
                [*path, str(key)],
                env_vars,
            )
            for key, nested_value in value.items()
        }

    if isinstance(value, list):
        return [
            replace_with_env_references(
                nested_value,
                [*path, str(index)],
                env_vars,
            )
            for index, nested_value in enumerate(value)
        ]

    if value is None:
        return None

    env_name = "NAO_ONBOARDING_" + "_".join(
        part.upper().replace("-", "_") for part in path
    )
    if env_name in env_vars:
        raise ValueError(f"Conflicting onboarding environment variable: {env_name}")
    env_vars[env_name] = json.dumps(value)

    return f"${{{{ env('{env_name}') }}}}"
