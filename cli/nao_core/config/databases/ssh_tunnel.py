from __future__ import annotations

import inspect
import ipaddress
import logging
import socket
from contextlib import suppress
from io import StringIO
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, cast

from pydantic import BaseModel, Field, model_validator

from nao_core.cloud import is_nao_cloud
from nao_core.deps import require_dependency

if TYPE_CHECKING:
    from ibis import BaseBackend
    from paramiko import PKey
    from sshtunnel import SSHTunnelForwarder

logger = logging.getLogger(__name__)

_SSH_KEX_DISABLED_ALGORITHMS: dict[str, list[str]] = {
    "kex": [
        "curve25519-sha256",
        "curve25519-sha256@libssh.org",
        "ecdh-sha2-nistp256",
        "ecdh-sha2-nistp521",
        "diffie-hellman-group14-sha256",
        "diffie-hellman-group16-sha512",
        "diffie-hellman-group18-sha512",
        "diffie-hellman-group-exchange-sha256",
    ],
}


class SSHTunnelConfig(BaseModel):
    ssh_host: str = Field(description="SSH bastion host")
    ssh_port: int = Field(default=22, ge=1, le=65535, description="SSH bastion port")
    ssh_username: str = Field(description="SSH username")
    ssh_private_key_path: str | None = Field(
        default=None,
        description="Path to an SSH private key (not available on nao Cloud)",
    )
    ssh_private_key: str | None = Field(
        default=None,
        description="SSH private key contents",
        repr=False,
    )
    ssh_private_key_passphrase: str | None = Field(
        default=None,
        description="SSH private key passphrase",
        repr=False,
    )
    ssh_host_key: str | None = Field(
        default=None,
        description=(
            "Expected SSH bastion host key as one OpenSSH known_hosts line. "
            "Required with ssh_private_key; without it, a tunnel using ssh_private_key_path does not verify the bastion"
        ),
    )

    @model_validator(mode="after")
    def validate_private_key_source(self) -> SSHTunnelConfig:
        sources = [self.ssh_private_key_path, self.ssh_private_key]
        if sum(bool(source) for source in sources) != 1:
            raise ValueError("Exactly one of ssh_private_key_path or ssh_private_key is required")
        return self


def connect_through_ssh_tunnel(
    tunnel_config: SSHTunnelConfig | None,
    remote_host: str,
    remote_port: int,
    connect: Callable[[str, int], BaseBackend],
    dependency_extra: str,
) -> BaseBackend:
    if tunnel_config is None:
        return connect(remote_host, remote_port)
    tunnel = _create_ssh_tunnel(
        tunnel_config,
        remote_host,
        remote_port,
        dependency_extra,
    )
    try:
        tunnel.start()
        connection = connect("127.0.0.1", tunnel.local_bind_port)
    except BaseException:
        with suppress(Exception):
            tunnel.stop()
        raise
    return cast("BaseBackend", _TunneledBackend(connection, tunnel))


def _create_ssh_tunnel(
    config: SSHTunnelConfig,
    remote_host: str,
    remote_port: int,
    dependency_extra: str,
) -> SSHTunnelForwarder:
    _check_cloud_key_source(config)
    _check_host_key_policy(config)
    bastion_address = _resolve_bastion_address(config.ssh_host)

    require_dependency(
        "sshtunnel",
        dependency_extra,
        "for SSH tunnel connections",
    )
    from sshtunnel import SSHTunnelForwarder

    _require_hybrid_kex()
    host_key = _parse_ssh_host_key(config.ssh_host_key, dependency_extra) if config.ssh_host_key else None
    forwarder_cls = _kex_restricted_forwarder(SSHTunnelForwarder)

    return cast(
        "SSHTunnelForwarder",
        forwarder_cls(
            (bastion_address, config.ssh_port),
            ssh_username=config.ssh_username,
            ssh_pkey=_load_private_key(config, dependency_extra),
            ssh_private_key_password=(config.ssh_private_key_passphrase if config.ssh_private_key_path else None),
            ssh_host_key=host_key,
            remote_bind_address=(remote_host, remote_port),
            local_bind_address=("127.0.0.1", 0),
            disabled_algorithms=_SSH_KEX_DISABLED_ALGORITHMS,
        ),
    )


def _require_hybrid_kex() -> None:
    try:
        from paramiko.kex_mlkem import KexMLKEM768X25519
    except ImportError as error:
        raise RuntimeError("Database SSH tunnels need Paramiko 5.1 or newer for mlkem768x25519-sha256") from error
    if not KexMLKEM768X25519.is_available():
        raise RuntimeError("Database SSH tunnels need mlkem768x25519-sha256 from a cryptography build with ML-KEM")


def _kex_restricted_forwarder(forwarder_cls: Any) -> Any:
    if not inspect.isclass(forwarder_cls):
        return forwarder_cls

    class KexRestrictedForwarder(forwarder_cls):
        def __init__(self, *args: Any, disabled_algorithms: dict[str, list[str]] | None = None, **kwargs: Any):
            self._disabled_algorithms = disabled_algorithms
            super().__init__(*args, **kwargs)

        def _get_transport(self) -> Any:
            transport = super()._get_transport()
            if self._disabled_algorithms is not None:
                transport.disabled_algorithms = self._disabled_algorithms
            return transport

    return KexRestrictedForwarder


def _check_cloud_key_source(config: SSHTunnelConfig) -> None:
    if is_nao_cloud() and config.ssh_private_key_path:
        raise ValueError("nao Cloud cannot read SSH key files: paste the key in ssh_tunnel.ssh_private_key instead")


def _check_host_key_policy(config: SSHTunnelConfig) -> None:
    """Configs written before host key verification only used key files, so they keep connecting unverified."""
    if config.ssh_host_key:
        return
    if config.ssh_private_key:
        raise ValueError("ssh_tunnel.ssh_host_key is required with a pasted private key")
    logger.warning(
        "ssh_tunnel.ssh_host_key is not set, so the SSH bastion %s is not verified. "
        "Add the matching line from `ssh-keyscan -p %s %s` to your config.",
        config.ssh_host,
        config.ssh_port,
        config.ssh_host,
    )


def _resolve_bastion_address(host: str) -> str:
    """On nao Cloud the bastion must be public. Connecting to the checked address, not the name, closes DNS rebinding."""
    if not is_nao_cloud():
        return host
    addresses = _resolve_addresses(host)
    if not addresses or any(_is_internal_address(address) for address in addresses):
        raise ValueError(f"nao Cloud cannot connect to the SSH bastion {host!r}: use its public host name or address")
    return addresses[0]


def _resolve_addresses(host: str) -> list[str]:
    try:
        results = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as error:
        raise ValueError(f"Cannot resolve the SSH bastion {host!r}") from error
    return list(dict.fromkeys(str(result[4][0]).split("%")[0] for result in results))


def _is_internal_address(address: str) -> bool:
    """A 6to4 address routes to the IPv4 address it carries, which older Pythons do not check."""
    ip = ipaddress.ip_address(address)
    if isinstance(ip, ipaddress.IPv6Address) and ip.sixtofour:
        ip = ip.sixtofour
    return not ip.is_global or ip.is_multicast or ip.is_reserved


def _load_private_key(config: SSHTunnelConfig, dependency_extra: str) -> str | PKey:
    if config.ssh_private_key_path:
        return str(Path(config.ssh_private_key_path).expanduser())
    assert config.ssh_private_key is not None
    return _parse_private_key(
        config.ssh_private_key,
        config.ssh_private_key_passphrase,
        dependency_extra,
    )


def _parse_private_key(private_key: str, passphrase: str | None, dependency_extra: str) -> PKey:
    require_dependency(
        "paramiko",
        dependency_extra,
        "for SSH private key authentication",
    )
    from paramiko import ECDSAKey, Ed25519Key, RSAKey, SSHException
    from paramiko.ssh_exception import PasswordRequiredException

    last_error: Exception | None = None
    for key_type in (Ed25519Key, ECDSAKey, RSAKey):
        try:
            return key_type.from_private_key(
                StringIO(private_key),
                password=passphrase,
            )
        except PasswordRequiredException as error:
            if not passphrase:
                raise ValueError("The SSH private key requires a passphrase") from error
            last_error = error
        except (SSHException, ValueError) as error:
            last_error = error
    raise ValueError("The SSH private key is invalid or its passphrase is incorrect") from last_error


def _parse_ssh_host_key(host_key: str, dependency_extra: str) -> PKey:
    require_dependency(
        "paramiko",
        dependency_extra,
        "for SSH host key verification",
    )
    from paramiko import SSHException
    from paramiko.hostkeys import HostKeyEntry, InvalidHostKey

    lines = [line.strip() for line in host_key.splitlines() if line.strip() and not line.lstrip().startswith("#")]

    if len(lines) != 1:
        raise ValueError("Exactly one SSH bastion host key is required")

    try:
        entry = HostKeyEntry.from_line(lines[0])
    except (InvalidHostKey, SSHException, ValueError) as error:
        raise ValueError("The SSH bastion host key is invalid") from error

    if entry is None or entry.key is None:
        raise ValueError("The SSH bastion host key is invalid")

    return entry.key


class _TunneledBackend:
    def __init__(
        self,
        connection: BaseBackend,
        tunnel: SSHTunnelForwarder,
    ):
        self._connection = connection
        self._tunnel = tunnel
        self._disconnected = False

    def disconnect(self) -> None:
        if self._disconnected:
            return
        self._disconnected = True
        try:
            self._connection.disconnect()
        finally:
            self._tunnel.stop()

    def __getattr__(self, name: str) -> Any:
        return getattr(self._connection, name)
