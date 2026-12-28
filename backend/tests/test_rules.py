from datetime import timedelta
from types import SimpleNamespace
import pytest
from pydantic import ValidationError
from app.core.errors import Problem
from app.core.security import hasher, session_live, utcnow, verify_password, new_token, token_digest
from app.schemas.chat import Credentials, NewMessage, ProfileUpdate
from app.services.accounts import require_admin
from app.services.dialogs import is_member


def test_explicit_origins_replace_defaults_and_match_webview(monkeypatch):
    from app.core.config import allowed_origins

    monkeypatch.setenv("ALLOWED_ORIGINS", "http://10.0.2.2:80, http://192.168.1.25:8090, ")
    assert allowed_origins() == ("http://10.0.2.2", "http://192.168.1.25:8090")


@pytest.mark.parametrize("host", ["192.168.0.25", "192.168.0.25:80"])
def test_lan_default_http_port(host):
    from app.core.http import origin_allowed

    state = SimpleNamespace(origins=(), lan_port=80, lan_host="")
    connection = SimpleNamespace(
        app=SimpleNamespace(state=state),
        headers={"host": host, "origin": "http://192.168.0.25"},
    )
    assert origin_allowed(connection)
    connection.headers["host"] = "192.168.0.25:8080"
    assert not origin_allowed(connection)


@pytest.mark.parametrize("host", ["*.local", "laptop.local.example.org", "localhost:8080"])
def test_lan_name_must_be_one_local_host(monkeypatch, host):
    from app.core.config import lan_host

    monkeypatch.setenv("LAN_HOST", host)
    with pytest.raises(ValueError):
        lan_host()


def test_argon2id_salted_password():
    a, b = hasher.hash("test-password"), hasher.hash("test-password")
    assert a.startswith("$argon2id$") and a != b
    assert verify_password(a, "test-password")
    assert not verify_password(a, "other-password")


def test_username_canonical_form():
    assert Credentials(username="  Alice_42 ", password="passphrase").username == "alice_42"


@pytest.mark.parametrize("name", ["ab", "аlice", "x" * 33, "a-b", "Kim"])
def test_invalid_username(name):
    with pytest.raises(ValidationError):
        Credentials(username=name, password="passphrase")


@pytest.mark.parametrize("body", ["  \t\n", "x" * 4001, "a\x00b"])
def test_invalid_message(body):
    with pytest.raises(ValidationError):
        NewMessage(body=body)


def test_message_preserves_lines_and_limit():
    assert NewMessage(body=" hi\nthere ").body == "hi\nthere"
    assert len(NewMessage(body="я" * 4000).body) == 4000


@pytest.mark.parametrize(("field", "limit"), [("display_name", 64), ("status", 140)])
def test_profile_text(field, limit):
    for text in ["  ", "  Текст 👩‍💻  ", "я" * limit]:
        update = ProfileUpdate.model_validate({field: text})
        assert update.model_dump(exclude_unset=True) == {field: text.strip()}
    for invalid in [None, 42, "я" * (limit + 1), "x\n", "\t", "\0", "a\u2028b", "\ud800"]:
        with pytest.raises(ValidationError):
            ProfileUpdate.model_validate({field: invalid})


def test_only_participants():
    dialog = SimpleNamespace(first_id=3, second_id=5)
    assert is_member(dialog, 3) and is_member(dialog, 5)
    assert not is_member(dialog, 7) and not is_member(None, 3)


def test_admin_gate():
    require_admin(SimpleNamespace(role="admin"))
    with pytest.raises(Problem) as exc:
        require_admin(SimpleNamespace(role="user"))
    assert exc.value.status == 403


def test_session_live_until_expiry_and_missing_after_revocation():
    now = utcnow()
    assert session_live(SimpleNamespace(expires_at=now + timedelta(seconds=1)), now)
    assert not session_live(SimpleNamespace(expires_at=now), now)
    assert not session_live(None, now)


def test_tokens_are_unique_and_only_digests_identify_sessions():
    first, second = new_token(), new_token()
    assert first != second and token_digest(first) != token_digest(second)
    assert len(token_digest(first)) == 64 and token_digest(first) != first


@pytest.mark.parametrize(
    ("peer", "forwarded", "expected"),
    [
        ("192.0.2.1", "198.51.100.9", "192.0.2.1"),
        ("10.0.2.8", "198.51.100.9", "198.51.100.9"),
        ("10.0.2.9", "198.51.100.9", "10.0.2.9"),
        (None, "198.51.100.9", "local"),
        ("::1", "2001:db8::1", "2001:db8::1"),
        ("10.0.2.8", "invalid", "10.0.2.8"),
    ],
)
@pytest.mark.parametrize("scope_type", ["http", "websocket"])
def test_client_ip_trusts_only_configured_proxies(
    monkeypatch, peer, forwarded, expected, scope_type
):
    from ipaddress import ip_network
    from starlette.requests import HTTPConnection
    from app.core import limits

    monkeypatch.setattr(
        limits, "TRUSTED_PROXY_CIDRS", [ip_network("10.0.2.8/32"), ip_network("::1")]
    )
    request = HTTPConnection(
        {
            "type": scope_type,
            "client": (peer, 1234) if peer else None,
            "headers": [(b"x-real-ip", forwarded.encode())],
        }
    )
    assert limits.client_ip(request) == expected
