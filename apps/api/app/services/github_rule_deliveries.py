"""Retry queued PR reviews without holding a database transaction during GitHub reads."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import settings
from app.models.github import GitHubRuleDelivery, TaskGitHubBranch
from app.models.task import Task
from app.services import github_license, report_rule_check

logger = logging.getLogger(__name__)
MAX_ATTEMPTS = 4


class DeliveryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    action: Literal["opened", "synchronize", "reopened"]
    head: str
    state: Literal["queued", "running", "done", "failed"]
    event_at: datetime
    review: report_rule_check.BranchRuleReview | None


def enabled() -> bool:
    return bool(settings.github_webhook_secret and settings.github_webhook_read_token)


async def process_next(factory: async_sessionmaker[AsyncSession]) -> bool:
    if not enabled():
        return False
    now = datetime.now(UTC)
    async with factory.begin() as session:
        entry = (await session.execute(
            select(GitHubRuleDelivery, TaskGitHubBranch, Task)
            .join(TaskGitHubBranch, GitHubRuleDelivery.branch_id == TaskGitHubBranch.id)
            .join(Task, TaskGitHubBranch.task_id == Task.id)
            .where(
                GitHubRuleDelivery.state.in_(("queued", "running")),
                GitHubRuleDelivery.next_run_at <= now,
            )
            .order_by(GitHubRuleDelivery.next_run_at, GitHubRuleDelivery.created_at)
            .limit(1)
            .with_for_update(of=GitHubRuleDelivery, skip_locked=True)
        )).one_or_none()
        if entry is None:
            return False
        job, branch, task = entry
        scope = settings.github_webhook_repository
        if task.is_deleted or job.attempts >= MAX_ATTEMPTS or (
            scope and scope.lower() != branch.repository.lower()
        ):
            job.state = "failed"
            return True
        try:
            licensed = await github_license.active(session, task.workspace_id)
        except github_license.StatusUnavailable:
            job.next_run_at = now + timedelta(minutes=1)
            return True
        if not licensed:
            job.state = "failed"
            return True
        job.state = "running"
        job.attempts += 1
        job.next_run_at = now + timedelta(minutes=5)
        job_id, attempt, repository, base, head = (
            job.id, job.attempts, branch.repository, job.base, job.head,
        )
        rules = await report_rule_check.project_rules(session, task.product_id)

    try:
        token = settings.github_webhook_read_token.get_secret_value()
        review = await report_rule_check.review(
            token, repository, base, head, rules, datetime.now(UTC),
        )
        if review.head != head:
            raise ValueError("GitHub returned an unexpected commit")
    except Exception as error:
        logger.warning(
            "GitHub rule review %s attempt %s: %s", job_id, attempt, type(error).__name__,
        )
        review = None

    async with factory.begin() as session:
        job = await session.get(GitHubRuleDelivery, job_id, with_for_update=True)
        if job is not None and job.attempts == attempt:
            if review is None:
                job.state = "failed" if attempt >= MAX_ATTEMPTS else "queued"
                job.next_run_at = datetime.now(UTC) + timedelta(seconds=2 ** attempt)
            else:
                job.review = review.model_dump(mode="json")
                job.state = "done"
    return True


async def run_worker(factory: async_sessionmaker[AsyncSession]) -> None:
    while True:
        try:
            if await process_next(factory):
                continue
        except Exception:
            logger.exception("Could not advance GitHub rule reviews")
        await asyncio.sleep(1)
