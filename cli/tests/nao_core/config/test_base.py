import os
import warnings
from pathlib import Path
from unittest.mock import patch

import pytest
import yaml
from pydantic import ValidationError

from nao_core.config.base import LLM_OVERRIDE_NOTICE, NaoConfig, annotate_llm_override, annotate_optional_templates
from nao_core.config.databases.base import DatabaseTemplate, ProfilingRefreshPolicy
from nao_core.config.databases.duckdb import DuckDBConfig
from nao_core.config.llm import LLMConfig, LLMProvider, ProviderConfig
from nao_core.config.secrets import process_secrets


@pytest.mark.parametrize(
    ("environment", "content", "expected"),
    [
        pytest.param(
            {"TEST_VAR": "test_value"}, "database: ${{ env('TEST_VAR') }}", "database: test_value", id="single"
        ),
        pytest.param(
            {"VAR1": "value1", "VAR2": "value2"},
            "host: ${{ env('VAR1') }}, port: ${{ env('VAR2') }}",
            "host: value1, port: value2",
            id="multiple",
        ),
        pytest.param(
            {"REPEATED": "repeated_value"},
            "${{ env('REPEATED') }} and ${{ env('REPEATED') }} again",
            "repeated_value and repeated_value again",
            id="same_variable_twice",
        ),
        pytest.param(
            {"VAR1": "value1", "VAR2": "value2"},
            "a: ${{ env('VAR1') }}, b: {{ env('VAR2') }}",
            "a: value1, b: value2",
            id="mixed_dollar_and_no_dollar_syntax",
        ),
    ],
)
def test_env_var_replacement(environment, content, expected):
    with patch.dict(os.environ, environment):
        result, _ = process_secrets(content)
        assert result == expected


def test_threads_can_be_loaded_from_config(tmp_path):
    config_file = tmp_path / "nao_config.yaml"
    config_file.write_text("project_name: test-project\nthreads: 4\n")

    config = NaoConfig.load(tmp_path)

    assert config.threads == 4


def test_default_example_config_only_contains_duckdb(repo_root):
    config = NaoConfig.load(repo_root / "example")

    assert [database.name for database in config.databases] == ["duckdb-jaffle-shop"]


def test_save_preserves_metabase_api_key(tmp_path):
    config = NaoConfig.model_validate(
        {
            "project_name": "test-project",
            "metabase": {"url": "https://metabase.example.com", "api_key": "secret-key"},
        }
    )

    config.save(tmp_path)

    saved_config = NaoConfig.load(tmp_path)
    assert saved_config.metabase is not None
    assert saved_config.metabase.api_key.get_secret_value() == "secret-key"


@pytest.mark.parametrize("declared", [None, {"main.orders": ["amount"]}])
def test_config_does_not_save_totals_declarations(tmp_path: Path, declared: dict[str, list[str]] | None):
    database: dict[str, object] = {"type": "duckdb", "name": "warehouse", "path": "warehouse.duckdb"}
    if declared is not None:
        database["additive_columns"] = declared
    config = NaoConfig.model_validate({"project_name": "acme", "databases": [database]})
    config.save(tmp_path)

    saved_database = yaml.safe_load((tmp_path / "nao_config.yaml").read_text())["databases"][0]
    assert "additive_columns" not in saved_database


@pytest.mark.parametrize(
    ("first", "second"),
    [
        pytest.param("tests/analytics", "tests/analytics", id="same_folder"),
        pytest.param("tests/analytics", "tests/analytics/finance", id="nested_folder"),
    ],
)
def test_repo_targets_must_not_overlap(first: str, second: str):
    repos = [
        {"name": name, "url": f"https://github.com/acme/{name}", "targets": [{"source": "tests", "target": target}]}
        for name, target in (("analytics", first), ("finance", second))
    ]

    with pytest.raises(ValidationError, match="overlap"):
        NaoConfig.model_validate({"project_name": "acme", "repos": repos})


def test_from_file_value_is_loaded_then_saved_as_a_reference(tmp_path):
    (tmp_path / "tables.yml").write_text("- analytics.orders\n")
    (tmp_path / "nao_config.yaml").write_text(
        "project_name: acme\n"
        "databases:\n"
        "  - name: warehouse\n"
        "    type: duckdb\n"
        "    path: warehouse.duckdb\n"
        "    include:\n"
        "      from_file: tables.yml\n"
    )

    config = NaoConfig.load(tmp_path)
    config.save(tmp_path)

    assert config.databases[0].include == ["analytics.orders"]
    saved_database = yaml.safe_load((tmp_path / "nao_config.yaml").read_text())["databases"][0]
    assert saved_database["include"] == {"from_file": "tables.yml"}


def test_rules_file_can_live_in_a_synced_repository():
    config = NaoConfig.model_validate({"project_name": "acme", "rules_file": "./repos/business_context/RULES.md"})

    assert config.rules_file == "repos/business_context/RULES.md"


@pytest.mark.parametrize("rules_file", ["../RULES.md", "/etc/RULES.md", ".env", "repos/.git/RULES.md"])
def test_rules_file_must_stay_a_visible_file_of_the_project(rules_file: str):
    with pytest.raises(ValidationError, match="rules_file"):
        NaoConfig.model_validate({"project_name": "acme", "rules_file": rules_file})


def test_threads_must_be_positive():
    with pytest.raises(ValidationError):
        NaoConfig.model_validate({"project_name": "test-project", "threads": 0})


@patch("nao_core.config.base.ask_confirm")
@patch("nao_core.config.llm.LLMConfig.promptConfig")
def test_prompt_llm_skips_annotation_model_prompt(mock_prompt_config, mock_confirm):
    mock_llm = _openai_llm()
    mock_prompt_config.return_value = mock_llm
    mock_confirm.return_value = True

    llm = NaoConfig._prompt_llm()

    assert llm == mock_llm
    mock_prompt_config.assert_called_once_with(prompt_annotation_model=False)


@patch("nao_core.config.base.ask_confirm")
@patch("nao_core.config.llm.LLMConfig.promptConfig")
def test_prompt_llm_returns_none_when_skipped(mock_prompt_config, mock_confirm):
    mock_confirm.return_value = False

    llm = NaoConfig._prompt_llm()

    assert llm is None
    mock_prompt_config.assert_not_called()


def test_apply_default_templates_without_llm():
    db = _duckdb()

    NaoConfig._apply_default_templates([db], llm=None)

    assert db.templates == [DatabaseTemplate.COLUMNS, DatabaseTemplate.PREVIEW]


def test_apply_default_templates_with_llm():
    db = _duckdb()
    llm = _openai_llm()

    NaoConfig._apply_default_templates([db], llm=llm)

    assert db.templates == [
        DatabaseTemplate.COLUMNS,
        DatabaseTemplate.PREVIEW,
        DatabaseTemplate.AI_SUMMARY,
    ]


def test_fresh_prompt_flow_only_collects_database_llm_and_repos():
    db = _duckdb()
    llm = _openai_llm()
    prompt_order = []

    with (
        patch.object(NaoConfig, "_prompt_databases", side_effect=lambda: prompt_order.append("database") or [db]),
        patch.object(NaoConfig, "_prompt_llm", side_effect=lambda: prompt_order.append("llm") or llm),
        patch.object(NaoConfig, "_prompt_repos", side_effect=lambda: prompt_order.append("repos") or []),
    ):
        config = NaoConfig.promptConfig("test-project")

    assert prompt_order == ["database", "llm", "repos"]
    assert config.databases[0].templates == [
        DatabaseTemplate.COLUMNS,
        DatabaseTemplate.PREVIEW,
        DatabaseTemplate.AI_SUMMARY,
    ]
    assert config.slack is None
    assert config.confluence is None
    assert config.notion is None
    assert config.mcp is None
    assert config.skills is None


def test_extend_handles_no_databases_and_no_llm():
    existing = NaoConfig(project_name="test-project")

    with (
        patch.object(NaoConfig, "_prompt_databases", return_value=[]),
        patch.object(NaoConfig, "_prompt_repos", return_value=[]),
        patch.object(NaoConfig, "_prompt_llm", return_value=None),
        patch("nao_core.config.base.UI"),
    ):
        config = NaoConfig.promptConfig("ignored", existing=existing)

    assert config.databases == []
    assert config.llm is None


def test_annotate_optional_templates_adds_both_comments(tmp_path):
    config_path = tmp_path / "nao_config.yaml"
    config_path.write_text(
        "databases:\n  - type: duckdb\n    templates:\n      - columns\n      - preview\n      - ai_summary\n"
    )

    annotate_optional_templates(config_path)

    assert config_path.read_text() == (
        "databases:\n"
        "  - type: duckdb\n"
        "    templates:\n"
        "      - columns\n"
        "      - preview\n"
        "      - ai_summary\n"
        "      # - profiling  -- Adds profiling of your data in agent context\n"
        "      # - query_history  -- Pulls most frequent queries / joins on each table\n"
    )


def test_annotate_optional_templates_skips_selected_template(tmp_path):
    config_path = tmp_path / "nao_config.yaml"
    config_path.write_text("databases:\n- type: duckdb\n  templates:\n  - columns\n  - profiling\n")

    annotate_optional_templates(config_path)

    content = config_path.read_text()
    assert "# - profiling" not in content
    assert "  # - query_history  -- Pulls most frequent queries / joins on each table\n" in content


def test_annotate_optional_templates_handles_multiple_databases(tmp_path):
    config_path = tmp_path / "nao_config.yaml"
    config_path.write_text(
        "databases:\n"
        "- type: duckdb\n"
        "  templates:\n"
        "  - columns\n"
        "- type: postgres\n"
        "  templates:\n"
        "  - columns\n"
        "  - query_history\n"
    )

    annotate_optional_templates(config_path)

    content = config_path.read_text()
    assert content.count("# - profiling") == 2
    assert content.count("# - query_history") == 1


def test_annotate_optional_templates_is_noop_without_templates_block(tmp_path):
    config_path = tmp_path / "nao_config.yaml"
    original = "project_name: test-project\ndatabases: []\n"
    config_path.write_text(original)

    annotate_optional_templates(config_path)

    assert config_path.read_text() == original


def test_annotate_llm_override_comments_above_the_llm_block(tmp_path):
    config_path = tmp_path / "nao_config.yaml"
    config_path.write_text("project_name: test-project\nllm:\n  providers:\n  - provider: openai\n")

    annotate_llm_override(config_path)

    assert config_path.read_text() == (
        "project_name: test-project\n"
        f"{LLM_OVERRIDE_NOTICE[0]}\n"
        f"{LLM_OVERRIDE_NOTICE[1]}\n"
        "llm:\n"
        "  providers:\n"
        "  - provider: openai\n"
    )


def test_annotate_llm_override_is_noop_without_llm_block(tmp_path):
    config_path = tmp_path / "nao_config.yaml"
    original = "project_name: test-project\ndatabases: []\n"
    config_path.write_text(original)

    annotate_llm_override(config_path)

    assert config_path.read_text() == original


def test_legacy_accessors_key_migrated_to_templates_with_warning():
    """The legacy 'accessors' YAML key should be accepted as 'templates' and emit a FutureWarning."""
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        db = _duckdb_from_yaml({"accessors": ["columns", "preview"]})

    assert db.templates == [DatabaseTemplate.COLUMNS, DatabaseTemplate.PREVIEW]
    deprecation_warnings = [w for w in caught if issubclass(w.category, FutureWarning)]
    assert len(deprecation_warnings) == 1
    assert "accessors" in str(deprecation_warnings[0].message)
    assert "templates" in str(deprecation_warnings[0].message)


def test_templates_key_works_without_deprecation_warning():
    """The 'templates' key should work without emitting any deprecation warning."""
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        db = _duckdb_from_yaml({"templates": ["columns", "preview"]})

    assert db.templates == [DatabaseTemplate.COLUMNS, DatabaseTemplate.PREVIEW]
    deprecation_warnings = [w for w in caught if issubclass(w.category, FutureWarning)]
    assert len(deprecation_warnings) == 0


def test_empty_templates_use_default():
    db = _duckdb_from_yaml({"templates": []})

    assert db.templates == [DatabaseTemplate.COLUMNS, DatabaseTemplate.PREVIEW]


def test_legacy_description_only_uses_default_after_migration():
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        db = _duckdb_from_yaml({"templates": ["description"]})

    assert db.templates == [DatabaseTemplate.COLUMNS, DatabaseTemplate.PREVIEW]
    assert any("description" in str(warning.message) for warning in caught)


def test_query_history_template_variant():
    """query_history can be added to the templates list."""
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        db = _duckdb_from_yaml(
            {
                "templates": ["columns", "query_history"],
                "query_history_days": 14,
            }
        )

    assert DatabaseTemplate.QUERY_HISTORY in db.templates
    assert db.query_history_days == 14
    assert not [warning for warning in caught if issubclass(warning.category, FutureWarning)]


def test_legacy_description_removed_and_how_to_use_maps_to_query_history():
    """Legacy templates are migrated with warnings."""
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        db = _duckdb_from_yaml(
            {
                "templates": ["columns", "description", "how_to_use"],
            }
        )

    assert db.templates == [DatabaseTemplate.COLUMNS, DatabaseTemplate.QUERY_HISTORY]
    deprecation_warnings = [warning for warning in caught if issubclass(warning.category, FutureWarning)]
    assert len(deprecation_warnings) == 2
    warning_messages = [str(warning.message) for warning in deprecation_warnings]
    assert any("description" in message and "columns.md" in message for message in warning_messages)
    assert any("how_to_use" in message and "query_history" in message for message in warning_messages)


def test_default_templates():
    db = _duckdb()
    assert db.templates == [DatabaseTemplate.COLUMNS, DatabaseTemplate.PREVIEW]


def test_ai_summary_refresh_config_defaults_to_always():
    db = _duckdb()

    assert db.ai_summary.refresh_policy == ProfilingRefreshPolicy.ALWAYS
    assert db.ai_summary.interval_days == 7


@pytest.mark.parametrize("refresh_policy", ["once", "interval"])
def test_ai_summary_refresh_config_accepts_policy_and_interval(refresh_policy):
    db = _duckdb_from_yaml(
        {
            "ai_summary": {
                "refresh_policy": refresh_policy,
                "interval_days": 14,
            },
        }
    )

    assert db.ai_summary.refresh_policy == ProfilingRefreshPolicy(refresh_policy)
    assert db.ai_summary.interval_days == 14


def test_query_history_exclude_patterns_default_is_empty():
    db = _duckdb()
    assert db.query_history_exclude_patterns == []
    assert db.query_history_sql is None


def test_query_history_exclude_patterns_filters_matching_queries():
    db = _duckdb(
        query_history_exclude_patterns=[r"SYSTEM\$", r"CURRENT_SESSION\(\)"],
    )
    queries = [
        "SELECT * FROM users",
        "CALL SYSTEM$GET_RECENT_IN_APP_NOTIFICATIONS()",
        "SELECT CURRENT_SESSION()",
        "select current_session()",
        "SELECT id FROM orders",
    ]
    assert db.filter_query_history(queries) == [
        "SELECT * FROM users",
        "SELECT id FROM orders",
    ]


def test_filter_query_history_returns_input_when_no_patterns():
    db = _duckdb()
    queries = ["SELECT 1", "SELECT 2"]
    assert db.filter_query_history(queries) == queries


def test_custom_query_history_sql_overrides_default():
    from nao_core.config.databases.snowflake import SnowflakeConfig

    db = SnowflakeConfig(
        name="snow",
        username="u",
        account_id="a",
        database="d",
        password="p",
        query_history_sql="SELECT regexp_replace(query_text, '-- .*$', '') AS query_text FROM custom WHERE ts > current_timestamp - interval '{days} days'",
    )
    sql = db.get_query_history_sql(7)
    assert sql is not None
    assert "FROM custom" in sql
    assert "interval '7 days'" in sql
    assert "ACCOUNT_USAGE.QUERY_HISTORY" not in sql


def test_custom_query_history_sql_without_days_placeholder_is_passthrough():
    db = DuckDBConfig(
        name="duck",
        path=":memory:",
        query_history_sql="SELECT q AS query_text FROM my_logs",
    )
    assert db.get_query_history_sql(30) == "SELECT q AS query_text FROM my_logs"


def test_default_query_history_sql_used_when_no_override():
    from nao_core.config.databases.postgres import PostgresConfig

    db = PostgresConfig(name="pg", host="h", port=5432, database="d", user="u", password="p")
    sql = db.get_query_history_sql(30)
    assert sql is not None
    assert "pg_stat_statements" in sql


def test_query_history_sql_unsupported_database_returns_none_when_no_override():
    db = DuckDBConfig(name="duck", path=":memory:")
    assert db.get_query_history_sql(30) is None


def test_preview_max_value_length_defaults_to_1000():
    db = DuckDBConfig(name="test-db", path=":memory:")
    assert db.preview_max_value_length == 1000


def test_preview_max_value_length_rejects_negative_values():
    with pytest.raises(ValidationError):
        DuckDBConfig(name="test-db", path=":memory:", preview_max_value_length=-1)


def test_preview_max_value_length_rejects_values_below_minimum():
    with pytest.raises(ValidationError, match="at least 100"):
        DuckDBConfig(name="test-db", path=":memory:", preview_max_value_length=26)


def test_preview_max_value_length_accepts_zero_and_minimum():
    assert DuckDBConfig(name="test-db", path=":memory:", preview_max_value_length=0).preview_max_value_length == 0
    assert DuckDBConfig(name="test-db", path=":memory:", preview_max_value_length=100).preview_max_value_length == 100


def test_exclude_columns_default_is_empty():
    db = _duckdb()
    assert db.exclude_columns == []


def test_exclude_columns_matches_against_schema_table_column():
    db = _duckdb(
        exclude_columns=["*.version", "analytics.events.*_id"],
    )
    assert db.column_matches_pattern("analytics", "users", "name") is True
    assert db.column_matches_pattern("analytics", "users", "version") is False
    assert db.column_matches_pattern("analytics", "events", "user_id") is False
    assert db.column_matches_pattern("staging", "events", "user_id") is True


def test_exclude_columns_supports_glob_in_column_name():
    db = _duckdb(
        exclude_columns=["*._peerdb_*"],
    )
    assert db.column_matches_pattern("analytics", "users", "_peerdb_version") is False
    assert db.column_matches_pattern("analytics", "users", "name") is True


def test_exclude_columns_loaded_from_yaml_dict():
    db = _duckdb_from_yaml(
        {
            "exclude_columns": ["*._peerdb_*", "*.sign", "*.version"],
        }
    )
    assert db.exclude_columns == ["*._peerdb_*", "*.sign", "*.version"]


def test_query_history_fields_loaded_from_yaml_dict():
    db = _duckdb_from_yaml(
        {
            "templates": ["columns", "query_history"],
            "query_history_days": 7,
            "query_history_sql": "SELECT q AS query_text FROM log WHERE ts > now() - interval '{days} days'",
            "query_history_exclude_patterns": [r"SYSTEM\$", r"CURRENT_SESSION"],
        }
    )
    assert db.query_history_days == 7
    assert db.query_history_exclude_patterns == [r"SYSTEM\$", r"CURRENT_SESSION"]
    assert db.get_query_history_sql(7) == "SELECT q AS query_text FROM log WHERE ts > now() - interval '7 days'"


def test_postgres_prepare_sync_metadata_preloads_schema_in_bulk():
    from unittest.mock import MagicMock

    from nao_core.config.databases.postgres import PostgresConfig

    config = PostgresConfig(
        name="pg",
        host="localhost",
        database="analytics",
        user="nao",
        password="secret",
    )
    conn = MagicMock()
    table_cursor = MagicMock()
    table_cursor.fetchall.return_value = [("users", "User table")]
    col_cursor = MagicMock()
    col_cursor.fetchall.return_value = [
        ("users", "id", "integer", True, "Primary key"),
        ("users", "email", "text", False, None),
    ]
    conn.table.return_value.count.return_value.execute.return_value = 5000
    conn.raw_sql.side_effect = [table_cursor, col_cursor]

    config.prepare_sync_metadata(conn, {"public": ["users"]})
    users_ctx = config.create_context(conn, "public", "users")

    assert conn.raw_sql.call_count == 2
    assert users_ctx.description() == "User table"
    assert users_ctx.columns() == [
        {"name": "id", "type": "int32 NOT NULL", "nullable": False, "description": "Primary key"},
        {"name": "email", "type": "string", "nullable": True, "description": None},
    ]
    assert conn.raw_sql.call_count == 2
    assert users_ctx.row_count() == 5000
    conn.table.return_value.count.return_value.execute.assert_called_once()


def test_try_load_does_not_mutate_cwd_and_resolves_relative_duckdb_path(tmp_path: Path):
    db_file = tmp_path / "data" / "local.duckdb"
    db_file.parent.mkdir(parents=True)
    (tmp_path / "nao_config.yaml").write_text(
        "project_name: relative-test\ndatabases:\n  - name: local\n    type: duckdb\n    path: data/local.duckdb\n"
    )
    cwd_before = os.getcwd()

    config = NaoConfig.try_load(tmp_path, exit_on_error=False)

    assert os.getcwd() == cwd_before
    assert config is not None
    assert len(config.databases) == 1
    assert config.databases[0]._resolve_project_relative_path("data/local.duckdb") == str(db_file.resolve())


def _duckdb(**fields) -> DuckDBConfig:
    return DuckDBConfig(name="test-db", path=":memory:", **fields)


def _duckdb_from_yaml(fields: dict) -> DuckDBConfig:
    return DuckDBConfig.model_validate({"type": "duckdb", "name": "test-db", "path": ":memory:", **fields})


def _openai_llm() -> LLMConfig:
    return LLMConfig(providers=[ProviderConfig(provider=LLMProvider.OPENAI, api_key="sk-test")])
