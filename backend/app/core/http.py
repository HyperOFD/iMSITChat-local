import json
import logging
from ipaddress import IPv4Address, IPv4Network
from uuid import uuid4
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.requests import HTTPConnection
from .errors import Problem
from .limits import SlidingWindow, client_ip

logger = logging.getLogger("uvicorn.error")
LAN_NETWORKS = tuple(
    IPv4Network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
)


def private_ipv4(name):
    try:
        ip = IPv4Address(name)
    except ValueError:
        return False
    return any(ip in network for network in LAN_NETWORKS)


def lan_origin(connection: HTTPConnection, *, numeric_only=False) -> str | None:
    # Nginx передаёт исходный Host вместе с внешним портом.
    state = connection.app.state
    port = state.lan_port
    host = connection.headers.get("host", "").lower()
    name = host.partition(":")[0]
    authority = name if port == 80 else f"{name}:{port}"
    if not port or not name or host not in (authority, f"{name}:{port}"):
        return None
    origin = f"http://{authority}"
    if private_ipv4(name) or (
        not numeric_only and (origin in state.origins or name == state.lan_host)
    ):
        return origin
    return None


def origin_allowed(connection: HTTPConnection) -> bool:
    origin = connection.headers.get("origin")
    if connection.app.state.lan_port is None:
        return origin in connection.app.state.origins
    return bool(origin) and origin == lan_origin(connection)


def error(request, status, code, message, fields=None):
    content = {"code": code, "message": message, "request_id": request.state.request_id}
    if fields:
        content["fields"] = fields
    return JSONResponse({"error": content}, status_code=status)


def install_http(app):
    limits = SlidingWindow()
    app.state.limits = limits

    @app.exception_handler(Problem)
    async def business_error(request, exc):
        return error(request, exc.status, exc.code, exc.message)

    @app.exception_handler(RequestValidationError)
    async def invalid(request, exc):
        fields = {}
        for item in exc.errors():
            field = str(item["loc"][-1])
            hints = {
                "username": "Допустимы 3–32 латинские буквы, цифры и _.",
                "password": "Введите пароль длиной 8–128 символов.",
                "display_name": "Введите имя в одну строку, до 64 символов.",
                "status": "Введите статус в одну строку, до 140 символов.",
                "body": "Введите от 1 до 4000 символов.",
            }
            fields[field] = hints.get(field, "Недопустимое значение.")
        return error(request, 422, "validation", "Проверьте введённые данные.", fields)

    @app.exception_handler(HTTPException)
    async def http_error(request, exc):
        return error(request, exc.status_code, "http_error", "Ресурс или метод недоступен.")

    @app.middleware("http")
    async def security(request, call_next):
        request.state.request_id = uuid4().hex
        path = request.url.path
        ip = client_ip(request)
        method = request.method
        guarded = method not in {"GET", "HEAD", "OPTIONS"}
        if guarded and not origin_allowed(request):
            response = error(
                request, 403, "csrf", "Сервер не разрешает этот адрес. Проверьте адрес и порт."
            )
        elif guarded and request.headers.get("x-imsit-request") != "1":
            response = error(request, 403, "csrf", "Запрос отклонён. Обновите страницу.")
        elif path != "/api/health" and not limits.allow(("api", ip), 600):
            response = error(
                request, 429, "rate_limit", "Слишком много запросов. Подождите минуту."
            )
        elif guarded and not limits.allow(
            (ip, "auth" if path in ("/api/login", "/api/register") else "write"),
            30 if path in ("/api/login", "/api/register") else 120,
        ):
            response = error(
                request, 429, "rate_limit", "Слишком много запросов. Подождите минуту."
            )
        else:
            try:
                response = await call_next(request)
            except Exception as exc:
                logger.error(
                    json.dumps(
                        {
                            "event": "request_failed",
                            "request_id": request.state.request_id,
                            "kind": type(exc).__name__,
                        }
                    )
                )
                response = error(request, 500, "internal", "Не удалось выполнить запрос.")
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers["Cache-Control"] = "no-store"
        if response.status_code == 429:
            response.headers["Retry-After"] = "60"
        route = request.scope.get("route")
        if path != "/api/health":
            logger.info(
                json.dumps(
                    {
                        "request_id": request.state.request_id,
                        "method": method,
                        "route": getattr(route, "path", None),
                        "status": response.status_code,
                    }
                )
            )
        return response
