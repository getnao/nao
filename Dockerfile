# =============================================================================
# STAGE 1: Base image with common dependencies
# =============================================================================
FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /app

RUN npm install -g bun@1.4.5

# =============================================================================
# STAGE 2: JS dependency installer for the frontend build
# =============================================================================
FROM base AS deps
WORKDIR /app

COPY package.json package-lock.json bun.lock bunfig.toml ./
COPY apps/frontend/package.json ./apps/frontend/
COPY apps/backend/package.json ./apps/backend/
COPY apps/shared/package.json ./apps/shared/

# Single install for all workspaces. --ignore-scripts skips prepare (husky).
# @vscode/ripgrep >=1.18 ships its rg binary via platform optionalDependencies,
# so no postinstall download (and no GITHUB_TOKEN) is needed.
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --ignore-scripts

# =============================================================================
# STAGE 3: Backend runtime dependencies, from the npm lockfile, without the build and test tools
# =============================================================================
FROM base AS runtime-deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/frontend/package.json ./apps/frontend/
COPY apps/backend/package.json ./apps/backend/
COPY apps/shared/package.json ./apps/shared/

RUN --mount=type=cache,target=/root/.npm \
    --mount=type=bind,source=docker/prune-unreachable-packages.mjs,target=/tmp/prune-unreachable-packages.mjs \
    npm ci --omit=dev --ignore-scripts --workspace=@nao/backend --include-workspace-root \
    && node /tmp/prune-unreachable-packages.mjs . apps/backend apps/shared \
    && mkdir -p apps/backend/node_modules apps/shared/node_modules

# =============================================================================
# STAGE 4: Frontend builder
# =============================================================================
FROM deps AS frontend-builder

COPY apps/frontend ./apps/frontend
COPY apps/backend ./apps/backend
COPY apps/shared ./apps/shared

WORKDIR /app/apps/frontend
RUN npx vite build

# =============================================================================
# STAGE 5: Python/FastAPI dependencies, then the nao-core package on top
# =============================================================================
FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76 AS python-deps

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    gcc \
    unixodbc-dev \
    pkg-config \
    libmariadb-dev \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:latest@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /usr/local/bin/uv

WORKDIR /app/cli

# Optional fixed cut-off of the package index (RFC 3339), in place of the moving cooldown of
# cli/pyproject.toml. CI passes the one its sidecar check ran on, so that the image installs the
# versions that were checked.
ARG PYTHON_INDEX_CUTOFF=

# The dependencies get their own layer, so that a change to the CLI code does not reinstall them.
COPY cli/pyproject.toml ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --system -r pyproject.toml --extra all ${PYTHON_INDEX_CUTOFF:+--exclude-newer "$PYTHON_INDEX_CUTOFF"}

FROM python-deps AS python-builder

COPY cli ./

# Optional CLI version override. When set, both pyproject.toml and __init__.py
# are rewritten so the installed nao-core package reports this version.
ARG NAO_CLI_VERSION=

RUN if [ -n "$NAO_CLI_VERSION" ]; then \
        sed -i "s/^version = \".*\"/version = \"$NAO_CLI_VERSION\"/" pyproject.toml && \
        sed -i "s/^__version__ = \".*\"/__version__ = \"$NAO_CLI_VERSION\"/" nao_core/__init__.py && \
        echo "Set nao-core version to $NAO_CLI_VERSION"; \
    fi

# The package alone is also kept apart, so that the runtime copies it as a small layer of its own.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --system --no-deps . ${PYTHON_INDEX_CUTOFF:+--exclude-newer "$PYTHON_INDEX_CUTOFF"} \
    && mkdir /opt/nao-core \
    && cp -r /usr/local/lib/python3.12/site-packages/nao_core /usr/local/lib/python3.12/site-packages/nao_core-*.dist-info /opt/nao-core/

# =============================================================================
# STAGE 6: Runtime image
# =============================================================================
FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76 AS runtime

# Install only runtime system packages — Node.js and Bun are copied from the
# base stage below, avoiding the slow nodesource.com setup + npm install.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    chromium \
    curl \
    fontconfig \
    fonts-dejavu-core \
    git \
    libpq5 \
    openssh-client \
    supervisor \
    unixodbc \
    && rm -rf /var/lib/apt/lists/*

# Copy Node.js and Bun binaries from the base stage
COPY --from=base /usr/local/bin/node /usr/local/bin/node
COPY --from=base /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && ln -sf ../lib/node_modules/bun/bin/bun.exe /usr/local/bin/bun \
    && ln -sf ../lib/node_modules/bun/bin/bunx.exe /usr/local/bin/bunx

COPY --from=ghcr.io/astral-sh/uv:latest@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /usr/local/bin/uv

# Create non-root user and required directories
RUN useradd -m -s /bin/bash nao \
    && mkdir -p /var/log/supervisor /app/context /app/projects /app/storage \
    && chown nao:nao /var/log/supervisor /app /app/context /app/projects /app/storage

WORKDIR /app

# Copy all artifacts with --chown to avoid expensive recursive `chown -R`.
# The large dependency layers come first: any layer that changes rebuilds every layer after it.
COPY --from=python-deps --chown=nao:nao /usr/local/lib/python3.12/site-packages /usr/local/lib/python3.12/site-packages
COPY --from=runtime-deps --chown=nao:nao /app/package.json ./
COPY --from=runtime-deps --chown=nao:nao /app/node_modules ./node_modules
COPY --from=runtime-deps --chown=nao:nao /app/apps/backend/node_modules ./apps/backend/node_modules
COPY --from=runtime-deps --chown=nao:nao /app/apps/shared/node_modules ./apps/shared/node_modules

# Queries against the local DuckDB run with external access off, so extensions have to be on disk
# before the first query rather than fetched on demand.
# Mount under /app so Node's ESM resolver finds /app/node_modules (a /tmp mount would not).
RUN --mount=type=bind,source=docker/install-duckdb-extensions.mjs,target=/app/install-duckdb-extensions.mjs \
    DUCKDB_EXTENSION_DIR=/app/.duckdb-extensions node /app/install-duckdb-extensions.mjs \
    && chown -R nao:nao /app/.duckdb-extensions

# The nao-core version changes on every commit.
COPY --from=python-builder --chown=nao:nao /opt/nao-core /usr/local/lib/python3.12/site-packages
COPY --from=python-builder --chown=nao:nao /usr/local/bin/nao /usr/local/bin/nao

# Copy backend and shared source (no build needed — Bun runs TS directly)
COPY --chown=nao:nao apps/backend ./apps/backend
COPY --chown=nao:nao apps/shared ./apps/shared
COPY --chown=nao:nao skills/write-context-rules ./skills/write-context-rules

# `nao sync` calls `nao-chat-server render-rules` to read RULES.md with the backend's parser
RUN printf '#!/bin/sh\nexec bun /app/apps/backend/src/cli.ts "$@"\n' > /usr/local/bin/nao-chat-server \
    && chmod +x /usr/local/bin/nao-chat-server

# Lock down the license public key for production: strip the dev override
# branch from apps/backend/src/services/license-public-key.ts so the
# NAO_LICENSE_PUBLIC_KEY env var is a no-op in production images.
RUN --mount=type=bind,source=docker/lock-license-key.mjs,target=/tmp/lock-license-key.mjs \
    node /tmp/lock-license-key.mjs apps/backend/src/services/license-public-key.ts

# Fail the build when the backend imports a package that the pruned node_modules no longer holds,
# including the ones it only loads after startup. The bundle itself is thrown away.
RUN bun build apps/backend/src/cli.ts apps/backend/src/services/codemode/worker.mjs apps/backend/scripts/db.seed.ts \
    --target=bun --outdir=/tmp/import-check --external '@duckdb/node-bindings-*' --external playwright-core \
    > /dev/null \
    && rm -rf /tmp/import-check

# Copy frontend build output
COPY --from=frontend-builder --chown=nao:nao /app/apps/frontend/dist ./apps/frontend/dist

# Copy example project (fallback for local mode)
COPY --chown=nao:nao example /app/example

# Copy supervisor configuration
COPY docker/supervisord.conf /etc/supervisor/conf.d/nao.conf

# Copy entrypoint script
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# These change on every commit: declared any earlier, they would invalidate the cache of every RUN below them.
ARG APP_VERSION=dev
ARG APP_COMMIT=unknown
ARG APP_BUILD_DATE=

# Environment variables
ENV MODE=prod
ENV NODE_ENV=production
ENV BETTER_AUTH_URL=http://localhost:5005
ENV FASTAPI_PORT=8005
ENV APP_VERSION=$APP_VERSION
ENV APP_COMMIT=$APP_COMMIT
ENV APP_BUILD_DATE=$APP_BUILD_DATE
ENV NAO_CONTEXT_SOURCE=local
ENV DOCKER=1
ENV DUCKDB_EXTENSION_DIR=/app/.duckdb-extensions

EXPOSE 5005

# Use entrypoint script to initialize context before starting services
ENTRYPOINT ["/entrypoint.sh"]
