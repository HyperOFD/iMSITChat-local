import asyncio
import json
import logging
import re
from contextlib import asynccontextmanager
from typing import Annotated
from anyio import CancelScope
from pydantic import ValidationError
from app.core.limits import SlidingWindow, client_ip
from fastapi import (
    APIRouter,
    Depends,
    Path,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from app.core.config import (
    COOKIE,
    SECURE,
    SESSION_SECONDS,
    WS_HANDSHAKES_PER_IP,
    WS_HANDSHAKES_PER_USER,
)
from app.core.db import DB, Sessions
from app.core.errors import Problem
from app.core.http import lan_origin, origin_allowed
from fastapi.responses import FileResponse, PlainTextResponse
from app.api.attachments import read_avatar, read_upload, upload_schema
from app.core.security import token_digest
from app.realtime.hub import Client
from app.schemas.chat import (
    Account,
    AvatarUpdate,
    Credentials,
    DialogView,
    History,
    Input,
    NewDialog,
    NewMessage,
    Peer,
    ProfileUpdate,
    Receipt,
    ReceiptUpdate,
    SavedMessage,
    TypingSignal,
    UploadDraft,
)
from app.services import accounts, dialogs, attachments, health as health_service

logger = logging.getLogger("uvicorn.error")
router = APIRouter(prefix="/api")
ResourceID = Annotated[int, Path(gt=0, le=2147483647)]


def digest(request):
    return token_digest(request.cookies.get(COOKIE, ""))


async def current(request: Request, db: DB):
    return await accounts.authenticate(db, digest(request))


Me = Annotated[Account, Depends(current)]


@router.get("/health")
async def health(db: DB):
    await health_service.check(db)
    return {"status": "ok", "uploads": ["photo", "file"]}


@router.get("/discovery", response_class=PlainTextResponse)
async def identify(request: Request, nonce: str = ""):
    identity = request.app.state.identity
    origin = lan_origin(request, numeric_only=True)
    if not identity or not origin:
        raise Problem(404, "not_found", "Поиск сервера недоступен.")
    if not re.fullmatch("[0-9a-f]{32}", nonce):
        raise Problem(400, "validation", "Некорректный запрос поиска.")
    return identity.proof(nonce, origin)


@router.post("/register", response_model=Account, status_code=201)
async def register(data: Credentials, db: DB):
    return await accounts.register(db, data)


@router.post("/login", response_model=Account)
async def login(data: Credentials, response: Response, request: Request, db: DB):
    old = digest(request) if COOKIE in request.cookies else None
    user, token = await accounts.login(db, data, old)
    if old is not None:
        await request.app.state.hub.revoke(old)
    response.set_cookie(
        COOKIE,
        token,
        max_age=SESSION_SECONDS,
        httponly=True,
        samesite="strict",
        secure=SECURE,
        path="/",
    )
    return user


@router.post("/logout", status_code=204)
async def logout(request: Request, response: Response, db: DB, me: Me):
    key = digest(request)
    await accounts.logout(db, key)
    await request.app.state.hub.revoke(key)
    response.delete_cookie(COOKIE, path="/", httponly=True, secure=SECURE, samesite="strict")


@router.get("/me", response_model=Account)
async def me(user: Me):
    return user


@router.post("/me/profile", response_model=Account)
async def update_profile(data: ProfileUpdate, db: DB, me: Me):
    return await accounts.update_profile(db, me.id, data)


@router.post("/me/avatar", response_model=Account, openapi_extra=upload_schema(Input))
async def upload_avatar(request: Request, db: DB, me: Me):
    async with upload_slot(request, db, me):
        image = await read_avatar(request)
        # A session may have been revoked during image processing.
        owner = await accounts.authenticate(db, digest(request))
        updated = await accounts.set_avatar(db, owner.id, image)
    await publish(request, None, AvatarUpdate(user_id=updated.id, avatar_id=updated.avatar_id))
    return updated


@router.post("/me/avatar/delete", response_model=Account)
async def delete_avatar(data: Input, request: Request, db: DB, me: Me):
    if me.avatar_id is None:
        return me
    updated = await accounts.set_avatar(db, me.id, None)
    await publish(request, None, AvatarUpdate(user_id=updated.id, avatar_id=None))
    return updated


@router.get(
    "/avatars/{avatar_id}",
    response_class=Response,
    responses={
        200: {"content": {"image/webp": {"schema": {"type": "string", "format": "binary"}}}}
    },
)
async def avatar(avatar_id: Annotated[str, Path(pattern=r"^[a-f0-9]{32}$")], db: DB, me: Me):
    return Response(
        await accounts.avatar(db, avatar_id),
        media_type="image/webp",
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
        },
    )


@router.get("/users", response_model=list[Peer])
async def users(
    db: DB,
    me: Me,
    q: Annotated[str, Query(min_length=1, max_length=32, pattern=r"^[A-Za-z0-9_]+$")],
):
    return await accounts.search(db, me.id, q)


@router.get("/users/{uid}", response_model=Peer)
async def profile(uid: ResourceID, db: DB, me: Me):
    return await accounts.profile(db, uid)


@router.get("/admin/users", response_model=list[Account])
async def admin_users(db: DB, me: Me, after: Annotated[int, Query(ge=0, le=2147483647)] = 0):
    return await accounts.admin_page(db, me, after)


@router.get("/dialogs", response_model=list[DialogView])
async def listing(db: DB, me: Me):
    return await dialogs.listing(db, me.id)


@router.post("/dialogs", response_model=DialogView)
async def start(data: NewDialog, request: Request, db: DB, me: Me):
    result = await dialogs.start(db, me.id, data.peer_id)
    request.app.state.hub.refresh_users(me.id, data.peer_id)
    return result


@router.get("/dialogs/{did}/messages", response_model=History)
async def history(
    did: ResourceID,
    db: DB,
    me: Me,
    before: Annotated[int | None, Query(gt=0, le=2147483647)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 40,
):
    return await dialogs.history(db, me.id, did, before, limit)


@router.post("/dialogs/{did}/receipts", response_model=Receipt)
async def acknowledge(did: ResourceID, data: ReceiptUpdate, request: Request, db: DB, me: Me):
    dialog, receipt, changed = await dialogs.acknowledge(db, me.id, did, data)
    if changed:
        await publish(request, dialog, receipt)
    return receipt


message_options = {
    "response_model": SavedMessage,
    "status_code": 201,
    "responses": {
        200: {"model": SavedMessage, "description": "Повтор сохранённой операции"},
        409: {"description": "Ключ операции уже использован для другого сообщения"},
    },
}
upload_options = {**message_options, "openapi_extra": upload_schema(UploadDraft)}


@router.post("/dialogs/{did}/messages", **message_options)
async def send(
    did: ResourceID, data: NewMessage, request: Request, response: Response, db: DB, me: Me
):
    dialog, message, created = await dialogs.send(db, me.id, did, data)
    return await message_response(request, response, dialog, message, created)


@router.post("/dialogs/{did}/photos", **upload_options)
async def upload_photo(did: ResourceID, request: Request, response: Response, db: DB, me: Me):
    return await upload(did, request, response, db, me, as_file=False)


@router.post("/dialogs/{did}/files", **upload_options)
async def upload_file(did: ResourceID, request: Request, response: Response, db: DB, me: Me):
    return await upload(did, request, response, db, me, as_file=True)


@asynccontextmanager
async def upload_slot(request, db, me, did=None):
    state = request.app.state
    if not state.limits.allow(("upload", me.id), 20):
        raise Problem(429, "rate_limit", "Слишком много вложений. Подождите минуту.")
    if did is not None:
        await dialogs.accessible(db, did, me.id)
    await db.rollback()  # Release the DB connection before decoding.
    if state.upload_slots.locked():
        raise Problem(503, "media_busy", "Сервер обрабатывает вложения. Попробуйте чуть позже.")
    async with state.upload_slots:
        yield


async def upload(did, request, response, db, me, *, as_file):
    async with upload_slot(request, db, me, did):
        draft, filename, data = await read_upload(request, as_file=as_file)
        dialog, message, created = await attachments.save(
            db, digest(request), did, draft, filename, data, request.app.state.media_dir
        )
    return await message_response(request, response, dialog, message, created)


@router.get(
    "/attachments/{aid}",
    response_class=FileResponse,
    responses={
        200: {
            "content": {
                mime: {"schema": {"type": "string", "format": "binary"}}
                for mime in ("image/webp", "application/octet-stream")
            }
        }
    },
)
async def attachment(
    aid: ResourceID,
    request: Request,
    db: DB,
    me: Me,
    thumbnail: bool = False,
    download: bool = False,
):
    path, item = await attachments.locate(db, me.id, aid, request.app.state.media_dir, thumbnail)
    filename = f"photo-{aid}.webp" if download else None
    if item.type == "file":
        filename = item.original_name
    return FileResponse(
        path,
        media_type=item.mime_type,
        filename=filename,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
        },
    )


async def message_response(request, response, dialog, message, created):
    if created:
        await publish(request, dialog, message)
    else:
        response.status_code = 200
    return message


async def publish(request, dialog, payload):
    try:
        await request.app.state.hub.publish(dialog, payload)
    except Exception as exc:
        # The transaction is committed. A failed notification is recoverable through REST.
        kind = {Receipt: "receipt", AvatarUpdate: "avatar"}.get(type(payload), "message")
        logger.error(
            json.dumps(
                {
                    "event": f"{kind}_publish_failed",
                    "request_id": request.state.request_id,
                    "kind": type(exc).__name__,
                }
            )
        )


@router.websocket("/events")
async def events(ws: WebSocket):
    if not origin_allowed(ws):
        await ws.close(code=1008)
        return
    handshakes = ws.app.state.limits
    if not handshakes.allow(("ws_ip", client_ip(ws)), WS_HANDSHAKES_PER_IP):
        await ws.close(code=1008)
        return
    key = digest(ws)
    hub = ws.app.state.hub
    await ws.accept()
    try:
        async with Sessions() as db:
            user = await accounts.authenticate(db, key)
    except Problem:
        await ws.close(code=4401)
        return
    client = Client(ws, key, user.id)
    if not handshakes.allow(("ws_user", user.id), WS_HANDSHAKES_PER_USER) or not hub.attach(client):
        await ws.close(code=1013)
        return
    limits = SlidingWindow()

    async def read_signals():
        while client in hub.clients:
            frame = await ws.receive()
            if frame["type"] == "websocket.disconnect":
                return
            raw = frame.get("text")
            if raw is None or len(raw) > 256 or not limits.allow("typing", 120):
                await hub.close(client, 1008)
                return
            try:
                signal = TypingSignal.model_validate_json(raw)
                await hub.typing(client, signal)
            except ValidationError:
                await hub.close(client, 1008)
                return
            except Problem as exc:
                await hub.close(client, 4401 if exc.status == 401 else 1008)
                return

    tasks = [asyncio.create_task(hub.watch_activity(client)), asyncio.create_task(read_signals())]
    try:
        finished, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in finished:
            task.result()
    except (WebSocketDisconnect, RuntimeError, OSError):
        pass
    finally:
        for task in tasks:
            task.cancel()

        async def cleanup():
            try:
                await hub.detach(client)
            finally:
                await asyncio.gather(*tasks, return_exceptions=True)

        # AnyIO scopes and native Task.cancel() have different cancellation semantics.
        with CancelScope(shield=True):
            pending = asyncio.create_task(cleanup())
            cancelled = False
            while not pending.done():
                try:
                    await asyncio.shield(pending)
                except asyncio.CancelledError:
                    cancelled = True
            pending.result()
            if cancelled:
                raise asyncio.CancelledError
