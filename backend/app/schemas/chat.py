import re
from datetime import datetime
from typing import Annotated, Literal
from unicodedata import category
from pydantic import BaseModel, ConfigDict, Field, field_validator


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Credentials(Input):
    username: str = Field(max_length=100)
    password: str = Field(min_length=8, max_length=128)

    @field_validator("username")
    @classmethod
    def normalize(cls, value):
        name = value.strip()
        if not re.fullmatch(r"[A-Za-z0-9_]{3,32}", name):
            raise ValueError("Имя должно содержать от 3 до 32 латинских букв, цифр или знаков _.")
        return name.lower()

    @field_validator("password")
    @classmethod
    def valid_password(cls, value):
        if not value.strip():
            raise ValueError("Пароль не может состоять из пробелов.")
        return value


class NewDialog(Input):
    peer_id: int = Field(gt=0, le=2147483647)


ClientId = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]


class NewMessage(Input):
    body: str = Field(max_length=4000)
    client_id: ClientId | None = None

    @field_validator("body")
    @classmethod
    def nonblank(cls, value):
        if not value.strip() or "\x00" in value or any(0xD800 <= ord(c) <= 0xDFFF for c in value):
            raise ValueError("Введите текст сообщения без недопустимых символов.")
        return value.strip()


class ProfileUpdate(Input):
    display_name: str = Field(default="", max_length=64)
    status: str = Field(default="", max_length=140)

    @field_validator("display_name", "status")
    @classmethod
    def single_line(cls, value):
        if any(category(char) in {"Cc", "Cs", "Zl", "Zp"} for char in value):
            raise ValueError("Введите одну строку без управляющих символов.")
        return value.strip()


AvatarId = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]


class AvatarUpdate(BaseModel):
    user_id: int
    avatar_id: AvatarId | None


class Peer(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    username: str
    display_name: str = Field(default="", exclude_if=lambda value: not value)
    status: str = Field(default="", exclude_if=lambda value: not value)
    avatar_id: AvatarId | None = Field(default=None, exclude_if=lambda value: value is None)


class Account(Peer):
    role: Literal["user", "admin"]


class UploadDraft(Input):
    client_id: ClientId
    caption: str = Field(default="", max_length=4000)

    @field_validator("caption")
    @classmethod
    def valid_caption(cls, value):
        return NewMessage.nonblank(value) if value.strip() else ""


class AttachmentView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    type: Literal["photo"]
    caption: str
    mime_type: str
    size: int
    width: int
    height: int


class FileView(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    type: Literal["file"]
    caption: str
    original_name: str
    size: int


class SavedMessage(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    dialog_id: int
    sender_id: int
    client_id: ClientId | None = Field(default=None, exclude_if=lambda value: value is None)
    body: str
    created_at: datetime
    attachments: list[AttachmentView] = Field(default_factory=list)
    files: list[FileView] = Field(default_factory=list)


MessageId = Annotated[int, Field(strict=True, gt=0, le=2147483647)]


class ReceiptUpdate(Input):
    delivered_id: MessageId | None = None
    read_id: MessageId | None = None


class Receipt(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    dialog_id: int
    user_id: int
    delivered_id: int
    read_id: int

    @field_validator("read_id", mode="before")
    @classmethod
    def unread(cls, value):
        return 0 if value is None else value


class DialogView(BaseModel):
    id: int
    peer: Peer
    last_message: SavedMessage | None
    receipts: list[Receipt]


class History(BaseModel):
    items: list[SavedMessage]
    has_more: bool


class TypingSignal(Input):
    type: Literal["typing"]
    dialog_id: int = Field(strict=True, gt=0, le=2147483647)
    active: bool = Field(strict=True)
