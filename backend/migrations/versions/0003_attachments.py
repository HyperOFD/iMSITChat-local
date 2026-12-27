"""Store attachment metadata and a per-sender operation key for photo retries."""

from alembic import op
import sqlalchemy as sa

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("messages", sa.Column("client_id", sa.String(32), nullable=True))
    op.create_unique_constraint(
        "message_operation", "messages", ["dialog_id", "sender_id", "client_id"]
    )
    op.create_table(
        "attachments",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("message_id", sa.Integer(), sa.ForeignKey("messages.id"), nullable=False),
        sa.Column("type", sa.String(16), nullable=False),
        sa.Column("caption", sa.String(4000), nullable=False),
        sa.Column("original_name", sa.String(255), nullable=False),
        sa.Column("source_digest", sa.String(64), nullable=False),
        sa.Column("storage_key", sa.String(48), unique=True, nullable=False),
        sa.Column("thumbnail_key", sa.String(48), unique=True, nullable=False),
        sa.Column("mime_type", sa.String(64), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("width", sa.Integer(), nullable=False),
        sa.Column("height", sa.Integer(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.CheckConstraint("size > 0 AND width > 0 AND height > 0", name="attachment_dimensions"),
    )
    op.create_index("ix_attachments_message_id", "attachments", ["message_id"])


def downgrade():
    op.drop_table("attachments")
    op.drop_constraint("message_operation", "messages", type_="unique")
    op.drop_column("messages", "client_id")
