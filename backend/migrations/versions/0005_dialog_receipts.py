"""Track the last incoming message delivered to and read by each participant."""

from alembic import op
import sqlalchemy as sa

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "dialog_receipts",
        sa.Column("dialog_id", sa.Integer(), sa.ForeignKey("dialogs.id"), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("delivered_id", sa.Integer(), sa.ForeignKey("messages.id"), nullable=False),
        sa.Column("read_id", sa.Integer(), sa.ForeignKey("messages.id"), nullable=True),
        sa.CheckConstraint("read_id IS NULL OR read_id <= delivered_id", name="receipt_order"),
    )


def downgrade():
    op.drop_table("dialog_receipts")
