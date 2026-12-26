"""Локальный поиск iMSITChat. В UDP нет данных аккаунтов и адресов для перенаправления."""

import asyncio
import re
from base64 import b64encode
from contextlib import asynccontextmanager
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from .limits import SlidingWindow

PORT = 45871
PROBE = re.compile(rb"iMSITChat/1 find ([0-9a-f]{32})")


class Responder(asyncio.DatagramProtocol):
    def __init__(self, http_port):
        self.http_port = str(http_port).encode("ascii")
        self.limits = SlidingWindow()

    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, addr):
        match = PROBE.fullmatch(data)
        if match and self.limits.allow("discovery", 120):
            self.transport.sendto(b"iMSITChat/1 " + match[1] + b" " + self.http_port, addr)


class Identity:
    def __init__(self, directory):
        path = Path(directory) / "identity.pem"
        if not path.exists():
            key = ec.generate_private_key(ec.SECP256R1())
            temp = path.with_suffix(".tmp")
            temp.write_bytes(
                key.private_bytes(
                    serialization.Encoding.PEM,
                    serialization.PrivateFormat.PKCS8,
                    serialization.NoEncryption(),
                )
            )
            temp.chmod(0o600)
            temp.replace(path)
        self.key = serialization.load_pem_private_key(path.read_bytes(), password=None)
        public = self.key.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        self.public = b64encode(public).decode("ascii")

    def proof(self, nonce, origin):
        payload = f"iMSITChat/1 {nonce} {origin}".encode("ascii")
        signature = self.key.sign(payload, ec.ECDSA(hashes.SHA256()))
        return self.public + " " + b64encode(signature).decode("ascii")


@asynccontextmanager
async def discovery(app):
    state = app.state
    if not state.discovery_dir or not state.lan_port:
        yield
        return
    state.identity = Identity(state.discovery_dir)
    transport, _ = await asyncio.get_running_loop().create_datagram_endpoint(
        lambda: Responder(state.lan_port), local_addr=("0.0.0.0", PORT)
    )
    try:
        yield
    finally:
        transport.close()
        state.identity = None
