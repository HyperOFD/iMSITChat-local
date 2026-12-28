from fastapi import Request
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile

from app.core.errors import Problem
from app.schemas.chat import Input, UploadDraft
from app.services import attachments, photos


def upload_schema(model: type[Input]):
    fields = model.model_json_schema()
    schema = {
        "type": "object",
        "required": ["file", *fields.get("required", [])],
        "additionalProperties": False,
        "properties": {
            "file": {"type": "string", "format": "binary"},
            **fields["properties"],
        },
    }
    return {
        "requestBody": {
            "required": True,
            "content": {"multipart/form-data": {"schema": schema}},
        }
    }


async def read_form(request: Request, model: type[Input]):
    # Reject oversized requests before the form parser can spool any parts to disk.
    length = request.headers.get("content-length", "")
    if not length.isdecimal():
        raise Problem(411, "length_required", "Укажите размер запроса.")
    if len(length) > 8 or int(length) > 16 * 1024 * 1024:
        raise Problem(413, "too_large", "Запрос слишком большой.")
    if request.headers.get("content-type", "").partition(";")[0].lower() != "multipart/form-data":
        raise Problem(415, "invalid_upload", "Ожидается форма с вложением.")
    try:
        async with request.form(max_files=1, max_fields=2, max_part_size=16384) as form:
            fields = dict(form)
            file = fields.pop("file", None)
            if len(form) != len(form.multi_items()) or not isinstance(file, UploadFile):
                raise Problem(422, "invalid_upload", "Выберите один файл.")
            # Browser FormData normalizes textarea newlines to CRLF.
            if isinstance(fields.get("caption"), str):
                fields["caption"] = fields["caption"].replace("\r\n", "\n")
            draft = model.model_validate(fields)
            data = await file.read(photos.MAX_FILE + 1)
            filename = file.filename or "photo"
    except ValueError as exc:
        if model is Input:
            raise Problem(422, "invalid_upload", "Выберите одно фото профиля.") from exc
        raise Problem(
            422, "invalid_upload", "Проверьте вложение и подпись до 4000 символов."
        ) from exc
    return draft, filename, data


async def read_avatar(request: Request):
    _, _, data = await read_form(request, Input)
    return await run_in_threadpool(photos.prepare_avatar, data)


async def read_upload(request: Request, *, as_file: bool = False):
    draft, filename, data = await read_form(request, UploadDraft)
    prepare = attachments.prepare_file if as_file else photos.prepare
    return draft, filename, await run_in_threadpool(prepare, data)
