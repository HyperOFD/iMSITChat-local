"""Storage shared by inline photos and download-only files."""

from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

from anyio import CancelScope
from starlette.concurrency import run_in_threadpool

from app.core.errors import Problem, unavailable
from app.models.entities import Attachment
from app.repositories import store
from app.schemas.chat import UploadDraft, SavedMessage
from app.services import accounts, dialogs, photos


@dataclass
class File:
    content: bytes
    source_digest: str


def prepare_file(data: bytes):
    if not data:
        raise Problem(422, "empty_file", "Выберите непустой файл.")
    if len(data) > photos.MAX_FILE:
        raise Problem(413, "too_large", "Файл должен быть не больше 15 МБ.")
    return File(data, sha256(data).hexdigest())


def safe_name(filename: str):
    name = Path(filename.replace("\\", "/")).name
    name = "".join(c for c in name if c.isprintable() and c not in ':*?"<>|')
    name = name.strip(" .")
    # Keep a suffix, including when a phone provides a long Unicode name.
    if len(name.encode()) > 220:
        suffix = Path(name).suffix
        name = name.encode()[:180].decode(errors="ignore") + (
            suffix if len(suffix.encode()) <= 40 else ""
        )
    return name or "file"


def write_files(root, attachment, upload):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    created = []
    try:
        parts = (
            [(attachment.storage_key, upload.content)]
            if isinstance(upload, File)
            else [
                (attachment.storage_key, upload.image),
                (attachment.thumbnail_key, upload.thumbnail),
            ]
        )
        for key, content in parts:
            path = root / key
            with path.open("xb") as file:
                created.append(path)
                file.write(content)
    except OSError:
        for path in created:
            path.unlink(missing_ok=True)
        raise
    return created


async def save(
    db, session, did, draft: UploadDraft, filename, upload: photos.Photo | File, root: Path
):
    # A session may have been revoked during upload or image processing.
    user = await accounts.authenticate(db, session)
    dialog = await dialogs.accessible(db, did, user.id, lock=True)
    name = safe_name(filename)
    kind = "file" if isinstance(upload, File) else "photo"
    existing = await store.message_by_operation(db, did, user.id, draft.client_id)
    if existing is not None:
        previous = existing.uploads[0] if existing.uploads else None
        if (
            previous is None
            or previous.type != kind
            or previous.source_digest != upload.source_digest
            or previous.caption != draft.caption
            or (kind == "file" and previous.original_name != name)
        ):
            raise Problem(409, "upload_conflict", "С этим ключом уже отправлено другое вложение.")
        return dialog, SavedMessage.model_validate(existing), False

    key = uuid4().hex
    if isinstance(upload, File):
        body = f"📎 {name}"
        attachment = Attachment(
            storage_key=f"{key}.bin", mime_type="application/octet-stream", size=len(upload.content)
        )
    else:
        body = "📷 Фотография"
        attachment = Attachment(
            storage_key=f"{key}.webp",
            thumbnail_key=f"{key}.thumb.webp",
            mime_type="image/webp",
            size=len(upload.image),
            width=upload.width,
            height=upload.height,
        )
    attachment.type = kind
    attachment.caption = draft.caption
    attachment.original_name = name
    attachment.source_digest = upload.source_digest
    storage_key = attachment.storage_key
    message = store.add_message(
        db, did, user.id, body, client_id=draft.client_id, attachments=[attachment]
    )
    await db.flush()
    result = SavedMessage.model_validate(message)
    with CancelScope(shield=True):
        try:
            files = await run_in_threadpool(write_files, root, attachment, upload)
        except OSError as exc:
            raise Problem(503, "media_unavailable", "Не удалось сохранить вложение.") from exc
        try:
            await db.commit()
        except BaseException:
            # If the connection broke while committing, keep any files referenced by the DB.
            await db.rollback()
            saved = await store.message_by_operation(db, did, user.id, draft.client_id)
            if not saved or all(item.storage_key != storage_key for item in saved.uploads):
                for path in files:
                    path.unlink(missing_ok=True)
            raise
    return dialog, result, True


async def locate(db, uid, aid, root, thumbnail):
    item = await store.member_attachment(db, uid, aid)
    if not item or (thumbnail and not item.thumbnail_key):
        raise unavailable()
    path = root / (item.thumbnail_key if thumbnail else item.storage_key)
    if path.parent != root or not path.is_file():
        raise unavailable()
    return path, item
