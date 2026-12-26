import os
import re
from ipaddress import ip_network
from pathlib import Path
from urllib.parse import quote


def allowed_origins():
    raw = os.getenv(
        "ALLOWED_ORIGINS",
        "http://localhost:8080,http://127.0.0.1:8080,http://10.0.2.2:8080",
    )
    # Compose указывает порт явно, браузер и WebView опускают стандартный порт.
    return tuple(
        origin.removesuffix(":80") if origin.startswith("http://") else origin
        for origin in map(str.strip, raw.split(","))
        if origin
    )


def lan_port() -> int | None:
    if not (raw := os.getenv("LAN_PORT")):
        return None
    port = int(raw)
    if not 1 <= port <= 65535:
        raise ValueError("Некорректный порт локальной сети")
    return port


def lan_host() -> str:
    host = os.getenv("LAN_HOST", "").strip().lower()
    if host and not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local", host):
        raise ValueError("Укажите локальное имя компьютера вида computer.local")
    return host


TRUSTED_PROXY_CIDRS = tuple(
    ip_network(value.strip())
    for value in os.getenv("TRUSTED_PROXY_CIDRS", "127.0.0.1/32,::1/128").split(",")
    if value.strip()
)
WS_HANDSHAKES_PER_IP = 60
WS_HANDSHAKES_PER_USER = 20
WS_CONNECTIONS_PER_USER = 5
COOKIE = "imsit_session"
SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"
SESSION_SECONDS = 7 * 24 * 3600


def database_schema():
    schema = os.getenv("DB_SCHEMA", "public")
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,62}", schema):
        raise ValueError("Некорректное имя схемы")
    return schema


def database_url():
    if url := os.getenv("DATABASE_URL"):
        return url
    password = Path(os.environ["DB_PASSWORD_FILE"]).read_text().strip()
    return f"postgresql+asyncpg://imsit:{quote(password, safe='')}@db/imsit"
