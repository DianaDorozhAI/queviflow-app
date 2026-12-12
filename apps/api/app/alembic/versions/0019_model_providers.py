"""Keep a separate model connection per provider and bind existing profiles."""

import sqlalchemy as sa
from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "managed_agent",
        sa.Column("provider", sa.String(16), nullable=False, server_default="openai"),
    )
    op.execute(
        """
        UPDATE managed_agent AS profile
        SET provider = connection.provider
        FROM model_connection AS connection
        WHERE connection.owner_id = profile.owner_id
        """
    )
    op.drop_constraint("model_connection_pkey", "model_connection", type_="primary")
    op.create_primary_key("model_connection_pkey", "model_connection", ["owner_id", "provider"])


def downgrade() -> None:
    connection = op.get_bind()
    if connection.scalar(sa.text(
        """
        SELECT EXISTS (
            SELECT owner_id FROM model_connection GROUP BY owner_id HAVING count(*) > 1
            UNION ALL
            SELECT owner_id FROM model_connection WHERE provider NOT IN ('openai', 'codex')
        )
        """
    )):
        raise RuntimeError("The previous version does not support these saved model connections.")
    op.drop_constraint("model_connection_pkey", "model_connection", type_="primary")
    op.create_primary_key("model_connection_pkey", "model_connection", ["owner_id"])
    op.drop_column("managed_agent", "provider")
