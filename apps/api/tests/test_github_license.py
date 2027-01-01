from datetime import UTC, datetime, timedelta

import pytest
from cryptography.fernet import Fernet
from test_agent_tasks import _signup

from app.config import settings


@pytest.mark.asyncio
async def test_plus_connection_requires_licensing_configuration(client, monkeypatch, issue_github_license):
    headers = await _signup(client)
    monkeypatch.setattr(settings, "github_client_id", "synthetic-client-id")
    monkeypatch.setattr(settings, "github_encryption_key", Fernet.generate_key().decode())
    valid_key = settings.github_license_public_key
    for key, enabled in ((None, False), ("invalid", False), (valid_key, True)):
        monkeypatch.setattr(settings, "github_license_public_key", key)
        status = (await client.get("/github/connection", headers=headers)).raise_for_status().json()
        assert status["enabled"] is enabled
        assert status["licensed"] is False


@pytest.mark.asyncio
async def test_downloaded_workspace_requires_matching_signed_license(client, issue_github_license):
    owner = await _signup(client)
    other = await _signup(client, slug="another-team", email="owner@another.example")
    connection = "/github/connection"
    activation = "/github/license"
    email = "owner@acme.example"
    free = (await client.get(connection, headers=owner)).json()
    assert free["licensed"] is False and free["expires_at"] is None
    assert (await client.post("/github/device", headers=owner)).status_code == 402
    expires = datetime.now(UTC) + timedelta(days=30)
    code = issue_github_license(free["team_id"], email, expires)
    expired = issue_github_license(free["team_id"], email, datetime.now(UTC) - timedelta(days=1))
    for headers, address, token in (
        (owner, "wrong@acme.example", code), (other, email, code),
        (owner, email, expired), (owner, email, "fake.code"),
    ):
        result = await client.post(activation, headers=headers, json={"email": address, "code": token})
        assert result.status_code == 422

    result = await client.post(activation, headers=owner, json={"email": email, "code": code})
    assert result.raise_for_status().json()["licensed"] is True
    paid = (await client.get(connection, headers=owner)).raise_for_status().json()
    assert datetime.fromisoformat(paid["expires_at"]) == expires
    assert (await client.get(connection, headers=other)).json()["licensed"] is False
