from __future__ import annotations

from typing import Literal

from pydantic import Field

from nao_core.config.exceptions import InitError
from nao_core.ui import ask_text

from .trino import TrinoConfig

GALAXY_HOST_SUFFIX = ".galaxy.starburst.io"


class StarburstConfig(TrinoConfig):
    """Starburst Galaxy or Starburst Enterprise configuration, served through the Trino driver."""

    type: Literal["starburst"] = "starburst"  # type: ignore[assignment]
    host: str = Field(description="Starburst cluster host, e.g. `my-cluster.trino.galaxy.starburst.io`")
    port: int = Field(default=443, description="Starburst cluster port")
    user: str = Field(description="Username. Starburst Galaxy expects `email/role`, e.g. `me@company.com/accountadmin`")
    http_scheme: Literal["http", "https"] = Field(
        default="https",
        description="HTTP scheme used to reach the cluster. Starburst Galaxy only accepts 'https'.",
    )

    @classmethod
    def promptConfig(cls) -> "StarburstConfig":
        """Interactively prompt the user for Starburst configuration."""
        name = ask_text("Connection name:", default="starburst") or "starburst"
        host = ask_text("Host (e.g. my-cluster.trino.galaxy.starburst.io):", required_field=True)
        use_https = (ask_text("Use HTTPS (y/n):", default="y") or "y").strip().lower().startswith("y")
        http_scheme: Literal["http", "https"] = "https" if use_https else "http"
        default_port = _default_port(host or "", use_https)
        port_str = ask_text("Port:", default=default_port) or default_port
        if not port_str.isdigit():
            raise InitError("Port must be a valid integer.")

        catalog = ask_text("Catalog name:", required_field=True)
        user = ask_text("Username (Galaxy: email/role):", required_field=True)
        password = ask_text("Password (optional for unsecured clusters):", password=True) or None
        schema_name = ask_text("Default schema (optional):")

        return StarburstConfig(
            name=name,
            host=host,  # type: ignore[arg-type]
            port=int(port_str),
            catalog=catalog,  # type: ignore[arg-type]
            user=user,  # type: ignore[arg-type]
            password=password,
            schema_name=schema_name,
            http_scheme=http_scheme,
        )

    def check_connection(self) -> tuple[bool, str]:
        """Test connectivity to Starburst, pointing Galaxy users at the expected username shape."""
        connected, message = super().check_connection()
        if connected or not self._is_galaxy_user_missing_role():
            return connected, message
        return (
            False,
            f"{message} (Starburst Galaxy usernames look like `email/role`, e.g. `me@company.com/accountadmin`)",
        )

    def _is_galaxy_user_missing_role(self) -> bool:
        return self.host.endswith(GALAXY_HOST_SUFFIX) and "/" not in self.user


def _default_port(host: str, use_https: bool) -> str:
    if not use_https:
        return "8080"
    return "443" if host.endswith(GALAXY_HOST_SUFFIX) else "8443"
