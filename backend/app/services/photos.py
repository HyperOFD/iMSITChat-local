"""Validate, orient and re-encode uploaded photos without retaining metadata."""

from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO

from PIL import Image, ImageOps

from app.core.errors import Problem

MAX_FILE = 15 * 1024 * 1024
MAX_PIXELS = 40_000_000


@dataclass
class Photo:
    image: bytes
    thumbnail: bytes
    width: int
    height: int
    source_digest: str


def webp(image):
    result = BytesIO()
    image.save(result, "WEBP", quality=85)
    return result.getvalue()


@contextmanager
def decoded(source: bytes):
    if len(source) > MAX_FILE:
        raise Problem(413, "too_large", "Фото должно быть не больше 15 МБ.")
    try:
        with Image.open(BytesIO(source), formats=("JPEG", "PNG", "WEBP")) as image:
            if image.width * image.height > MAX_PIXELS or max(image.size) > 16384:
                raise Problem(
                    413, "too_large", "Фото должно быть до 40 Мп и 16 384 пикселей по стороне."
                )
            if getattr(image, "is_animated", False):
                raise Problem(422, "invalid_photo", "Выберите фотографию без анимации.")
            image.thumbnail((2560, 2560), Image.Resampling.LANCZOS)
            ImageOps.exif_transpose(image, in_place=True)
            with image.convert("RGBA" if image.has_transparency_data else "RGB") as pixels:
                pixels.info.clear()
                yield pixels
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise Problem(422, "invalid_photo", "Выберите исправное фото JPEG, PNG или WebP.") from exc


def prepare(source: bytes) -> Photo:
    with decoded(source) as pixels:
        width, height = pixels.size
        main = webp(pixels)
        pixels.thumbnail((480, 480), Image.Resampling.LANCZOS)
        return Photo(main, webp(pixels), width, height, sha256(source).hexdigest())


def prepare_avatar(source: bytes) -> bytes:
    with decoded(source) as pixels:
        return webp(ImageOps.fit(pixels, (256, 256), method=Image.Resampling.LANCZOS))
