"""Model credentials, managed agent profiles, and individual workflow attempts."""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, uuid_pk


class ModelConnection(Base, TimestampMixin):
    __tablename__ = "model_connection"

    owner_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("member.id", ondelete="CASCADE"), primary_key=True
    )
    encrypted_key: Mapped[str] = mapped_column(Text, nullable=False)
    default_model: Mapped[str] = mapped_column(String(120), nullable=False)
    provider: Mapped[str] = mapped_column(String(16), primary_key=True, default="openai")


class ManagedAgent(Base, TimestampMixin):
    __tablename__ = "managed_agent"

    agent_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("member.id", ondelete="CASCADE"), primary_key=True
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("member.id", ondelete="CASCADE"), index=True
    )
    instructions: Mapped[str] = mapped_column(Text, nullable=False)
    model: Mapped[str | None] = mapped_column(String(120))
    provider: Mapped[str] = mapped_column(String(16), nullable=False, default="openai")


class AiLaunchTemplate(Base, TimestampMixin):
    __tablename__ = "ai_launch_template"
    __table_args__ = (
        CheckConstraint("worker_id <> reviewer_id", name="ck_ai_launch_template_distinct_agents"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    owner_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("member.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    worker_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("managed_agent.agent_id", ondelete="CASCADE")
    )
    reviewer_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("managed_agent.agent_id", ondelete="CASCADE")
    )


class AiAttempt(Base, TimestampMixin):
    __tablename__ = "ai_attempt"
    __table_args__ = (UniqueConstraint("task_id", "number", name="uq_ai_attempt_number"),)

    id: Mapped[uuid.UUID] = uuid_pk()
    task_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("task.id", ondelete="CASCADE")
    )
    owner_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("member.id", ondelete="CASCADE")
    )
    number: Mapped[int] = mapped_column(Integer, nullable=False)
    state: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    # Personality, selected models and task inputs are fixed for this attempt.
    snapshot: Mapped[dict] = mapped_column(JSONB, nullable=False)
    draft: Mapped[str | None] = mapped_column(Text)
    review: Mapped[dict | None] = mapped_column(JSONB)
    feedback: Mapped[str | None] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(String(48))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
