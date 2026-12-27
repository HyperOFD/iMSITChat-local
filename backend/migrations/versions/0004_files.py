"""Allow download-only attachments without an image or a thumbnail."""

from alembic import op
import sqlalchemy as sa

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None

shape = (
    "size > 0 AND ((type = 'photo' AND thumbnail_key IS NOT NULL AND "
    "width IS NOT NULL AND width > 0 AND height IS NOT NULL AND height > 0) OR "
    "(type = 'file' AND thumbnail_key IS NULL AND width IS NULL AND height IS NULL))"
)


def upgrade():
    op.drop_constraint("attachment_dimensions", "attachments", type_="check")
    for field in ("thumbnail_key", "width", "height"):
        op.alter_column("attachments", field, nullable=True)
    op.create_check_constraint("attachment_dimensions", "attachments", shape)


def downgrade():
    if op.get_bind().scalar(
        sa.text("SELECT EXISTS (SELECT 1 FROM attachments WHERE type = 'file')")
    ):
        raise RuntimeError("Откат к 0003 невозможен, пока в истории есть файлы.")
    op.drop_constraint("attachment_dimensions", "attachments", type_="check")
    for field in ("thumbnail_key", "width", "height"):
        op.alter_column("attachments", field, nullable=False)
    op.create_check_constraint(
        "attachment_dimensions", "attachments", "size > 0 AND width > 0 AND height > 0"
    )
