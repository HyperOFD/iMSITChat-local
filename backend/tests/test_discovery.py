from base64 import b64decode
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from app.core.discovery import Identity, Responder

NONCE = "0123456789abcdef0123456789abcdef"


def test_datagram_reply_only_to_valid_probe():
    listener = Responder(8090)
    send = Mock()
    listener.connection_made(SimpleNamespace(sendto=send))
    peer = ("192.168.0.50", 34567)
    question = f"iMSITChat/1 find {NONCE}".encode()
    for data in (b"", question[:-1], question + b"\n", b"unrelated", question + b"x" * 2048):
        listener.datagram_received(data, peer)
    send.assert_not_called()
    listener.datagram_received(question, peer)
    send.assert_called_once_with(f"iMSITChat/1 {NONCE} 8090".encode(), peer)
    for _ in range(125):
        listener.datagram_received(question, peer)
    assert send.call_count == 120


def test_server_identity_persists_and_proof_is_bound_to_origin(tmp_path):
    server = Identity(tmp_path)
    assert Identity(tmp_path).public == server.public
    origin = "http://192.168.0.25:8080"
    public, signature = server.proof(NONCE, origin).split()
    verifier = serialization.load_der_public_key(b64decode(public))
    signed = f"iMSITChat/1 {NONCE} {origin}".encode()
    verifier.verify(b64decode(signature), signed, ec.ECDSA(hashes.SHA256()))
    for other in (signed.replace(b"192.168.0.25", b"10.0.0.1"), signed.replace(b"0123", b"1234")):
        with pytest.raises(InvalidSignature):
            verifier.verify(b64decode(signature), other, ec.ECDSA(hashes.SHA256()))


@pytest.mark.integration
def test_discovery_only_for_lan_client(test_schema, monkeypatch, tmp_path):
    from fastapi.testclient import TestClient
    from app.main import create_app

    url = f"/api/discovery?nonce={NONCE}"
    origin = "http://10.25.0.44:8090"
    with TestClient(create_app(), base_url=origin) as local:
        assert local.get(url).status_code == 404

    monkeypatch.setenv("LAN_PORT", "8090")
    monkeypatch.setenv("LAN_DISCOVERY_DIR", str(tmp_path))
    monkeypatch.setattr("app.core.discovery.PORT", 0)
    with TestClient(create_app(), base_url=origin) as lan:
        result = lan.get(url)
        assert result.status_code == 200
        assert "set-cookie" not in result.headers
        assert result.headers["cache-control"] == "no-store"
        assert result.text.split()[0] == Identity(tmp_path).public
        assert lan.get("/api/discovery?nonce=bad").status_code == 400
        assert lan.get(url, headers={"host": "10.25.0.44:8091"}).status_code == 404
        assert lan.get(url, headers={"host": "example.org:8090"}).status_code == 404
