import socket
import threading
from contextlib import ExitStack
from io import StringIO
from types import ModuleType
from unittest.mock import MagicMock, patch

import paramiko
import pytest
from paramiko import RSAKey, ServerInterface
from pydantic import ValidationError

from nao_core.config.databases import ssh_tunnel
from nao_core.config.databases.ssh_tunnel import SSHTunnelConfig, connect_through_ssh_tunnel


@pytest.mark.parametrize(
    ("private_key_path", "private_key", "is_valid"),
    [
        ("/keys/id_ed25519", None, True),
        (None, "private-key-contents", True),
        (None, None, False),
        ("/keys/id_ed25519", "private-key-contents", False),
    ],
)
def test_requires_exactly_one_private_key_source(
    private_key_path: str | None,
    private_key: str | None,
    is_valid: bool,
):
    values = {
        "ssh_host": "bastion.example.com",
        "ssh_username": "nao",
        "ssh_private_key_path": private_key_path,
        "ssh_private_key": private_key,
    }

    if is_valid:
        config = SSHTunnelConfig.model_validate(values)
        assert config.ssh_private_key_path == private_key_path
        assert config.ssh_private_key == private_key
        return

    with pytest.raises(ValidationError, match="Exactly one of ssh_private_key_path or ssh_private_key is required"):
        SSHTunnelConfig.model_validate(values)


def test_hides_private_key_secrets_from_repr():
    config = _tunnel_config(
        ssh_private_key_path=None,
        ssh_private_key="private-key-contents",
        ssh_private_key_passphrase="key-passphrase",
    )

    representation = repr(config)

    assert "private-key-contents" not in representation
    assert "key-passphrase" not in representation


def test_connects_directly_without_tunnel():
    connection = MagicMock()
    connect = MagicMock(return_value=connection)

    result = connect_through_ssh_tunnel(None, "redshift.internal", 5439, connect, "redshift")

    assert result is connection
    connect.assert_called_once_with("redshift.internal", 5439)


def test_routes_connection_through_tunnel_and_stops_once():
    tunnel = MagicMock(local_bind_port=43127)
    connection = MagicMock()
    connection.raw_sql.return_value = "query-result"
    connect = MagicMock(return_value=connection)

    with patch.object(ssh_tunnel, "_create_ssh_tunnel", return_value=tunnel):
        result = connect_through_ssh_tunnel(
            _tunnel_config(),
            "redshift.internal",
            5439,
            connect,
            "redshift",
        )

    tunnel.start.assert_called_once_with()
    connect.assert_called_once_with("127.0.0.1", 43127)
    assert getattr(result, "raw_sql")("SELECT 1") == "query-result"
    connection.raw_sql.assert_called_once_with("SELECT 1")

    result.disconnect()
    result.disconnect()

    connection.disconnect.assert_called_once_with()
    tunnel.stop.assert_called_once_with()


def test_stops_tunnel_when_database_connection_fails():
    tunnel = MagicMock(local_bind_port=43127)
    connect = MagicMock(side_effect=RuntimeError("connection failed"))

    with (
        patch.object(ssh_tunnel, "_create_ssh_tunnel", return_value=tunnel),
        pytest.raises(RuntimeError, match="connection failed"),
    ):
        connect_through_ssh_tunnel(
            _tunnel_config(),
            "redshift.internal",
            5439,
            connect,
            "redshift",
        )

    tunnel.start.assert_called_once_with()
    tunnel.stop.assert_called_once_with()


def test_stops_tunnel_when_start_fails():
    tunnel = MagicMock()
    tunnel.start.side_effect = RuntimeError("tunnel failed")
    connect = MagicMock()

    with (
        patch.object(ssh_tunnel, "_create_ssh_tunnel", return_value=tunnel),
        pytest.raises(RuntimeError, match="tunnel failed"),
    ):
        connect_through_ssh_tunnel(
            _tunnel_config(),
            "redshift.internal",
            5439,
            connect,
            "redshift",
        )

    connect.assert_not_called()
    tunnel.stop.assert_called_once_with()


def test_creates_forwarder_with_bastion_and_warehouse_addresses():
    forwarder = MagicMock()
    forwarder_class = MagicMock(return_value=forwarder)
    sshtunnel_module = ModuleType("sshtunnel")
    setattr(sshtunnel_module, "SSHTunnelForwarder", forwarder_class)
    private_key = MagicMock()
    host_key = MagicMock()
    config = _tunnel_config(
        ssh_private_key_path=None,
        ssh_private_key="private-key-contents",
        ssh_host_key="bastion.example.com ssh-ed25519 host-key",
    )

    with (
        patch.object(ssh_tunnel, "require_dependency") as require_dependency,
        patch.object(ssh_tunnel, "_load_private_key", return_value=private_key),
        patch.object(ssh_tunnel, "_parse_ssh_host_key", return_value=host_key) as parse_host_key,
        patch.dict("sys.modules", {"sshtunnel": sshtunnel_module}),
    ):
        result = ssh_tunnel._create_ssh_tunnel(config, "redshift.internal", 5439, "redshift")

    assert result is forwarder
    require_dependency.assert_called_once_with("sshtunnel", "redshift", "for SSH tunnel connections")
    parse_host_key.assert_called_once_with("bastion.example.com ssh-ed25519 host-key", "redshift")
    forwarder_class.assert_called_once_with(
        ("bastion.example.com", 22),
        ssh_username="nao",
        ssh_pkey=private_key,
        ssh_private_key_password=None,
        ssh_host_key=host_key,
        remote_bind_address=("redshift.internal", 5439),
        local_bind_address=("127.0.0.1", 0),
        disabled_algorithms=ssh_tunnel._SSH_KEX_DISABLED_ALGORITHMS,
    )


def test_forwarder_offers_hybrid_kex_then_nistp384(tmp_path, monkeypatch: pytest.MonkeyPatch):
    private_key = RSAKey.generate(1024)
    private_key_file = StringIO()
    private_key.write_private_key(private_key_file)
    key_path = tmp_path / "id_rsa"
    key_path.write_text(private_key_file.getvalue())
    client_socket, server_socket = socket.socketpair()
    transport_cls = paramiko.Transport

    def transport_over_socketpair(_sock, *args, **kwargs):
        return transport_cls(client_socket, *args, **kwargs)

    monkeypatch.setattr(paramiko, "Transport", transport_over_socketpair)
    monkeypatch.delenv("SSH_AUTH_SOCK", raising=False)
    transport = None
    try:
        forwarder = ssh_tunnel._create_ssh_tunnel(
            _tunnel_config(ssh_private_key_path=str(key_path)),
            "redshift.internal",
            5439,
            "redshift",
        )
        transport = forwarder._get_transport()
        assert transport.disabled_algorithms == ssh_tunnel._SSH_KEX_DISABLED_ALGORITHMS
        assert transport.preferred_kex == ("mlkem768x25519-sha256", "ecdh-sha2-nistp384")
    finally:
        if transport is not None:
            transport.close()
        client_socket.close()
        server_socket.close()


def test_bastion_negotiates_hybrid_kex(caplog: pytest.LogCaptureFixture):
    host_key = RSAKey.generate(1024)
    client_socket, server_socket = socket.socketpair()
    server = paramiko.Transport(server_socket)
    client = paramiko.Transport(
        client_socket,
        disabled_algorithms=ssh_tunnel._SSH_KEX_DISABLED_ALGORITHMS,
    )
    try:
        server.add_server_key(host_key)
        with caplog.at_level("DEBUG", logger="paramiko.transport"):
            server.start_server(event=threading.Event(), server=_AcceptPublicKey())
            client.connect(username="nao", pkey=host_key)
        assert client.is_authenticated()
        assert client.preferred_kex == ("mlkem768x25519-sha256", "ecdh-sha2-nistp384")
        assert "Kex: mlkem768x25519-sha256" in caplog.text
        assert "Kex: ecdh-sha2-nistp384" not in caplog.text
    finally:
        client.close()
        server.close()


@pytest.mark.parametrize(
    ("hide_kex_module", "message"),
    [
        (True, "Paramiko 5.1 or newer"),
        (False, "cryptography build with ML-KEM"),
    ],
)
def test_refuses_tunnel_when_hybrid_kex_is_unavailable(hide_kex_module: bool, message: str):
    forwarder_class = MagicMock()
    sshtunnel_module = ModuleType("sshtunnel")
    setattr(sshtunnel_module, "SSHTunnelForwarder", forwarder_class)
    modules: dict[str, object] = {"sshtunnel": sshtunnel_module}
    if hide_kex_module:
        modules["paramiko.kex_mlkem"] = None

    with ExitStack() as stack:
        stack.enter_context(patch.object(ssh_tunnel, "require_dependency"))
        stack.enter_context(patch.dict("sys.modules", modules))
        if not hide_kex_module:
            stack.enter_context(patch("paramiko.kex_mlkem.KexMLKEM768X25519.is_available", return_value=False))
        with pytest.raises(RuntimeError, match=message):
            ssh_tunnel._create_ssh_tunnel(_tunnel_config(), "redshift.internal", 5439, "redshift")

    forwarder_class.assert_not_called()


def test_rejects_pasted_private_key_without_bastion_host_key():
    config = _tunnel_config(ssh_private_key_path=None, ssh_private_key="private-key-contents")

    with (
        patch.object(ssh_tunnel, "require_dependency") as require_dependency,
        pytest.raises(ValueError, match="ssh_host_key is required with a pasted private key"),
    ):
        ssh_tunnel._create_ssh_tunnel(config, "redshift.internal", 5439, "redshift")

    require_dependency.assert_not_called()


def test_keeps_key_file_tunnel_without_bastion_host_key_unverified(caplog: pytest.LogCaptureFixture):
    forwarder_class = MagicMock()
    sshtunnel_module = ModuleType("sshtunnel")
    setattr(sshtunnel_module, "SSHTunnelForwarder", forwarder_class)

    with (
        patch.object(ssh_tunnel, "require_dependency"),
        patch.object(ssh_tunnel, "_parse_ssh_host_key") as parse_host_key,
        patch.dict("sys.modules", {"sshtunnel": sshtunnel_module}),
        caplog.at_level("WARNING", logger=ssh_tunnel.__name__),
    ):
        ssh_tunnel._create_ssh_tunnel(_tunnel_config(), "redshift.internal", 5439, "redshift")

    parse_host_key.assert_not_called()
    assert forwarder_class.call_args.kwargs["ssh_host_key"] is None
    assert "SSH bastion bastion.example.com is not verified" in caplog.text


@pytest.mark.parametrize(
    ("resolved_addresses", "is_allowed"),
    [
        (["52.10.20.30"], True),
        (["2a00:1450:4007:80e::200e"], True),
        (["10.0.0.5"], False),
        (["127.0.0.1"], False),
        (["169.254.169.254"], False),
        (["100.64.0.1"], False),
        (["52.10.20.30", "172.16.0.1"], False),
        (["::1"], False),
        (["fd00::1"], False),
        (["fe80::1%eth0"], False),
        (["::ffff:10.0.0.5"], False),
        (["64:ff9b::a00:5"], False),
        (["2002:a00:5::1"], False),
        (["2002:340a:141e::1"], True),
    ],
)
def test_cloud_bastion_must_resolve_to_public_addresses(
    monkeypatch: pytest.MonkeyPatch,
    resolved_addresses: list[str],
    is_allowed: bool,
):
    monkeypatch.setenv("NAO_MODE", "cloud")
    results = [(None, None, None, "", (address, 0)) for address in resolved_addresses]

    with patch.object(ssh_tunnel.socket, "getaddrinfo", return_value=results):
        if is_allowed:
            assert ssh_tunnel._resolve_bastion_address("bastion.example.com") == resolved_addresses[0]
            return
        with pytest.raises(ValueError, match="nao Cloud cannot connect to the SSH bastion"):
            ssh_tunnel._resolve_bastion_address("bastion.example.com")


def test_self_hosted_bastion_is_not_resolved(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("NAO_MODE", raising=False)

    with patch.object(ssh_tunnel.socket, "getaddrinfo") as getaddrinfo:
        assert ssh_tunnel._resolve_bastion_address("bastion.internal") == "bastion.internal"

    getaddrinfo.assert_not_called()


def test_cloud_connects_to_the_checked_bastion_address(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NAO_MODE", "cloud")
    forwarder_class = MagicMock()
    sshtunnel_module = ModuleType("sshtunnel")
    setattr(sshtunnel_module, "SSHTunnelForwarder", forwarder_class)
    config = _tunnel_config(
        ssh_private_key_path=None,
        ssh_private_key="private-key-contents",
        ssh_host_key="bastion.example.com ssh-ed25519 host-key",
    )

    with (
        patch.object(ssh_tunnel, "require_dependency"),
        patch.object(ssh_tunnel, "_load_private_key"),
        patch.object(ssh_tunnel, "_parse_ssh_host_key"),
        patch.object(ssh_tunnel.socket, "getaddrinfo", return_value=[(None, None, None, "", ("52.10.20.30", 0))]),
        patch.dict("sys.modules", {"sshtunnel": sshtunnel_module}),
    ):
        ssh_tunnel._create_ssh_tunnel(config, "redshift.internal", 5439, "redshift")

    assert forwarder_class.call_args.args == (("52.10.20.30", 22),)


def test_cloud_refuses_private_key_files(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NAO_MODE", "cloud")
    config = _tunnel_config(ssh_host_key="bastion.example.com ssh-ed25519 host-key")

    with pytest.raises(ValueError, match="nao Cloud cannot read SSH key files"):
        ssh_tunnel._create_ssh_tunnel(config, "redshift.internal", 5439, "redshift")


def test_parses_private_key_contents_from_memory():
    private_key = RSAKey.generate(1024)
    private_key_file = StringIO()
    private_key.write_private_key(private_key_file)

    parsed_key = ssh_tunnel._parse_private_key(private_key_file.getvalue(), None, "redshift")

    assert parsed_key.get_fingerprint() == private_key.get_fingerprint()


def test_requires_passphrase_for_encrypted_private_key():
    private_key = RSAKey.generate(1024)
    private_key_file = StringIO()
    private_key.write_private_key(private_key_file, password="key-passphrase")

    with pytest.raises(ValueError, match="requires a passphrase"):
        ssh_tunnel._parse_private_key(private_key_file.getvalue(), None, "redshift")


def test_parses_one_known_hosts_line():
    host_key = RSAKey.generate(1024)
    known_hosts_line = f"bastion.example.com {host_key.get_name()} {host_key.get_base64()}"

    parsed_key = ssh_tunnel._parse_ssh_host_key(known_hosts_line, "redshift")

    assert parsed_key.get_name() == host_key.get_name()
    assert parsed_key.get_fingerprint() == host_key.get_fingerprint()


@pytest.mark.parametrize(
    "host_key",
    [
        "",
        "# ssh-keyscan comment",
        "not-a-known-hosts-line",
        "\n".join(
            [
                "bastion.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA",
                "bastion.example.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQ",
            ]
        ),
    ],
)
def test_rejects_invalid_or_multiple_host_key_lines(host_key: str):
    with pytest.raises(ValueError, match="SSH bastion host key|required"):
        ssh_tunnel._parse_ssh_host_key(host_key, "redshift")


class _AcceptPublicKey(ServerInterface):
    def get_allowed_auths(self, username: str) -> str:
        return "publickey"

    def check_auth_publickey(self, username: str, key: paramiko.PKey) -> int:
        return paramiko.AUTH_SUCCESSFUL


def _tunnel_config(**overrides: object) -> SSHTunnelConfig:
    values: dict[str, object] = {
        "ssh_host": "bastion.example.com",
        "ssh_username": "nao",
        "ssh_private_key_path": "/keys/id_ed25519",
        **overrides,
    }
    return SSHTunnelConfig.model_validate(values)
