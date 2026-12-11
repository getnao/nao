"""Integration tests for the database sync pipeline against a live Starburst cluster.

Connection is configured via environment variables:
    STARBURST_HOST, STARBURST_PORT (default 443), STARBURST_HTTP_SCHEME (default https),
    STARBURST_CATALOG (must be writable), STARBURST_USER (Galaxy: `email/role`),
    STARBURST_PASSWORD (optional for an unsecured cluster, such as the
    `starburstdata/starburst-enterprise` Docker image with its `memory` catalog).

The test suite is skipped entirely when STARBURST_HOST is not set.
"""

import os
import uuid
from typing import cast

import pytest
from ibis.backends.trino import Backend as TrinoBackend

from nao_core.config.databases.starburst import StarburstConfig

from .base import BaseSyncIntegrationTests, SyncTestSpec, dml_statements

STARBURST_HOST = os.environ.get("STARBURST_HOST")

pytestmark = pytest.mark.skipif(
    STARBURST_HOST is None, reason="STARBURST_HOST not set - skipping Starburst integration tests"
)


def _starburst_config(schema_name: str | None = None) -> StarburstConfig:
    return StarburstConfig(
        name="test-starburst",
        host=os.environ["STARBURST_HOST"],
        port=int(os.environ.get("STARBURST_PORT", "443")),
        catalog=os.environ["STARBURST_CATALOG"],
        user=os.environ["STARBURST_USER"],
        password=os.environ.get("STARBURST_PASSWORD"),
        http_scheme="http" if os.environ.get("STARBURST_HTTP_SCHEME") == "http" else "https",
        schema_name=schema_name,
    )


@pytest.fixture(scope="module")
def temp_schemas():
    """Create temporary schemas/tables and clean up after tests."""
    public_schema = f"nao_it_public_{uuid.uuid4().hex[:8]}"
    another_schema = f"nao_it_another_{uuid.uuid4().hex[:8]}"
    conn = cast(TrinoBackend, _starburst_config().connect())

    try:
        for statement in dml_statements("trino.sql", public_schema=public_schema, another_schema=another_schema):
            conn.raw_sql(statement)

        yield {"public": public_schema, "another": another_schema}

    finally:
        for schema in (public_schema, another_schema):
            try:
                conn.raw_sql(f"DROP SCHEMA IF EXISTS {schema} CASCADE")
            except Exception:
                pass
        conn.disconnect()


@pytest.fixture(scope="module")
def db_config(temp_schemas):
    return _starburst_config(schema_name=temp_schemas["public"])


@pytest.fixture(scope="module")
def spec(temp_schemas):
    return SyncTestSpec(
        db_type="starburst",
        primary_schema=temp_schemas["public"],
        users_column_assertions=(
            "# users",
            f"**Dataset:** `{temp_schemas['public']}`",
            "## Columns (4)",
            "- id",
            "- name",
            "- email",
            "- active",
        ),
        orders_column_assertions=(
            "# orders",
            f"**Dataset:** `{temp_schemas['public']}`",
            "## Columns (3)",
            "- id",
            "- user_id",
            "- amount",
        ),
        sort_rows=True,
        schema_field="schema_name",
        another_schema=temp_schemas["another"],
        another_table="whatever",
    )


class TestStarburstSyncIntegration(BaseSyncIntegrationTests):
    """Verify the sync pipeline produces correct output against a live Starburst cluster."""
