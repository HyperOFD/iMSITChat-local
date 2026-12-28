import asyncio
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from PIL import Image
from pydantic import ValidationError

from app.core.errors import Problem
from app.schemas.chat import UploadDraft
from app.services import attachments, photos


def image_bytes(fmt="PNG", size=(600, 300), **options):
    output = BytesIO()
    Image.new("RGB", size, "#173d55").save(output, fmt, **options)
    return output.getvalue()


@pytest.mark.parametrize("fmt", ["PNG", "JPEG", "WEBP"])
def test_resize_rotate_and_remove_metadata(fmt):
    exif = Image.Exif()
    exif[274] = 6
    exif[270] = "metadata to strip"
    result = photos.prepare(image_bytes(fmt, (3200, 1600), exif=exif))
    assert (result.width, result.height) == (1280, 2560)
    for data, expected in [(result.image, (1280, 2560)), (result.thumbnail, (240, 480))]:
        with Image.open(BytesIO(data)) as decoded:
            decoded.load()
            assert decoded.format == "WEBP" and decoded.size == expected
            assert not decoded.getexif()


def test_alpha_is_preserved():
    source = BytesIO()
    Image.new("RGBA", (16, 16), (0, 0, 0, 0)).save(source, "PNG")
    with Image.open(BytesIO(photos.prepare(source.getvalue()).image)) as result:
        assert result.getpixel((1, 1))[3] == 0


@pytest.mark.parametrize("fmt", ["PNG", "JPEG", "WEBP"])
def test_avatar_center_crop_and_orientation(fmt):
    source = Image.new("RGB", (800, 400), "green")
    source.paste("red", (200, 0, 400, 400))
    source.paste("blue", (400, 0, 600, 400))
    exif = Image.Exif()
    exif[274] = 6
    exif[270] = "metadata to strip"
    data = BytesIO()
    source.save(data, fmt, exif=exif)
    with Image.open(BytesIO(photos.prepare_avatar(data.getvalue()))) as avatar:
        assert avatar.format == "WEBP" and avatar.size == (256, 256)
        assert not avatar.getexif()
        assert avatar.getpixel((128, 16))[0] > 220
        assert avatar.getpixel((128, 240))[2] > 220


@pytest.mark.parametrize(
    "data", [b"", b"invalid", b"<svg/>", image_bytes("GIF"), image_bytes()[:45]]
)
def test_invalid_or_disallowed_images(data):
    with pytest.raises(Problem) as exc:
        photos.prepare(data)
    assert exc.value.status == 422


@pytest.mark.parametrize("prepare", [photos.prepare, photos.prepare_avatar])
def test_reject_animation(prepare):
    data = image_bytes("WEBP", save_all=True, append_images=[Image.new("RGB", (600, 300))])
    with pytest.raises(Problem) as exc:
        prepare(data)
    assert exc.value.status == 422


def test_reject_size_and_pixel_limit(monkeypatch):
    data = image_bytes()
    monkeypatch.setattr(photos, "MAX_FILE", len(data) - 1)
    with pytest.raises(Problem) as exc:
        photos.prepare(data)
    assert exc.value.status == 413
    monkeypatch.setattr(photos, "MAX_FILE", len(data))
    monkeypatch.setattr(photos, "MAX_PIXELS", 600 * 300 - 1)
    with pytest.raises(Problem) as exc:
        photos.prepare(data)
    assert exc.value.status == 413


def test_caption_and_operation():
    key = uuid4().hex
    assert UploadDraft(client_id=key, caption="  ").caption == ""
    assert UploadDraft(client_id=key, caption="  подпись  ").caption == "подпись"
    for fields in ({"caption": "\x00"}, {"caption": "а" * 4001}, {"sender_id": 3}):
        with pytest.raises(ValidationError):
            UploadDraft(client_id=key, **fields)
    with pytest.raises(ValidationError):
        UploadDraft(client_id="invalid")


def test_partial_file_cleanup(tmp_path):
    item = SimpleNamespace(storage_key="new.webp", thumbnail_key="existing.webp")
    path = tmp_path / item.thumbnail_key
    path.write_bytes(b"untouched")
    with pytest.raises(FileExistsError):
        attachments.write_files(tmp_path, item, photos.prepare(image_bytes()))
    assert not (tmp_path / item.storage_key).exists()
    assert path.read_bytes() == b"untouched"


def test_attachment_missing_or_foreign(monkeypatch, tmp_path):
    for item in (None, SimpleNamespace(storage_key="missing.webp")):
        monkeypatch.setattr(attachments.store, "member_attachment", AsyncMock(return_value=item))
        with pytest.raises(Problem) as exc:
            asyncio.run(attachments.locate(None, 1, 2, tmp_path, False))
        assert exc.value.status == 404


def test_multipart_fields_after_parsing():
    from starlette.datastructures import FormData, UploadFile
    from starlette.requests import Request
    from app.api.attachments import read_upload

    data = image_bytes()
    request = Request(
        {
            "type": "http",
            "headers": [
                (b"content-length", str(len(data) + 512).encode()),
                (b"content-type", b"multipart/form-data"),
            ],
        }
    )
    file = UploadFile(BytesIO(data), filename="test.png")
    request._form = FormData(
        {
            "file": file,
            "caption": "a\r\nb",
            "client_id": uuid4().hex,
        }
    )
    draft, filename, photo = asyncio.run(read_upload(request))
    assert draft.caption == "a\nb"
    assert filename == "test.png" and photo.width == 600
    assert file.file.closed


@pytest.mark.parametrize("length,status", [(b"", 411), (b"16777217", 413), (b"14", 415)])
def test_wrong_request_is_rejected_before_parsing(length, status):
    from starlette.requests import Request
    from app.api.attachments import read_upload

    request = Request({"type": "http", "headers": [(b"content-length", length)]})
    with pytest.raises(Problem) as exc:
        asyncio.run(read_upload(request))
    assert exc.value.status == status


def test_safe_file_name_is_display_only():
    assert attachments.safe_name(r"..\..\docs/report.pdf") == "report.pdf"
    assert attachments.safe_name("..") == "file"
    assert attachments.safe_name("an\u202eevil\nname*.txt") == "anevilname.txt"
    name = attachments.safe_name("ф" * 250 + ".pdf")
    assert len(name.encode()) <= 220 and name.endswith(".pdf")


def test_file_limits_and_exact_bytes(monkeypatch, tmp_path):
    data = b"\x00\x01\x02"
    monkeypatch.setattr(photos, "MAX_FILE", len(data))
    for payload, status in ((b"", 422), (data + b"\x03", 413)):
        with pytest.raises(Problem) as exc:
            attachments.prepare_file(payload)
        assert exc.value.status == status
    paths = attachments.write_files(
        tmp_path, SimpleNamespace(storage_key="opaque.bin"), attachments.prepare_file(data)
    )
    assert len(paths) == 1 and paths[0].read_bytes() == data


def test_file_has_no_thumbnail(monkeypatch, tmp_path):
    item = SimpleNamespace(storage_key="test.bin", thumbnail_key=None)
    monkeypatch.setattr(attachments.store, "member_attachment", AsyncMock(return_value=item))
    (tmp_path / "test.bin").write_bytes(b"test")
    with pytest.raises(Problem) as exc:
        asyncio.run(attachments.locate(None, 1, 2, tmp_path, True))
    assert exc.value.status == 404
    assert asyncio.run(attachments.locate(None, 1, 2, tmp_path, False)) == (
        tmp_path / "test.bin",
        item,
    )
