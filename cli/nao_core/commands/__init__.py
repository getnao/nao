from __future__ import annotations

from importlib import import_module
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from nao_core.commands.chat import chat
    from nao_core.commands.debug import debug
    from nao_core.commands.deploy import deploy
    from nao_core.commands.docs import docs
    from nao_core.commands.group import group, groups
    from nao_core.commands.init import init
    from nao_core.commands.login import login, logout
    from nao_core.commands.migrate import migrate
    from nao_core.commands.reset_password import reset_password
    from nao_core.commands.skills import skills
    from nao_core.commands.sync import sync
    from nao_core.commands.test import test
    from nao_core.commands.upgrade import upgrade

_COMMAND_MODULES: dict[str, tuple[str, str]] = {
    "chat": ("nao_core.commands.chat", "chat"),
    "debug": ("nao_core.commands.debug", "debug"),
    "deploy": ("nao_core.commands.deploy", "deploy"),
    "docs": ("nao_core.commands.docs", "docs"),
    "group": ("nao_core.commands.group", "group"),
    "groups": ("nao_core.commands.group", "groups"),
    "init": ("nao_core.commands.init", "init"),
    "login": ("nao_core.commands.login", "login"),
    "logout": ("nao_core.commands.login", "logout"),
    "migrate": ("nao_core.commands.migrate", "migrate"),
    "reset_password": ("nao_core.commands.reset_password", "reset_password"),
    "skills": ("nao_core.commands.skills", "skills"),
    "sync": ("nao_core.commands.sync", "sync"),
    "test": ("nao_core.commands.test", "test"),
    "upgrade": ("nao_core.commands.upgrade", "upgrade"),
}


def __getattr__(name: str) -> Any:
    target = _COMMAND_MODULES.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module_name, attr_name = target
    value = getattr(import_module(module_name), attr_name)
    globals()[name] = value
    return value


__all__ = [
    "chat",
    "debug",
    "deploy",
    "docs",
    "group",
    "groups",
    "init",
    "login",
    "logout",
    "migrate",
    "reset_password",
    "skills",
    "sync",
    "test",
    "upgrade",
]
