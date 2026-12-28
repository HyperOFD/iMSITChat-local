"""Store one processed avatar per account, addressed by a replaceable public ID."""

from alembic import op
import sqlalchemy as sa

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("avatar_id", sa.String(32), nullable=True))
    op.add_column("users", sa.Column("avatar_webp", sa.LargeBinary(), nullable=True))
    op.create_unique_constraint("unique_avatar_id", "users", ["avatar_id"])
    op.create_check_constraint(
        "avatar_complete", "users", "(avatar_id IS NULL) = (avatar_webp IS NULL)"
    )


def downgrade():
    op.drop_constraint("avatar_complete", "users", type_="check")
    op.drop_constraint("unique_avatar_id", "users", type_="unique")
    op.drop_column("users", "avatar_webp")
    op.drop_column("users", "avatar_id")
