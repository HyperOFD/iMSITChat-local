"""Store an optional public display name and status for each account."""

from alembic import op
import sqlalchemy as sa

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "users", sa.Column("display_name", sa.String(64), nullable=False, server_default="")
    )
    op.add_column("users", sa.Column("status", sa.String(140), nullable=False, server_default=""))


def downgrade():
    op.drop_column("users", "status")
    op.drop_column("users", "display_name")
