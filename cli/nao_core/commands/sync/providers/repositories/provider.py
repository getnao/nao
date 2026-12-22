"""Repository sync provider implementation."""

import os
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import lru_cache
from pathlib import Path
from typing import Any

from rich.console import Console
from rich.markup import escape

from nao_core.commands.sync.cleanup import cleanup_stale_repos, cleanup_stale_targets
from nao_core.config import NaoConfig
from nao_core.config.repos import RepoConfig, RepoTarget
from nao_core.ui import UI

from ..base import SyncProvider, SyncResult

console = Console()


def clone_or_pull_repo(repo: RepoConfig, base_path: Path) -> bool:
    """Clone a repository and strip .git/ so files are tracked as regular content."""
    repo_path = base_path / repo.name
    tmp_path = base_path / f"{repo.name}.tmp"

    try:
        # Guard against path traversal via malicious repo.name (e.g. "../other")
        if not repo_path.resolve().is_relative_to(base_path.resolve()):
            UI.print(f"  [yellow]⚠[/yellow] Invalid repo path: {escape(repo.name)}")
            return False

        action = "Re-cloning" if repo_path.exists() else "Cloning"
        UI.print(f"  [dim]{action}[/dim] {escape(repo.name)}")

        if tmp_path.exists():
            shutil.rmtree(tmp_path)

        cmd = ["git", "clone", "--depth", "1", "--single-branch"]
        if repo.branch:
            cmd.extend(["-b", repo.branch])
        if repo.url:
            cmd.extend([repo.url, str(tmp_path)])

        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            check=False,
        )

        if result.returncode != 0:
            UI.print(f"  [yellow]⚠[/yellow] Failed to clone {escape(repo.name)}: {result.stderr.strip()}")
            shutil.rmtree(tmp_path, ignore_errors=True)
            return False

        # Strip .git/ so parent repo tracks files as regular content, not a gitlink
        git_dir = tmp_path / ".git"
        if git_dir.exists():
            shutil.rmtree(git_dir)

        _filter_repo_files(tmp_path, repo.include, repo.exclude)
        _move_targets(repo, tmp_path, base_path.parent)

        # Atomic swap: only replace existing repo after successful clone
        if repo_path.exists():
            shutil.rmtree(repo_path)
        tmp_path.rename(repo_path)

        return True

    except Exception as e:
        UI.print(f"  [yellow]⚠[/yellow] Error syncing {escape(repo.name)}: {e}")
        shutil.rmtree(tmp_path, ignore_errors=True)
        return False


def _move_targets(repo: RepoConfig, synced_folder: Path, project_path: Path) -> None:
    """Move each target folder of the synced repository to its own folder of the project, replacing it whole.

    Every source is checked before any target is replaced, so a missing one leaves the project untouched.
    """
    sources = [_target_source(repo, synced_folder, target) for target in repo.targets]
    for source, target in zip(sources, repo.targets, strict=True):
        destination = _target_destination(project_path, target)
        _remove_path(destination)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(source, destination)
    if repo.targets:
        _prune_empty_dirs(synced_folder)


def _target_source(repo: RepoConfig, synced_folder: Path, target: RepoTarget) -> Path:
    source = synced_folder / target.source
    if source.is_symlink() or not source.is_dir() or not source.resolve().is_relative_to(synced_folder.resolve()):
        raise ValueError(f"'{target.source}' is not a folder of {repo.name} once include and exclude are applied")
    return source


def _target_destination(project_path: Path, target: RepoTarget) -> Path:
    destination = project_path / target.target
    if not destination.parent.resolve().is_relative_to(project_path.resolve()):
        raise ValueError(f"target '{target.target}' leads outside the project")
    return destination


def _remove_path(path: Path) -> None:
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.is_dir():
        shutil.rmtree(path)


@lru_cache(maxsize=256)
def _glob_to_regex(pattern: str) -> re.Pattern[str]:
    """Convert a path-aware glob pattern to a compiled regex.

    Handles ** as zero-or-more directory levels. Segments are split on /
    so that * only matches within a single path component.
    """
    segments = pattern.split("/")
    regex_parts: list[str] = []

    for i, seg in enumerate(segments):
        if seg == "**":
            if i == len(segments) - 1:
                regex_parts.append(".*")
            else:
                regex_parts.append("(?:.+/)?")
        else:
            part = ""
            for ch in seg:
                if ch == "*":
                    part += "[^/]*"
                elif ch == "?":
                    part += "[^/]"
                elif ch in r"\.[{()+^$|":
                    part += "\\" + ch
                else:
                    part += ch
            regex_parts.append(part + ("/" if i < len(segments) - 1 else ""))

    return re.compile("^" + "".join(regex_parts) + "$")


def _compile_patterns(patterns: list[str]) -> list[tuple[bool, re.Pattern[str]]]:
    return [("/" in pattern, _glob_to_regex(pattern)) for pattern in patterns]


def _matches_compiled(
    relative_path: str,
    include: list[tuple[bool, re.Pattern[str]]],
    exclude: list[tuple[bool, re.Pattern[str]]],
) -> bool:
    filename = relative_path.rsplit("/", 1)[-1] if "/" in relative_path else relative_path
    if include:
        if not any(regex.match(relative_path if has_slash else filename) is not None for has_slash, regex in include):
            return False

    if exclude:
        if any(regex.match(relative_path if has_slash else filename) is not None for has_slash, regex in exclude):
            return False

    return True


def _matches_single_pattern(relative_path: str, pattern: str) -> bool:
    """Match a single glob pattern against a relative file path.

    Patterns without / are matched against the filename only (any depth).
    Patterns with / are matched against the full path with ** support.
    """
    if "/" not in pattern:
        filename = relative_path.rsplit("/", 1)[-1] if "/" in relative_path else relative_path
        return _glob_to_regex(pattern).match(filename) is not None
    return _glob_to_regex(pattern).match(relative_path) is not None


def _matches_patterns(relative_path: str, include: list[str], exclude: list[str]) -> bool:
    """Check if a relative file path matches include/exclude glob patterns."""
    return _matches_compiled(relative_path, _compile_patterns(include), _compile_patterns(exclude))


def _filter_repo_files(repo_dir: Path, include: list[str], exclude: list[str]) -> None:
    """Remove files under repo_dir that do not match the include/exclude globs."""
    if not include and not exclude:
        return

    compiled_include = _compile_patterns(include)
    compiled_exclude = _compile_patterns(exclude)
    root_str = str(repo_dir)

    for dirpath, dirnames, filenames in os.walk(root_str, topdown=False, followlinks=False):
        rel_dir = os.path.relpath(dirpath, root_str)
        prefix = "" if rel_dir == "." else rel_dir.replace(os.sep, "/") + "/"

        for filename in filenames:
            if not _matches_compiled(prefix + filename, compiled_include, compiled_exclude):
                os.unlink(os.path.join(dirpath, filename))

        for dirname in dirnames:
            full_dir = os.path.join(dirpath, dirname)
            if os.path.islink(full_dir) and not _matches_compiled(prefix + dirname, compiled_include, compiled_exclude):
                os.unlink(full_dir)

        if dirpath != root_str and not os.listdir(dirpath):
            os.rmdir(dirpath)


def _prune_empty_dirs(root: Path) -> None:
    """Remove empty directories under root, deepest first, keeping root itself."""
    for dir_path in sorted(
        (p for p in root.rglob("*") if p.is_dir() and not p.is_symlink()),
        key=lambda p: len(p.parts),
        reverse=True,
    ):
        if not any(dir_path.iterdir()):
            dir_path.rmdir()


def sync_local_repo(repo: RepoConfig, base_path: Path) -> bool:
    """Sync a local path repository by copying matching files."""
    assert repo.local_path is not None

    source_path = Path(repo.local_path).resolve()
    repo_path = base_path / repo.name

    try:
        if not source_path.exists():
            UI.print(f"  [yellow]⚠[/yellow] Local path does not exist: {source_path}")
            return False

        if not source_path.is_dir():
            UI.print(f"  [yellow]⚠[/yellow] Local path is not a directory: {source_path}")
            return False

        UI.print(f"  [dim]Syncing local path[/dim] {escape(repo.name)} [dim]from[/dim] {source_path}")

        if repo_path.exists():
            shutil.rmtree(repo_path)

        has_filters = bool(repo.include or repo.exclude)

        if not has_filters:
            # Skip .git/ so a source that happens to be a git checkout doesn't turn
            # repo_path into a nested repo (which git records as a gitlink, not files).
            shutil.copytree(
                source_path,
                repo_path,
                dirs_exist_ok=True,
                ignore=shutil.ignore_patterns(".git"),
            )
        else:
            compiled_include = _compile_patterns(repo.include)
            compiled_exclude = _compile_patterns(repo.exclude)
            repo_path.mkdir(parents=True, exist_ok=True)
            source_str = str(source_path)

            for dirpath, dirnames, filenames in os.walk(source_str):
                if ".git" in dirnames:
                    dirnames.remove(".git")
                rel_dir = os.path.relpath(dirpath, source_str)
                prefix = "" if rel_dir == "." else rel_dir.replace(os.sep, "/") + "/"

                for filename in filenames:
                    if filename == ".git":
                        continue
                    src_file = os.path.join(dirpath, filename)
                    if not os.path.isfile(src_file):
                        continue
                    relative = prefix + filename
                    if not _matches_compiled(relative, compiled_include, compiled_exclude):
                        continue

                    dest = repo_path / relative
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src_file, dest)

        _move_targets(repo, repo_path, base_path.parent)
        return True

    except Exception as e:
        UI.print(f"  [yellow]⚠[/yellow] Error syncing local path {escape(repo.name)}: {e}")
        return False


def sync_repo(repo: RepoConfig, base_path: Path) -> bool:
    """Sync a single repository — dispatches to git clone/pull or local copy."""
    if repo.is_local:
        return sync_local_repo(repo, base_path)
    return clone_or_pull_repo(repo, base_path)


class RepositorySyncProvider(SyncProvider):
    """Provider for syncing repositories (git and local path)."""

    @property
    def name(self) -> str:
        return "Repositories"

    @property
    def emoji(self) -> str:
        return "📦"

    @property
    def default_output_dir(self) -> str:
        return "repos"

    def pre_sync(self, config: NaoConfig, output_path: Path) -> None:
        cleanup_stale_repos(config.repos, output_path, verbose=True)
        cleanup_stale_targets(config.repos, output_path, verbose=True)

    def get_items(self, config: NaoConfig) -> list[RepoConfig]:
        return config.repos

    def sync(
        self,
        items: list[Any],
        output_path: Path,
        project_path: Path | None = None,
        *,
        threads: int = 1,
    ) -> SyncResult:
        if not items:
            return SyncResult(provider_name=self.name, items_synced=0)

        output_path.mkdir(parents=True, exist_ok=True)
        success_count = 0
        failed_repositories: list[str] = []

        UI.print(f"\n[bold cyan]{self.emoji} Syncing {self.name}[/bold cyan]")
        UI.print(f"[dim]Location:[/dim] {output_path.absolute()}\n")

        if threads <= 1 or len(items) == 1:
            for repo in items:
                if sync_repo(repo, output_path):
                    success_count += 1
                    UI.print(f"  [green]✓[/green] {escape(repo.name)}")
                else:
                    failed_repositories.append(repo.name)
        else:
            UI.print(f"[dim]Threads:[/dim] {threads}\n")
            with ThreadPoolExecutor(max_workers=min(threads, len(items))) as executor:
                futures = {executor.submit(sync_repo, repo, output_path): repo for repo in items}
                for future in as_completed(futures):
                    repo = futures[future]
                    try:
                        if future.result():
                            success_count += 1
                            UI.print(f"  [green]✓[/green] {escape(repo.name)}")
                        else:
                            failed_repositories.append(repo.name)
                    except Exception as e:
                        failed_repositories.append(repo.name)
                        UI.print(f"  [yellow]⚠[/yellow] Error syncing {escape(repo.name)}: {e}")

        error = None
        if failed_repositories:
            failed_names = ", ".join(sorted(failed_repositories))
            repository_label = "repository" if len(failed_repositories) == 1 else "repositories"
            error = f"Failed to sync {len(failed_repositories)} {repository_label}: {failed_names}"

        return SyncResult(provider_name=self.name, items_synced=success_count, error=error)
