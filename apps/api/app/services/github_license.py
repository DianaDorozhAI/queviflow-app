"""Check signed workspace licenses and the refund status of Robokassa purchases."""

from base64 import b64decode
from datetime import UTC, datetime
from time import monotonic
from typing import Literal
from uuid import UUID

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, Field, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import Workspace


class Claims(BaseModel):
    plan: Literal["queflow-github", "queviflow-plus-v2"]
    workspace_id: UUID
    email: str
    expires_at: AwareDatetime
    status_id: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")


STATUS_URL = "https://pay.queviflow.ru/licenses/status"
_cache: dict[str, tuple[float, bool]] = {}


class StatusUnavailable(HTTPException):
    def __init__(self) -> None:
        super().__init__(503, "github_license_status_unavailable")


async def _lookup(status_id: str) -> bool:
    # Never send the license, order link, workspace ID, email or GitHub credentials.
    async with httpx.AsyncClient(timeout=3, trust_env=False, follow_redirects=False) as client:
        response = await client.post(STATUS_URL, json={"status_id": status_id})
        data = response.raise_for_status().json()
        if not isinstance(data, dict) or not isinstance(data.get("active"), bool):
            raise ValueError("Invalid license status")
        return data["active"]


async def confirmed(claims: Claims | None, *, refresh: bool = False) -> bool:
    if claims is None:
        return False
    if claims.plan == "queflow-github":
        return True
    key = claims.status_id
    if not key:
        return False
    now = monotonic()
    cached = _cache.get(key)
    if not refresh and cached and cached[0] > now:
        return cached[1]
    try:
        result = await _lookup(key)
    except (httpx.HTTPError, ValueError):
        raise StatusUnavailable() from None
    if len(_cache) >= 1024:
        _cache.clear()
    _cache[key] = (now + 60, result)
    return result


def _decode(value: str) -> bytes:
    return b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)


def _verification_key() -> Ed25519PublicKey | None:
    value = settings.github_license_public_key
    if not value:
        return None
    try:
        return Ed25519PublicKey.from_public_bytes(_decode(value))
    except ValueError:
        return None


def configured() -> bool:
    return _verification_key() is not None


def verify(token: str | None, workspace_id: UUID) -> Claims | None:
    if not token or len(token) > 4000:
        return None
    verifier = _verification_key()
    if verifier is None:
        return None
    try:
        encoded, signature = token.split(".")
        payload = _decode(encoded)
        verifier.verify(_decode(signature), payload)
        claims = Claims.model_validate_json(payload)
    except (ValueError, InvalidSignature, ValidationError):
        return None
    if claims.workspace_id != workspace_id or claims.expires_at <= datetime.now(UTC):
        return None
    return claims


async def active(session: AsyncSession, workspace_id: UUID) -> bool:
    workspace = await session.get(Workspace, workspace_id)
    return workspace is not None and await confirmed(verify(workspace.github_license, workspace_id))


async def require(session: AsyncSession, workspace_id: UUID) -> None:
    if not await active(session, workspace_id):
        raise HTTPException(402, "github_license_required")
