"""Sync command for synchronizing repositories and database schemas."""

import sys
from pathlib import Path
from typing import Annotated, Any

from cyclopts import Parameter
from rich.console import Console
from rich.markup import escape

from nao_core.config import NaoConfig, resolve_project_path
from nao_core.templates.render import render_all_templates
from nao_core.tracking import track_command

from .providers import (
    PROVIDER_CHOICES,
    DatabaseSyncProvider,
    ProviderSelection,
    RepositorySyncProvider,
    SyncResult,
    get_all_providers,
    get_providers_by_names,
)

console = Console()

DEFAULT_SYNC_THREADS = 4


@track_command("sync")
def sync(
    *,
    provider: Annotated[
        list[str] | None,
        Parameter(
            name=["-p", "--provider", "--providers"],
            help=f"Provider(s) to sync. Use `-p provider:name` to sync a specific connection (e.g. databases:my-db). Or just `-p databases` to sync all connections. Options: {', '.join(PROVIDER_CHOICES)} (aliases: repo/repos/repository, db/dbs/database).",
        ),
    ] = None,
    threads: Annotated[
        int | None,
        Parameter(
            name=["-t", "--threads"],
            help="Number of worker threads to use for sync. Overrides `threads` in nao_config.yaml.",
        ),
    ] = None,
    select: Annotated[
        list[str] | None,
        Parameter(
            name=["-s", "--select"],
            help="Sync only the given schemas/tables without deleting the rest. "
            "Use `schema` to select a whole schema or `schema.table` for one table "
            "(glob wildcards allowed, e.g. `analytics.dim_*`). Applied on top of include/exclude. "
            "Combine with `-p databases:my-db` to also skip connecting to your other databases.",
        ),
    ] = None,
    output_dirs: Annotated[dict[str, str] | None, Parameter(show=False)] = None,
    _providers: Annotated[list[ProviderSelection] | None, Parameter(show=False)] = None,
    render_templates: bool = True,
):
    """Sync resources using configured providers.

    Creates folder structures based on each provider's default output directory:
      - repos/<repo_name>/         (git repositories)
      - databases/<type>/<connection>/<dataset>/<table>/*.md  (database schemas)

    After syncing providers, renders any Jinja templates (*.j2 files) found in
    the project directory, making the `nao` context object available for
    accessing provider data.

    Use `--select schema` or `--select schema.table` to refresh only part of a
    database without deleting previously-synced tables outside the selection.
    Pair it with `--provider databases:my-db` to scope the run to one connection:

      nao sync -p databases:my-warehouse -s analytics.orders
    """
    console.print("\n[bold cyan]🔄 nao sync[/bold cyan]\n")

    # Sync only reads the provider sections it runs (databases, repos, notion,
    # confluence, obsidian): an integration block that fails validation — typically an unset
    # env('...') secret for llm or slack — is dropped with a warning instead of
    # failing a run that never touches it.
    config = _load_config(allow_missing_file_references=True)

    project_path = Path.cwd()

    console.print(f"[dim]Project:[/dim] {config.project_name}")

    resolved_threads = threads if threads is not None else config.threads or DEFAULT_SYNC_THREADS
    if resolved_threads < 1:
        console.print("[red]Error:[/red] threads must be greater than or equal to 1")
        sys.exit(1)
    console.print(f"[dim]Threads:[/dim] {resolved_threads}")

    # Resolve providers: CLI names > programmatic providers > all providers
    if provider:
        try:
            active_providers = get_providers_by_names(provider)
        except ValueError as e:
            console.print(f"[red]Error:[/red] {escape(str(e))}")
            sys.exit(1)
    elif _providers is not None:
        active_providers = _providers
    else:
        active_providers = get_all_providers()

    config_predates_repositories = bool(config.file_references)
    if config_predates_repositories:
        active_providers = sorted(active_providers, key=_runs_after_repositories)

    if select and not any(isinstance(s.provider, DatabaseSyncProvider) for s in active_providers):
        console.print("[yellow]Warning:[/yellow] --select only applies to the databases provider; ignoring it here.")

    output_dirs = output_dirs or {}

    # Run each provider
    results: list[SyncResult] = []
    for selection in active_providers:
        sync_provider = selection.provider
        connection_filter = selection.connection_name
        if config_predates_repositories and _runs_after_repositories(selection):
            config = _load_config(allow_missing_file_references=False)
            config_predates_repositories = False

        # Get output directory (custom or default)
        output_dir = output_dirs.get(sync_provider.name, sync_provider.default_output_dir)
        output_path = Path(output_dir)

        try:
            sync_provider.pre_sync(config, output_path)

            if not sync_provider.should_sync(config):
                continue

            # Get items and filter by connection name if specified
            items = sync_provider.get_items(config)
            if connection_filter:
                items = [item for item in items if getattr(item, "name", None) == connection_filter]
                if not items:
                    console.print(
                        f"[yellow]Warning:[/yellow] No connection named '{connection_filter}' found for {sync_provider.name}"
                    )
                    continue

            sync_kwargs: dict[str, Any] = {"project_path": project_path, "threads": resolved_threads}
            if isinstance(sync_provider, DatabaseSyncProvider):
                sync_kwargs["select"] = select

            result = sync_provider.sync(items, output_path, **sync_kwargs)
            results.append(result)
        except Exception as e:
            # Capture error but continue with other providers
            results.append(SyncResult.from_error(sync_provider.name, e))
            console.print(
                f"  [yellow]⚠[/yellow] {sync_provider.emoji} {sync_provider.name}: [red]{escape(str(e))}[/red]"
            )

    # Render user Jinja templates
    template_result = None
    if render_templates:
        if config_predates_repositories:
            config = _load_config(allow_missing_file_references=False)
        console.print("\n[bold cyan]📝 Rendering templates[/bold cyan]\n")
        template_result = render_all_templates(project_path, config, console)

    # Separate successful and failed results
    successful_results = [r for r in results if r.success]
    failed_results = [r for r in results if not r.success]

    # Print summary with appropriate status
    if failed_results:
        if successful_results:
            console.print("\n[bold yellow]⚠ Sync Completed with Errors[/bold yellow]\n")
        else:
            console.print("\n[bold red]✗ Sync Failed[/bold red]\n")
    else:
        console.print("\n[bold green]✓ Sync Complete[/bold green]\n")

    has_results = False

    # Show successful syncs
    for result in successful_results:
        if result.items_synced > 0:
            has_results = True
            console.print(f"  [dim]{result.provider_name}:[/dim] {result.get_summary()}")

    # Show template results
    if template_result and (template_result.templates_rendered > 0 or template_result.templates_failed > 0):
        has_results = True
        console.print(f"  [dim]Templates:[/dim] {template_result.get_summary()}")

    # Show errors section if any
    if failed_results:
        has_results = True
        console.print("\n  [bold red]Errors:[/bold red]")
        for result in failed_results:
            console.print(f"    [red]•[/red] {result.provider_name}: {escape(result.error or '')}")

    if not has_results:
        console.print("  [dim]Nothing to sync[/dim]")

    console.print()

    # Exit with error code if any provider or template failed
    has_failures = bool(failed_results) or (template_result and template_result.templates_failed > 0)
    if has_failures:
        sys.exit(1)


def _load_config(*, allow_missing_file_references: bool) -> NaoConfig:
    """A `from_file` value may live in a repository that this run syncs.

    The first load allows its file to be missing, repositories are synced before the other
    providers, and the config is then loaded again for them, strictly this time.
    """
    config = NaoConfig.try_load(
        resolve_project_path(),
        exit_on_error=True,
        drop_invalid_optional_sections=True,
        allow_missing_file_references=allow_missing_file_references,
    )
    assert config is not None  # Help type checker after exit_on_error=True
    return config


def _runs_after_repositories(selection: ProviderSelection) -> bool:
    return not isinstance(selection.provider, RepositorySyncProvider)


__all__ = ["sync"]
