# nao CLI

Command-line interface for nao chat.

## Installation

Install the core package (lightweight, no database or LLM dependencies):

```bash
pip install nao-core
```

Then add only the providers you need:

```bash
# Database backends
pip install 'nao-core[postgres]'
pip install 'nao-core[bigquery]'
pip install 'nao-core[snowflake]'
pip install 'nao-core[duckdb]'
pip install 'nao-core[clickhouse]'
pip install 'nao-core[databricks]'
pip install 'nao-core[mysql]'
pip install 'nao-core[oracle]'
pip install 'nao-core[mssql]'
pip install 'nao-core[athena]'
pip install 'nao-core[trino]'
pip install 'nao-core[redshift]'
pip install 'nao-core[fabric]'
pip install 'nao-core[starrocks]'

# LLM providers
pip install 'nao-core[openai]'
pip install 'nao-core[anthropic]'
pip install 'nao-core[mistral]'
pip install 'nao-core[gemini]'
pip install 'nao-core[ollama]'

# Integrations
pip install 'nao-core[notion]'

# Semantic layer (dbt MetricFlow)
pip install 'nao-core[semantic-layer]'
```

Obsidian support is included in the core package and does not require an extra.

Combine multiple extras in a single install:

```bash
pip install 'nao-core[postgres,openai]'
pip install 'nao-core[snowflake,bigquery,anthropic]'
```

Or install everything at once (equivalent to the previous default):

```bash
pip install 'nao-core[all]'
```

Convenience groups are also available:

```bash
pip install 'nao-core[all-databases]'  # all database backends
pip install 'nao-core[all-llms]'       # all LLM providers
```

## Usage

```bash
nao --help
Usage: nao COMMAND

╭─ Commands ────────────────────────────────────────────────────────────────╮
│ chat         Start the nao chat UI.                                       │
│ debug        Test connectivity to configured resources.                   │
│ init         Initialize a new nao project.                                │
│ sync         Sync resources to local files.                               │
│ test         Run and explore nao tests.                                   │
│ --help (-h)  Display this message and exit.                               │
│ --version    Display application version.                                 │
╰───────────────────────────────────────────────────────────────────────────╯
```

### Initialize a new nao project

```bash
nao init
```

This will create a new nao project in the current directory. It will prompt you for a project name and ask you to configure:

- **Database connections** (BigQuery, DuckDB, MotherDuck, DuckLake, Databricks, Snowflake, PostgreSQL, Oracle, Redshift, MSSQL, Trino, Starburst, StarRocks)
- **Git repositories** to sync
- **LLM provider** (OpenAI, Anthropic, Mistral, Gemini, OpenRouter, Requesty, Ollama)
- **`ai_summary` template + model** (prompted only when you enable `ai_summary` for databases)
- **Slack integration**
- **Notion integration**

The resulting project structure looks like:

```
<project>/
├── nao_config.yaml
├── .naoignore
├── RULES.md
├── databases/
├── queries/
├── docs/
├── semantics/
├── repos/
├── agent/
│   ├── tools/
│   └── mcps/
└── tests/
```

Options:

- `--force` / `-f`: Force re-initialization even if the project already exists
- `--yes` / `-y` / `--no-tty`: Run non-interactively. Skips all prompts and uses sensible defaults — useful for AI agents and automation scripts. When combined with a pre-written `nao_config.yaml` (e.g. written by an agent skill), only scaffolds the folder structure.
- `--name` / `-n`: Project name. When set without an existing `nao_config.yaml`, this is used as the project name (and folder). In `--yes` mode without `--name`, the current directory name is used and the project is initialized in place.

#### Non-interactive (agent-friendly) mode

For LLM agents and automation, run `nao init` without any prompts:

```bash
# Initialize the current directory as a nao project (uses the directory name)
nao init --yes

# Or create a new sub-folder named "my-project"
nao init --yes --name my-project

# Pre-write nao_config.yaml then scaffold folders without prompting
cat > nao_config.yaml <<'YAML'
project_name: my-project
databases:
  - type: duckdb
    name: local
    path: ":memory:"
YAML
nao init --yes

# MotherDuck (DuckDB-compatible cloud) — token via env recommended
cat > nao_config.yaml <<'YAML'
project_name: my-project
databases:
  - type: motherduck
    name: md-analytics
    database: my_db
    token: "{{ env('MOTHERDUCK_TOKEN') }}"
YAML
nao init --yes

# DuckLake — a postgres or mysql catalog is recommended for concurrent access;
# file-based catalogs (duckdb/sqlite) allow only a single connection at a time.
# The session denies local filesystem and network access once the lake is
# attached, so queries can only read the configured lake, not arbitrary files.
cat > nao_config.yaml <<'YAML'
project_name: my-project
databases:
  - type: ducklake
    name: lake
    catalog:
      type: postgres
      host: localhost
      port: 5432
      database: ducklake_catalog
      user: "{{ env('DUCKLAKE_CATALOG_USER') }}"
      password: "{{ env('DUCKLAKE_CATALOG_PASSWORD') }}"
    data_path: "s3://my-bucket/lake/"
    storage:
      type: s3
      key_id: "{{ env('AWS_ACCESS_KEY_ID') }}"
      secret: "{{ env('AWS_SECRET_ACCESS_KEY') }}"
      region: eu-west-1
YAML
nao init --yes
```

In non-interactive mode, `nao init` never asks for input. Configure databases, LLM provider, and integrations by editing `nao_config.yaml` directly (or by pre-writing it before `nao init`).

### Start the nao chat UI

```bash
nao chat
```

This will start the nao chat UI. It will open the chat interface in your browser at `http://localhost:5005`.

To let the agent run code in a micro-VM, download the sandbox runtime once with `nao chat --sandbox`, then enable
Sandboxes in Settings → Experimental. The runtime and the DuckDB engine used by `nao test` are ~100 MB each, so they
are not shipped in the package: nao fetches them on first use and caches them in `~/.nao/native`. Set
`NAO_NATIVE_REGISTRY` to download them from an npm mirror instead of `registry.npmjs.org`.

### Test connectivity

```bash
nao debug
```

Tests connectivity to all configured databases and LLM providers. Displays a summary table showing connection status and details for each resource.

### Sync resources

```bash
nao sync
```

Syncs configured resources to local files:

- **Databases** - generates configured markdown docs for each table into `databases/` (`columns.md` and `preview.md` by default; optional `profiling.md`, `query_history.md`, and `ai_summary.md`)
- **Git repositories** — clones or pulls repos into `repos/`
- **Notion pages** — exports pages as markdown into `docs/notion/`. Databases are exported as markdown tables, whether configured directly or embedded inline in a page. A database embedded in a page is exported through one of its views — Notion exposes no way to tell which view a page renders, so the first one listed is used — applying that view's filters, sorts and visible columns rather than dumping the whole data source. A database configured by URL exports every row and column, unless the URL carries `?v=<view_id>`, in which case that view applies. When a database cannot be exported, its page fails to sync and the previously synced markdown is left untouched, rather than being rewritten without its table.
- **Obsidian notes** — copies markdown notes from a local vault into `docs/obsidian/`, skipping hidden folders such as `.obsidian/` and `.trash/`

After syncing, any Jinja templates (`*.j2` files) in the project directory are rendered with the nao context.

Optional `ai_summary` generation:

- Add `ai_summary` to a database connection `templates` list to render `ai_summary.md`.
- AI summaries use profiling statistics for data-quality and distribution observations. The row preview is a tiny, non-representative shape sample.
- When they exist, the project `RULES.md` (without its `{% if group(...) %}` blocks) and the table `annotations.md` are passed to the default prompt as `project_rules` and `table_annotations`, and the summary is told never to contradict them. Group blocks are removed with the backend's own parser (`nao-chat-server render-rules`); when that command is missing or rejects the file, `RULES.md` is left out with a warning. Each is capped (20,000 and 10,000 characters) with a warning when truncated. Summaries are not regenerated when these files change until their refresh policy is due.
- Use `prompt("...")` inside Jinja templates to generate `ai_summary` content.
- `prompt(...)` requires an `llm.providers` entry with an `api_key` (except for ollama), plus `llm.annotation_model`.
- Configure `profiling` and `ai_summary` refreshes independently with `refresh_policy: always`, `once`, or `interval`. Interval policies also accept `interval_days` (default: `7`):

```yaml
databases:
    - type: duckdb
      name: analytics
      path: analytics.duckdb
      templates: [columns, preview, profiling, ai_summary]
      profiling:
          refresh_policy: once
      ai_summary:
          refresh_policy: interval
          interval_days: 7
```

### Log in

```bash
nao login
```

Connects the CLI to your nao account: it opens the app in your browser, asks you to approve the CLI, and stores the resulting session. Commands that talk to the backend (like `nao test`) trigger the same browser flow automatically when you are not logged in yet, and fall back to an email/password prompt when no browser is available. Use `nao logout` to revoke the stored session.

### Run tests

```bash
nao test
```

Runs test cases defined as YAML files in `tests/`. Each test has a `name`, `prompt`, and optional expected `sql` and/or `assertions`. Results are saved to `tests/outputs/`.

Final-output checks use reference `sql` (dataframe equality). Intermediate agent actions use `assertions` against the run's tool-call trace — for example, requiring a clarifying follow-up:

```yaml
name: ambiguous_revenue_period
prompt: What was the revenue?
assertions:
  - type: tool_call
    tool: clarification
```

`tool_call` assertions can also require a specific tool (e.g. `execute_sql`), optional arg subset match via `args` (omit it to match any call; an empty mapping is rejected), and `min_count`. SQL verification and assertions can be combined; the run passes only if every check passes. A test file with an invalid `assertions` block fails the whole run instead of being skipped.

Options:

- `--model` / `-m`: Models to test against (default: `test.models`, else the default chat model of the app). Can be specified multiple times.
- `--threads` / `-t`: Number of parallel threads (default: `1`)
- `--k` / `-k`: Number of times to run each test case, used to compute pass@k and pass^k (default: `1`)
- `--select` / `-s`: Run only selected tests by name, yaml stem, or subfolder. Comma-separated.
- `--username` / `-u`, `--password`: Credentials for the nao backend, for non-interactive runs. Fall back to `NAO_USERNAME` / `NAO_PASSWORD`. When omitted, the CLI uses your stored login or opens the browser login flow.

Examples:

```bash
nao test -m openai:gpt-4.1
nao test -m openai:gpt-4.1 -m anthropic:claude-sonnet-4-20250514
nao test --threads 4
nao test --k 5
```

Defaults for every run live in the `test` block of `nao_config.yaml`, and the `--model` / `--threads` / `--k` flags override them:

```yaml
test:
    models:
        - openai:gpt-4.1
        - anthropic:claude-sonnet-4-5
    threads: 4
    # k: 5  # run each case 5 times to compute pass@k / pass^k
    comparison:
        rtol: 0.00001
        atol: 0.00000001
        decimals: 2
```

### Schedule the tests

Once deployed, the app runs the tests on the schedules listed in `test.schedules`, against the production context, and notifies the project admin when a scheduled run fails. `nao test` ignores them. The same schedules can be added from the model picker of the Tests drawer in the Context Hub.

```yaml
test:
    schedules:
        - cron: "0 6 * * *" # every day at 06:00, in the server timezone
        - cron: "0 8 * * 1" # every Monday at 08:00
          tags: [smoke] # only the tests with one of these tags
          models: [anthropic:claude-sonnet-4-5] # test.models by default
          k: 3 # test.k by default
```

A schedule runs at most once an hour.

### Explore test results

```bash
nao test server
```

Starts a local web server to explore test results in a browser UI showing pass/fail status, token usage, cost, and detailed data comparisons.

Options:

- `--port` / `-p`: Port to run the server on (default: `8765`)
- `--no-open`: Don't automatically open the browser

### BigQuery service account permissions

When you connect BigQuery during `nao init`, the service account used by `credentials_path`/ADC must be able to list datasets and run read-only queries to generate docs. Grant the account:

- Project: `roles/bigquery.jobUser` (or `roles/bigquery.user`) so the CLI can submit queries
- Each dataset you sync: `roles/bigquery.dataViewer` (or higher) to read tables

The combination above mirrors the typical "BigQuery User" setup and is sufficient for nao's metadata and preview pulls.

### Snowflake authentication

Snowflake supports three authentication methods during `nao init`:

- **SSO**: Browser-based authentication (recommended for organizations with SSO policies)
- **Password**: Traditional username/password
- **Key-pair**: Private key file with optional passphrase

### Oracle connection

Connect with `host`, `port` and `service_name`, or replace all three with a `dsn` (a TNS alias or connection descriptor):

```yaml
databases:
  - type: oracle
    name: reporting
    host: oracle.example.com
    port: 1521
    service_name: reporting_service
    user: ${{ env('ORACLE_USER') }}
    password: ${{ env('ORACLE_PASSWORD') }}
    schema_name: REPORTING
```

- `schema_name` defaults to the upper-case username. Set `all_schemas: true` instead to sync every schema the account can read.
- The connector uses python-oracledb in Thin mode. Older servers that need Thick mode are not supported.
- Use a read-only account: nao's SQL guards do not replace Oracle privileges.

### Power BI semantic models

`nao sync` can export Power BI semantic models (measures, calculated columns, relationships and their descriptions) into `semantics/powerbi/<name>/`, one markdown file per TMDL part. The agent keeps querying the warehouse in SQL and reads the DAX definitions as business logic.

1. In Microsoft Entra ID, register an app and create a client secret.
2. In the Fabric admin portal, under developer settings, enable the tenant setting that lets service principals call Fabric public APIs, for that app or a security group containing it.
3. Add the service principal to each workspace as **Contributor** or higher. Reading a definition needs read and write permission on the semantic model.
4. Run `nao migrate powerbi configure` from the project folder. It saves the tenant ID, client ID and client secret in `.env` and references them under `powerbi` in `nao_config.yaml`, as below.
5. Copy the workspace and semantic model IDs from the model's URL: `app.powerbi.com/groups/<workspace_id>/datasets/<semantic_model_id>/...`, and add them under `semantic_models`.

```yaml
powerbi:
  tenant_id: ${{ env('POWERBI_TENANT_ID') }}
  client_id: ${{ env('POWERBI_CLIENT_ID') }}
  client_secret: ${{ env('POWERBI_CLIENT_SECRET') }}
  semantic_models:
    - name: sales
      workspace_id: 6e335e92-a2a2-4b5a-970a-bd6a89fbb765
      semantic_model_id: cfafbeb1-8037-4d0c-896e-a46fb27ff229
```

Then run `nao sync -p powerbi`. Fabric returns no definition for some Direct Lake models, and refuses models with an encrypted sensitivity label unless the service principal may remove that label in Microsoft Purview. The sync reports these models and keeps their previous files.

#### Query the measures as governed metrics

nao can also translate the measures from DAX to SQL itself, so a measure always runs with the same formula. An admin turns this on under **Settings > Semantic layer**; it is off by default. The agent then queries the measures with `execute_semantic_query`, on the warehouse tables the model loads.

- The sync writes `semantics/powerbi/queryable.md`, which lists the measures nao can translate, their dimensions, and the measures it refuses with the reason.
- nao refuses a measure when its SQL could give another number than Power BI: time intelligence such as `TOTALYTD`, `ALL`, `USERELATIONSHIP`, many-to-many relationships, calculated tables, and tables that Power Query filters or reshapes. The agent still reads their DAX definitions as business logic.
- Supported sources are SQL Server, Fabric, Snowflake, BigQuery, Databricks, PostgreSQL and Redshift.
- With several databases configured, set `powerbi.database` to the name of the one that holds the model's tables.
- A project that configures `semantic_layer` keeps using MetricFlow, and its Power BI models stay context only.
- Compare a few measures with your Power BI report before relying on them. Dividing by zero gives a blank, where the DAX `/` operator gives infinity.

## Development

### Building the package

```bash
cd cli
python build.py --help
Usage: build.py [OPTIONS]

Build and package nao-core CLI.

╭─ Parameters ──────────────────────────────────────────────────────────────────╮
│ --force -f --no-force              Force rebuild the server binary             │
│ --skip-server -s --no-skip-server  Skip server build, only build Python pkg   │
│ --bump                             Bump version (patch, minor, major)          │
╰───────────────────────────────────────────────────────────────────────────────╯
```

This will:

1. Build the frontend with Vite
2. Compile the backend with Bun into a standalone binary
3. Bundle everything into a Python wheel in `dist/`

### Installing for development

```bash
cd cli
pip install -e '.[all]'
```

### Publishing to PyPI

```bash
# Build first
python build.py

# Publish
uv publish dist/*
```

## Architecture

```
nao chat (CLI command)
    ↓ spawns
nao-chat-server (Bun-compiled binary, port 5005)
  + FastAPI server (port 8005)
    ↓ serves
Backend API + Frontend Static Files
    ↓
Browser at http://localhost:5005
```
