import re
from typing import Literal

import duckdb
import pytest
import sqlglot
from sqlglot import exp

from nao_core.config.databases.row_security_guard import (
    RowSecurityGuardError,
    RowSecurityPolicy,
    enforce_row_security,
    validate_row_security_predicate,
)

ORDERS = ("main", "orders")
USERS_IN_EU_POLICY: dict[tuple[str, str], RowSecurityPolicy] = {
    ("main", "users"): {"access": "predicate", "constraint_columns": ["region"], "predicate": "region = 'eu'"}
}


class FakeConnection:
    def __init__(self):
        self.schemas = {"main": ["orders", "users"]}
        self.disconnected = False

    def list_tables(self, database: str) -> list[str]:
        return self.schemas[database]

    def disconnect(self) -> None:
        self.disconnected = True


class FakeDatabaseConfig:
    type = "duckdb"

    def __init__(self):
        self.connection = FakeConnection()

    def connect(self) -> FakeConnection:
        return self.connection

    def get_database_name(self) -> str:
        return "local"

    def get_catalog_names(self) -> list[str]:
        return [self.get_database_name()]

    def get_schemas(self, conn: FakeConnection) -> list[str]:
        return list(conn.schemas)


def test_injects_predicate_with_table_alias():
    sql = secure("SELECT o.id FROM orders AS o WHERE o.active = TRUE", policy())

    assert "o.active = TRUE AND o.tenant_id = 7" in sql


def test_filters_each_sensitive_table_in_join():
    policies = {**policy(), ("main", "users"): predicate_policy(["region"], "region IN ('eu', 'us')")}

    sql = secure("SELECT * FROM orders o JOIN users u ON o.user_id = u.id", policies)

    assert "o.tenant_id = 7" in sql
    assert "u.region IN ('eu', 'us')" in sql


def test_preserves_left_join_rows_by_filtering_the_nullable_side_in_on():
    sql = secure(
        "SELECT * FROM orders o LEFT JOIN users u ON o.user_id = u.id WHERE o.active = TRUE",
        USERS_IN_EU_POLICY,
    )

    assert "LEFT JOIN users AS u ON o.user_id = u.id AND u.region = 'eu'" in sql
    assert "WHERE o.active = TRUE" in sql


def test_preserves_outer_join_using_by_prefiltering_the_nullable_side():
    left_sql = secure(
        "SELECT o.id, u.region FROM orders o LEFT JOIN users u USING (user_id) ORDER BY o.id",
        USERS_IN_EU_POLICY,
    )
    right_sql = secure(
        "SELECT o.id, u.region FROM orders o RIGHT JOIN users u USING (user_id) ORDER BY u.user_id",
        policy(),
    )

    assert "LEFT JOIN (SELECT * FROM users AS u WHERE u.region = 'eu') AS u USING (user_id)" in left_sql
    assert (
        "FROM (SELECT * FROM orders AS o WHERE o.tenant_id = 7) AS o RIGHT JOIN users AS u USING (user_id)" in right_sql
    )
    with duckdb.connect() as conn:
        conn.execute("CREATE TABLE orders (id INTEGER, user_id INTEGER, tenant_id INTEGER)")
        conn.execute("INSERT INTO orders VALUES (1, 10, 8), (2, 20, 7)")
        conn.execute("CREATE TABLE users (user_id INTEGER, region VARCHAR)")
        conn.execute("INSERT INTO users VALUES (10, 'us'), (20, 'eu')")
        assert conn.execute(left_sql).fetchall() == [(1, None), (2, "eu")]
        assert conn.execute(right_sql).fetchall() == [(None, "us"), (2, "eu")]


def test_preserves_right_join_rows_by_filtering_the_nullable_side_in_on():
    sql = secure("SELECT * FROM orders o RIGHT JOIN users u ON o.user_id = u.id", policy())

    assert "RIGHT JOIN users AS u ON o.user_id = u.id AND o.tenant_id = 7" in sql
    assert "WHERE o.tenant_id" not in sql


def test_preserves_full_join_rows_by_prefiltering_each_protected_source():
    sql = secure(
        'SELECT * FROM main.orders AS "Order Source" FULL OUTER JOIN main.users AS "User Source" '
        'ON "Order Source".user_id = "User Source".id',
        {**policy(), **USERS_IN_EU_POLICY},
    )

    assert '(SELECT * FROM main.orders AS "Order Source" WHERE "Order Source".tenant_id = 7) AS "Order Source"' in sql
    assert '(SELECT * FROM main.users AS "User Source" WHERE "User Source".region = \'eu\') AS "User Source"' in sql


def test_rejects_functions_reading_data_named_by_a_string_without_table_permissions():
    sql = "SELECT query_to_xml('SELECT * FROM main.users', true, false, '')"

    with pytest.raises(RowSecurityGuardError, match="reads data that cannot be validated"):
        enforce_row_security(sql, FakeDatabaseConfig(), USERS_IN_EU_POLICY)


def test_rejects_qualified_full_join_table_without_explicit_alias():
    with pytest.raises(RowSecurityGuardError, match="require an explicit alias"):
        secure("SELECT * FROM main.orders FULL OUTER JOIN users ON main.orders.user_id = users.id", policy())


def test_filters_nested_query_and_cte_base_table():
    sql = secure("WITH scoped AS (SELECT * FROM orders o) SELECT * FROM scoped", policy())

    assert "WHERE o.tenant_id = 7" in sql
    assert sql.count("tenant_id") == 1


def test_no_policy_state_denies_all_rows():
    sql = secure("SELECT * FROM orders", {ORDERS: tenant_policy("none")})

    assert "WHERE FALSE" in sql


def test_blocked_policy_raises_with_reason():
    reason = "Enterprise license is inactive."
    policies: dict[tuple[str, str], RowSecurityPolicy] = {
        ORDERS: {
            "access": "blocked",
            "constraint_columns": ["tenant_id"],
            "reason": reason,
        }
    }

    with pytest.raises(RowSecurityGuardError, match=re.escape(reason)):
        secure("SELECT * FROM orders", policies)


def test_full_access_does_not_add_filter():
    assert secure("SELECT * FROM orders", {ORDERS: tenant_policy("full")}) == "SELECT * FROM orders"


def test_applies_unique_case_insensitive_policy_match():
    policies = {("Public", "Orders"): predicate_policy(["tenant_id"], "tenant_id = 7")}

    sql = enforce_row_security("SELECT * FROM public.orders", public_orders_config(), policies)

    assert "WHERE orders.tenant_id = 7" in sql


def test_rejects_ambiguous_case_insensitive_policy_matches():
    policies = {
        ("Public", "Orders"): predicate_policy(["tenant_id"], "tenant_id = 7"),
        ("PUBLIC", "ORDERS"): tenant_policy("none"),
    }

    reason = (
        "Query blocked because row-level security could not be safely enforced: "
        "multiple row-security policies match 'public.orders' case-insensitively"
    )
    with pytest.raises(RowSecurityGuardError, match=re.escape(reason)):
        enforce_row_security("SELECT * FROM public.orders", public_orders_config(), policies)


@pytest.mark.parametrize(
    "predicate",
    [
        "tenant_id = 1; DELETE FROM orders",
        "tenant_id = (SELECT tenant_id FROM users)",
        "other_column = 1",
        "users.tenant_id = 1",
        "tenant_id = ?",
        "tenant_id = :tenant",
        "LOWER(region) = 'eu'",
        "tenant_id = 1 -- bypass",
        "* = 1",
    ],
)
def test_rejects_unsafe_predicates(predicate: str):
    with pytest.raises(RowSecurityGuardError):
        secure("SELECT * FROM orders", policy(predicate))


@pytest.mark.parametrize(
    "predicate",
    [
        "tenant_id = 1 OR 1 = 1",
        "tenant_id = 1 AND 2 <> 3",
        "tenant_id = 1 OR TRUE",
    ],
)
def test_rejects_comparison_branches_not_grounded_in_constraint_columns(predicate: str):
    with pytest.raises(RowSecurityGuardError, match="every row predicate comparison"):
        secure("SELECT * FROM orders", policy(predicate))


def test_allows_each_and_or_branch_to_reference_constraint_columns():
    sql = secure("SELECT * FROM orders", policy("tenant_id = 1 OR (region = 'eu' AND tenant_id > 10)"))

    assert "tenant_id = 1 OR (orders.region = 'eu' AND orders.tenant_id > 10)" in sql


def test_preserves_quoted_alias_metadata_when_qualifying_predicates():
    sql = secure('SELECT * FROM orders AS "Case Sensitive"', policy())

    assert '"Case Sensitive".tenant_id = 7' in sql


class FakeBigQueryConfig(FakeDatabaseConfig):
    type = "bigquery"

    def __init__(self):
        super().__init__()
        self.connection.schemas = {"prod_silver": ["dim_users"]}

    def get_database_name(self) -> str:
        return "nao-production"


def bigquery_policy() -> dict[tuple[str, str], RowSecurityPolicy]:
    return {
        ("prod_silver", "dim_users"): {
            "access": "predicate",
            "constraint_columns": ["company_no"],
            "predicate": "company_no = '177'",
        }
    }


def test_aliases_bigquery_quoted_table_path_before_qualifying_predicate():
    sql = enforce_row_security(
        "SELECT * FROM `nao-production.prod_silver.dim_users`",
        FakeBigQueryConfig(),
        bigquery_policy(),
    )

    assert sql == (
        "SELECT * FROM `nao-production.prod_silver.dim_users` AS `dim_users` WHERE `dim_users`.company_no = '177'"
    )


def test_keeps_implicit_alias_for_bigquery_unquoted_table_path():
    sql = enforce_row_security(
        "SELECT * FROM `nao-production`.prod_silver.dim_users",
        FakeBigQueryConfig(),
        bigquery_policy(),
    )

    assert sql == "SELECT * FROM `nao-production`.prod_silver.dim_users WHERE dim_users.company_no = '177'"


def test_prefilters_bigquery_quoted_table_path_in_full_join():
    sql = enforce_row_security(
        "SELECT * FROM `nao-production.prod_silver.dim_users` FULL OUTER JOIN prod_silver.dim_users AS other "
        "ON `dim_users`.id = other.id",
        FakeBigQueryConfig(),
        bigquery_policy(),
    )

    assert (
        "(SELECT * FROM `nao-production.prod_silver.dim_users` AS `dim_users` "
        "WHERE `dim_users`.company_no = '177') AS `dim_users`"
    ) in sql


@pytest.mark.parametrize("database_type", ["mysql", "starrocks"])
def test_mysql_like_compiled_payload_stays_one_literal(database_type: str):
    predicate = r"`tenant_id` = 'north\\'' OR 1 = 1'"

    normalized = validate_row_security_predicate(predicate, ["tenant_id"], database_type)
    expression = sqlglot.parse_one(normalized, read="mysql", into=exp.Condition)

    assert isinstance(expression, exp.EQ)
    assert isinstance(expression.expression, exp.Literal)
    assert expression.expression.this == r"north\' OR 1 = 1"


def test_rejects_unsupported_dialect():
    config = FakeDatabaseConfig()
    config.type = "unknown"

    with pytest.raises(RowSecurityGuardError, match="not supported"):
        enforce_row_security("SELECT * FROM orders", config, policy())


def secure(sql: str, policies: dict[tuple[str, str], RowSecurityPolicy]) -> str:
    return enforce_row_security(sql, FakeDatabaseConfig(), policies)


def policy(predicate: str = "tenant_id = 7") -> dict[tuple[str, str], RowSecurityPolicy]:
    return {ORDERS: predicate_policy(["tenant_id", "region"], predicate)}


def predicate_policy(constraint_columns: list[str], predicate: str) -> RowSecurityPolicy:
    return {"access": "predicate", "constraint_columns": constraint_columns, "predicate": predicate}


def tenant_policy(access: Literal["none", "full"]) -> RowSecurityPolicy:
    return {"access": access, "constraint_columns": ["tenant_id"], "predicate": None}


def public_orders_config() -> FakeDatabaseConfig:
    config = FakeDatabaseConfig()
    config.connection.schemas = {"public": ["orders"]}
    return config


def test_oracle_keeps_row_limiting_clause():
    config = FakeDatabaseConfig()
    config.type = "oracle"
    config.connection.schemas = {"APP": ["ORDERS"]}

    sql = enforce_row_security(
        "SELECT id FROM app.orders FETCH FIRST 5 ROWS ONLY",
        config,
        {("APP", "ORDERS"): predicate_policy(["ID"], "ID = 7")},
    )

    assert "ID = 7" in sql
    assert "FETCH FIRST 5 ROWS ONLY" in sql
