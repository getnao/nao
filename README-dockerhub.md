# nao - The #1 open source agentic BI builder

Your data team builds the analytics agent and owns the context layer. Everyone in the company builds on data.

Build your own agentic BI with nao. Build your data context layer with the nao-core CLI (or let your coding agent do it with the nao skills), then deploy this image so anyone in the company can chat with your data and build live dashboards, data apps and slides.

🌐 [Website](https://getnao.io) · 📚 [Documentation](https://docs.getnao.io) · 💬 [Slack](https://join.slack.com/t/naolabs/shared_invite/zt-4080jlm79-nm52x5nZhG2N1ben8zwpiQ) · 🐙 [GitHub](https://github.com/getnao/nao)

## Docker

### Supported Tags

- `latest` - Latest stable release
- `commit-hash` - Specific commit hash tags

### Supported Architectures

- `linux/amd64`

### Base Image

- Python 3.12 (slim) with Node.js 24 and Bun

## Quick Start

### Using Docker Run (SQLite database)

```bash
docker run -d \
  --name nao \
  -p 5005:5005 \
  -e OPENAI_API_KEY=sk-... \
  -v /path/to/your/project:/app/project \
  getnao/nao:latest
```

## Environment Variables

| Variable                    | Required | Description                                                                   |
| --------------------------- | -------- | ----------------------------------------------------------------------------- |
| `NAO_DEFAULT_PROJECT_PATH`  | Yes      | Path to your nao project (`/app/example` unless `NAO_PROJECT_PATHS` is set)   |
| `NAO_PROJECT_PATHS`         | No       | Comma-separated project paths to load with a project selector (Enterprise)    |
| `NAO_DEFAULT_NUMBER_LOCALE` | No       | Number format preset: `fr-FR`, `de-DE`, … (default: `en-US`)                  |
| `OPENAI_API_KEY`            | No\*     | OpenAI API key                                                                |
| `ANTHROPIC_API_KEY`         | No\*     | Anthropic API key                                                             |
| `BETTER_AUTH_SECRET`        | No       | Secret key for authentication                                                 |
| `DB_URI`                    | No       | PostgreSQL connection string (uses SQLite if not set)                         |
| `SERVER_PORT`               | No       | Port to listen to                                                             |
| `NAO_CONTEXT_SOURCE`        | No       | `local` (default), `git`, or `api`                                            |
| `NAO_CONTEXT_GIT_URL`       | git only | HTTPS or SSH URL of the repo to clone                                         |
| `NAO_CONTEXT_GIT_BRANCH`    | No       | Branch to clone (default: `main`)                                             |
| `NAO_CONTEXT_GIT_TOKEN`     | No       | Access token for private HTTPS repos                                          |
| `NAO_CONTEXT_GIT_PLATFORM`  | No       | Platform override for self-hosted GitHub, GitLab, or Bitbucket hosts          |
| `NAO_CONTEXT_GIT_SSH_KEY`   | No       | Raw SSH private key contents (deploy key), for `git@…`/`ssh://…` URLs         |
| `NAO_CONTEXT_GIT_SUBPATH`   | No       | Subfolder of the repo to use as the project (sparse checkout, e.g. monorepos) |

\* At least one LLM API key is required to make AI queries.

## Ports

| Port   | Description                                                        |
| ------ | ------------------------------------------------------------------ |
| `5005` | Web UI and API, can be set via `$SERVER_PORT` environment variable |

## Volumes

Mount your nao project directory to make it available to the agent:

```bash
-v /path/to/your/nao-project:/app/project
```

Then set `NAO_DEFAULT_PROJECT_PATH=/app/project`, you can also use the example project by setting `NAO_DEFAULT_PROJECT_PATH=/app/example`.

## Docker run example

```bash
docker run -d \
  --name nao \
  -p 5005:5005 \
  -e NAO_DEFAULT_PROJECT_PATH=/app/project \
  getnao/nao:latest
```

Then navigate to http://localhost:5005 to access the UI (or to any URL you configured).

## Git-based context

Instead of mounting a volume, you can have the container clone your nao project from a git repo on startup. This is a fully supported setup. Because it uses one shared credential, pull requests are opened by the account that owns the deployment token; commits still show the person who made each edit. Connecting GitHub in **Settings → Git** is recommended when pull requests should be opened as each user.

```bash
docker run -d \
  --name nao \
  -p 5005:5005 \
  -e OPENAI_API_KEY=sk-... \
  -e NAO_CONTEXT_SOURCE=git \
  -e NAO_CONTEXT_GIT_URL=https://github.com/your-org/your-nao-context.git \
  -e NAO_CONTEXT_GIT_BRANCH=main \
  -e NAO_CONTEXT_GIT_TOKEN=ghp_xxx \
  -e NAO_DEFAULT_PROJECT_PATH=/app/context \
  getnao/nao:latest
```

If your nao project lives inside a subfolder of a larger repo (e.g. a monorepo), set `NAO_CONTEXT_GIT_SUBPATH` and only that folder will be cloned via git sparse checkout:

```bash
-e NAO_CONTEXT_GIT_SUBPATH=analytics/finance
```

The container then expects `nao_config.yaml` at `<NAO_DEFAULT_PROJECT_PATH>/<NAO_CONTEXT_GIT_SUBPATH>/nao_config.yaml`.

When a token or SSH deploy key is configured, context admins can edit files and propose changes for review from the UI.

### Bitbucket HTTPS authentication

Use a repository, workspace, or project access token. Give it **Repositories: Read and Write** and **Pull requests: Read and Write**, then set only `NAO_CONTEXT_GIT_TOKEN`.

An Atlassian API token or legacy app password can instead be embedded in the URL: `https://<email-or-username>:<token>@bitbucket.org/<workspace>/<repo>.git`. nao uses those credentials for both Git and pull-request API calls.

### SSH deploy key authentication

For private repos, you can use a [GitHub deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys) instead of a personal access token. Use the SSH URL (`git@github.com:org/repo.git`) and pass the private key contents via `NAO_CONTEXT_GIT_SSH_KEY`:

```bash
docker run -d \
  --name nao \
  -p 5005:5005 \
  -e OPENAI_API_KEY=sk-... \
  -e NAO_CONTEXT_SOURCE=git \
  -e NAO_CONTEXT_GIT_URL=git@github.com:your-org/your-nao-context.git \
  -e NAO_CONTEXT_GIT_SSH_KEY="$(cat ~/.ssh/nao_deploy_key)" \
  -e NAO_DEFAULT_PROJECT_PATH=/app/context \
  getnao/nao:latest
```

Enable **Allow write access** when creating a GitHub deploy key. It is off by default; without it, clones work but pushes fail. GitHub's host keys are pre-pinned, so SSH host verification is strict.

## Key Features

- 🧱 **Open Context Builder**: Create file-system context for your agent
- 🏳️ **Data Stack Agnostic**: Works with any data warehouse, stack, LLM
- 🔒 **Self-hosted & Secure**: Use your own LLM keys for maximum data security
- 🤖 **Natural Language to Insights**: Ask questions in plain English
- 📊 **Native Data Visualization**: Create visualizations directly in chat

## License

Apache 2.0 - See [LICENSE](https://github.com/naolabs/chat/blob/main/LICENSE)
