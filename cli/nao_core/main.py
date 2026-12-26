import json
import sys

from dotenv import find_dotenv, load_dotenv

load_dotenv(find_dotenv(usecwd=True))

from cyclopts import App, CycloptsError  # noqa: E402

from nao_core import __version__  # noqa: E402
from nao_core.version import check_for_updates  # noqa: E402

app = App(version=__version__)

app.command("nao_core.commands.chat:chat", name="chat", help="Start the nao chat UI.")
app.command(
    "nao_core.commands.debug:debug",
    name="debug",
    help="Test connectivity to configured databases and LLMs.",
)
app.command(
    "nao_core.commands.deploy:deploy",
    name="deploy",
    help="Deploy project context to a remote nao instance.",
)
app.command(
    "nao_core.commands.docs:docs",
    name="docs",
    help="Open nao official documentation in your browser",
)
app.command(
    "nao_core.commands.group:group",
    name="group",
    help="Validate or format groups.yaml in the current project.",
)
app.command(
    "nao_core.commands.group:groups",
    name="groups",
    help="Alias of `nao group`.",
)
app.command("nao_core.commands.init:init", name="init", help="Initialize a new nao project.")
app.command("nao_core.commands.login:login", name="login", help="Log in to nao from your browser.")
app.command(
    "nao_core.commands.login:logout",
    name="logout",
    help="Log out of nao and revoke the stored session.",
)
app.command("nao_core.commands.migrate:migrate", name="migrate")
app.command(
    "nao_core.commands.reset_password:reset_password",
    name="reset-password",
    help="Reset a local nao user's password.",
)
app.command(
    "nao_core.commands.skills:skills",
    name="skills",
    help="Install and manage agent skills via `npx skills`.",
)
app.command(
    "nao_core.commands.sync:sync",
    name="sync",
    help="Sync resources using configured providers.",
)
app.command("nao_core.commands.test:test", name="test", help="Run and explore nao tests.")
app.command(
    "nao_core.commands.upgrade:upgrade",
    name="upgrade",
    help="Upgrade nao-core to the latest version.",
)


def main():
    arguments = sys.argv[1:]
    is_metabase_json_command = _is_metabase_json_command(arguments)
    if len(sys.argv) == 1:
        from nao_core.branding import banner, should_show_banner
        from nao_core.ui import console

        if should_show_banner():
            banner(console, __version__)
    if not is_metabase_json_command:
        check_for_updates()
        app()
        return
    try:
        app(arguments, exit_on_error=False, print_error=False)
    except CycloptsError as error:
        print(json.dumps({"success": False, "error": str(error)}, ensure_ascii=False, separators=(",", ":")))
        raise SystemExit(1) from error


def _is_metabase_json_command(arguments: list[str]) -> bool:
    return arguments[:2] == ["migrate", "metabase"] and "--json" in arguments


if __name__ == "__main__":
    main()
