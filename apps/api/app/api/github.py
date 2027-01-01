"""Connect GitHub per member and record branches and draft PRs on tasks."""
import re
from datetime import UTC, datetime
from time import time
from typing import Annotated
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_session
from app.models import (
    GitHubConnection, GitHubIdentity, Member, Task, TaskGitHubBranch, Workspace,
)
from app.models.github import GitHubRuleDelivery
from app.services import github, github_license, report_rule_check
from app.services.auth import get_current_member
from app.services.github_rule_deliveries import DeliveryOut
from app.services.tasks import get_product_for_workspace

router = APIRouter(tags=["github"])
Current = Annotated[Member, Depends(get_current_member)]
Session = Annotated[AsyncSession, Depends(get_session)]


class ChallengeIn(BaseModel):
    challenge: Annotated[str, StringConstraints(min_length=1, max_length=4000)]


class LicenseIn(BaseModel):
    email: EmailStr
    code: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]


class BranchIn(BaseModel):
    repository: Annotated[
        str, StringConstraints(max_length=141, pattern=r"^[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+$")
    ]


class BranchOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    repository: str
    base: str
    branch: str
    created_by: str
    pull_number: int | None
    pull_author: str | None
    rule_review: report_rule_check.BranchRuleReview | None = None
    rule_deliveries: list[DeliveryOut] = Field(default_factory=list)


def _check_human(member: Member) -> None:
    if member.kind != "human":
        raise HTTPException(403, "human_required")


def _live(connection: GitHubConnection | None) -> bool:
    return connection is not None and (
        connection.expires_at is None or connection.expires_at > time()
    )


async def _connection(session: AsyncSession, member: Member) -> tuple[GitHubConnection, str]:
    _check_human(member)
    await github_license.require(session, member.workspace_id)
    connection = await session.get(GitHubConnection, member.id)
    if connection is None or not _live(connection):
        raise HTTPException(409, "github_reconnect")
    return connection, github.decrypt(connection.encrypted_token)


async def _task(
    session: AsyncSession, task_id: UUID, member: Member, *, lock: bool = False
) -> Task:
    _check_human(member)
    query = select(Task).where(
        Task.id == task_id, Task.workspace_id == member.workspace_id, Task.is_deleted.is_(False)
    )
    task = await session.scalar(query.with_for_update() if lock else query)
    if task is None:
        raise HTTPException(404, "task_not_found")
    await github_license.require(session, member.workspace_id)
    return task


@router.get("/github/connection")
async def connection_status(current: Current, session: Session):
    _check_human(current)
    workspace = await session.get(Workspace, current.workspace_id)
    claims = github_license.verify(workspace.github_license, workspace.id)
    pending = False
    try:
        licensed = await github_license.confirmed(claims)
    except github_license.StatusUnavailable:
        licensed, pending = False, True
    connection = await session.get(GitHubConnection, current.id) if licensed else None
    enabled = github.configured() and github_license.configured()
    login = connection.login if enabled and _live(connection) else None
    return {
        "enabled": enabled, "login": login, "licensed": licensed, "team_id": workspace.id,
        "verification_pending": pending,
        "expires_at": claims.expires_at if licensed else None,
    }


@router.post("/github/license")
async def activate_license(body: LicenseIn, current: Current, session: Session):
    _check_human(current)
    claims = github_license.verify(body.code, current.workspace_id)
    if claims is None or claims.email.casefold() != body.email.casefold():
        raise HTTPException(422, "github_license_invalid")
    if not await github_license.confirmed(claims, refresh=True):
        raise HTTPException(422, "github_license_invalid")
    workspace = await session.get(Workspace, current.workspace_id, with_for_update=True)
    previous = github_license.verify(workspace.github_license, workspace.id)
    if previous is None or claims.expires_at > previous.expires_at or not await github_license.confirmed(previous):
        workspace.github_license = body.code
        await session.flush()
    return await connection_status(current, session)


@router.post("/github/device")
async def start_device(current: Current, session: Session):
    _check_human(current)
    await github_license.require(session, current.workspace_id)
    return await github.authorize(current.id)


@router.post("/github/device/poll")
async def finish_device(body: ChallengeIn, current: Current, session: Session):
    _check_human(current)
    await github_license.require(session, current.workspace_id)
    pending = await github.poll(current.id, body.challenge)
    if "access_token" not in pending:
        return {"login": None, "interval": pending["interval"]}
    token = pending["access_token"]
    profile = await github.api(token, "GET", "/user")
    await session.get(Workspace, current.workspace_id, with_for_update=True)
    await session.get(Member, current.id, with_for_update=True)
    identity = await session.get(GitHubIdentity, current.id)
    if identity is None:
        existing = await session.scalar(
            select(GitHubIdentity.member_id)
            .join(Member, Member.id == GitHubIdentity.member_id)
            .where(
                Member.workspace_id == current.workspace_id,
                GitHubIdentity.github_id == profile["id"],
            )
            .limit(1)
        )
        if existing:
            raise HTTPException(409, "github_identity_mismatch")
        session.add(GitHubIdentity(member_id=current.id, github_id=profile["id"]))
    elif identity.github_id != profile["id"]:
        raise HTTPException(409, "github_identity_mismatch")
    connection = await session.get(GitHubConnection, current.id)
    if connection is None:
        connection = GitHubConnection(member_id=current.id)
        session.add(connection)
    connection.github_id = profile["id"]
    connection.login = profile["login"]
    connection.encrypted_token = github.encrypt(token)
    expiry = pending.get("expires_in")
    connection.expires_at = int(time()) + int(expiry) if expiry is not None else None
    await session.flush()
    return {"login": connection.login, "interval": None}


@router.delete("/github/connection", status_code=204)
async def disconnect(current: Current, session: Session):
    _check_human(current)
    await session.get(Member, current.id, with_for_update=True)
    connection = await session.get(GitHubConnection, current.id)
    if connection is not None:
        await session.delete(connection)
    return Response(status_code=204)


@router.get("/github/repositories")
async def repositories(current: Current, session: Session):
    _, token = await _connection(session, current)
    repos = {}
    async for installation in github.collection(token, "/user/installations", "installations"):
        path = f"/user/installations/{installation['id']}/repositories"
        async for repo in github.collection(token, path, "repositories"):
            if not repo["archived"]:
                repos[repo["id"]] = {
                    "full_name": repo["full_name"], "default_branch": repo["default_branch"]
                }
    return sorted(repos.values(), key=lambda repo: repo["full_name"].lower())


@router.get("/tasks/{task_id}/github", response_model=list[BranchOut])
async def list_branches(task_id: UUID, current: Current, session: Session):
    await _task(session, task_id, current)
    branches = (await session.scalars(
        select(TaskGitHubBranch)
        .where(TaskGitHubBranch.task_id == task_id)
        .order_by(TaskGitHubBranch.repository)
    )).all()
    if not branches:
        return []
    delivery = GitHubRuleDelivery
    order = (delivery.event_at.desc(), delivery.created_at.desc(), delivery.id.desc())
    ranked = select(
        delivery.id, func.row_number().over(
            partition_by=delivery.branch_id, order_by=order,
        ).label("position"),
    ).where(delivery.branch_id.in_([branch.id for branch in branches])).subquery()
    rows = await session.scalars(
        select(delivery).join(ranked, ranked.c.id == delivery.id)
        .where(ranked.c.position <= 8).order_by(*order)
    )
    history = {branch.id: [] for branch in branches}
    for row in rows:
        history[row.branch_id].append(DeliveryOut.model_validate(row))
    return [
        BranchOut.model_validate(branch).model_copy(update={"rule_deliveries": history[branch.id]})
        for branch in branches
    ]


@router.get("/products/{product_id}/github-repositories", response_model=list[str])
async def project_repositories(product_id: UUID, current: Current, session: Session):
    _check_human(current)
    await get_product_for_workspace(session, product_id, current.workspace_id)
    if not await github_license.active(session, current.workspace_id):
        return []
    return (await session.scalars(
        select(TaskGitHubBranch.repository)
        .join(Task, Task.id == TaskGitHubBranch.task_id)
        .where(Task.product_id == product_id, Task.is_deleted.is_(False))
        .distinct().order_by(TaskGitHubBranch.repository)
    )).all()


@router.post("/tasks/{task_id}/github/branches", response_model=BranchOut, status_code=201)
async def create_branch(task_id: UUID, body: BranchIn, current: Current, session: Session):
    await _task(session, task_id, current, lock=True)
    if body.repository.split("/")[1] in (".", ".."):
        raise HTTPException(422, "github_not_found")
    actor, token = await _connection(session, current)
    repo = await github.api(token, "GET", f"/repos/{body.repository}")
    if repo["archived"] or repo.get("permissions", {}).get("push") is False:
        raise HTTPException(403, "github_permission")
    repository = repo["full_name"]
    item = await session.scalar(select(TaskGitHubBranch).where(
        TaskGitHubBranch.task_id == task_id, TaskGitHubBranch.repository == repository
    ))
    if item is not None:
        return item
    base = repo["default_branch"]
    branch = f"queflow/{task_id.hex}"
    path = f"/repos/{repository}/git"
    ref = await github.api(token, "GET", f"{path}/ref/heads/{quote(base, safe='/')}")
    sha = ref["object"]["sha"]
    try:
        await github.api(
            token, "POST", f"{path}/refs", json={"ref": f"refs/heads/{branch}", "sha": sha}
        )
    except github.GitHubResponseError as error:
        if error.upstream_status != 422:
            raise
        existing = await github.api(token, "GET", f"{path}/ref/heads/{branch}")
        if existing["object"]["sha"] != sha:
            raise error
    item = TaskGitHubBranch(
        task_id=task_id, repository=repository, base=base, branch=branch, created_by=actor.login
    )
    session.add(item)
    await session.flush()
    return item


@router.post("/tasks/{task_id}/github/{branch_id}/pull", response_model=BranchOut)
async def create_pull(task_id: UUID, branch_id: UUID, current: Current, session: Session):
    task = await _task(session, task_id, current, lock=True)
    actor, token = await _connection(session, current)
    item = await task_branch(session, task_id, branch_id)
    await open_draft_pull(task, item, actor.login, token)
    await session.flush()
    return item


@router.post("/tasks/{task_id}/github/{branch_id}/rule-review", response_model=BranchOut)
async def review_branch_rules(
    task_id: UUID, branch_id: UUID, current: Current, session: Session,
):
    task = await _task(session, task_id, current)
    _, token = await _connection(session, current)
    branch = await task_branch(session, task_id, branch_id)
    rules = await report_rule_check.project_rules(session, task.product_id)
    checked_at = datetime.now(UTC)
    await session.commit()
    result = await report_rule_check.review(
        token, branch.repository, branch.base, branch.branch, rules, checked_at,
    )
    await _task(session, task_id, current, lock=True)
    current_branch = await task_branch(session, task_id, branch_id)
    await session.refresh(current_branch)
    previous = current_branch.rule_review
    if not previous or datetime.fromisoformat(previous["checked_at"]) < checked_at:
        current_branch.rule_review = result.model_dump(mode="json")
    await session.flush()
    return current_branch


async def task_branch(session: AsyncSession, task_id: UUID, branch_id: UUID) -> TaskGitHubBranch:
    item = await session.get(TaskGitHubBranch, branch_id)
    if item is None or item.task_id != task_id:
        raise HTTPException(404, "github_not_found")
    return item


async def open_draft_pull(
    task: Task, item: TaskGitHubBranch, login: str, token: str,
) -> None:
    if item.pull_number is not None:
        return
    path = f"/repos/{item.repository}/pulls"
    owner = item.repository.split("/")[0]
    existing = await github.api(
        token, "GET", path,
        params={"state": "open", "head": f"{owner}:{item.branch}", "base": item.base},
    )
    if existing:
        pull = existing[0]
    else:
        try:
            pull = await github.api(token, "POST", path, json={
                "title": re.sub(r"\s+", " ", task.title).strip()[:250],
                "body": f"QueviFlow task: {task.id}",
                "head": item.branch, "base": item.base, "draft": True,
            })
        except github.GitHubResponseError as error:
            if error.upstream_status == 422:
                raise HTTPException(409, "github_pull_requires_commits") from None
            raise
    item.pull_number = pull["number"]
    item.pull_author = (pull.get("user") or {}).get("login") or login
