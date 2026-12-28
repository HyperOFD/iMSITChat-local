from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("username ~ '^[a-z0-9_]{3,32}$'", name="valid_username"),
        CheckConstraint("role IN ('user', 'admin')", name="valid_role"),
        UniqueConstraint("avatar_id", name="unique_avatar_id"),
        CheckConstraint("(avatar_id IS NULL) = (avatar_webp IS NULL)", name="avatar_complete"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(32), unique=True)
    display_name: Mapped[str] = mapped_column(String(64), server_default="")
    status: Mapped[str] = mapped_column(String(140), server_default="")
    avatar_id: Mapped[str | None] = mapped_column(String(32))
    avatar_webp: Mapped[bytes | None] = mapped_column(
        LargeBinary, deferred=True, deferred_raiseload=True
    )
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(5), server_default=text("'user'"))


class LoginSession(Base):
    __tablename__ = "sessions"
    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)


class Dialog(Base):
    __tablename__ = "dialogs"
    __table_args__ = (
        UniqueConstraint("first_id", "second_id", name="dialog_pair"),
        CheckConstraint("first_id < second_id", name="ordered_pair"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    first_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    second_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    receipts: Mapped[list["DialogReceipt"]] = relationship(
        lazy="raise", order_by="DialogReceipt.user_id"
    )


class DialogReceipt(Base):
    __tablename__ = "dialog_receipts"
    __table_args__ = (
        CheckConstraint("read_id IS NULL OR read_id <= delivered_id", name="receipt_order"),
    )
    dialog_id: Mapped[int] = mapped_column(ForeignKey("dialogs.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    delivered_id: Mapped[int] = mapped_column(ForeignKey("messages.id"))
    read_id: Mapped[int | None] = mapped_column(ForeignKey("messages.id"))


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (
        Index("ix_messages_dialog_id_id", "dialog_id", "id"),
        UniqueConstraint("dialog_id", "sender_id", "client_id", name="message_operation"),
        CheckConstraint("char_length(body) BETWEEN 1 AND 4000", name="body_length"),
    )
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    dialog_id: Mapped[int] = mapped_column(ForeignKey("dialogs.id"))
    sender_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    client_id: Mapped[str | None] = mapped_column(String(32))
    body: Mapped[str] = mapped_column(String(4000))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    uploads: Mapped[list["Attachment"]] = relationship(lazy="selectin", order_by="Attachment.id")

    # APK 1.2.0 treats every entry in attachments as an inline photograph.
    @property
    def attachments(self):
        return [item for item in self.uploads if item.type == "photo"]

    @property
    def files(self):
        return [item for item in self.uploads if item.type == "file"]


class Attachment(Base):
    __tablename__ = "attachments"
    __table_args__ = (
        CheckConstraint(
            "size > 0 AND ((type = 'photo' AND thumbnail_key IS NOT NULL AND "
            "width IS NOT NULL AND width > 0 AND height IS NOT NULL AND height > 0) OR "
            "(type = 'file' AND thumbnail_key IS NULL AND width IS NULL AND height IS NULL))",
            name="attachment_dimensions",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    message_id: Mapped[int] = mapped_column(ForeignKey("messages.id"), index=True)
    type: Mapped[str] = mapped_column(String(16))
    caption: Mapped[str] = mapped_column(String(4000))
    original_name: Mapped[str] = mapped_column(String(255))
    source_digest: Mapped[str] = mapped_column(String(64))
    storage_key: Mapped[str] = mapped_column(String(48), unique=True)
    thumbnail_key: Mapped[str | None] = mapped_column(String(48), unique=True)
    mime_type: Mapped[str] = mapped_column(String(64))
    size: Mapped[int]
    width: Mapped[int | None]
    height: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
