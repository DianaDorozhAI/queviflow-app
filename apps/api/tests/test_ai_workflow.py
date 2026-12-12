"""Exercise the normal setup, queue, review, and human decision API."""

import json

import pytest
from cryptography.fernet import Fernet
from test_agent_tasks import _bootstrap_agent_task, _signup

from app.config import settings
from app.models import AiAttempt, ModelConnection
from app.services import ai_workflows, model_provider


@pytest.mark.asyncio
async def test_claude_and_ollama_use_their_own_request_formats(monkeypatch):
    monkeypatch.setattr(settings, "env", "desktop")
    requests = []

    async def gateway(url, body, **options):
        requests.append((url, body, options))
        if options.get("local"):
            return {"done": True, "message": {"content": '{"ok": true}'}}
        return {
            "stop_reason": "end_turn",
            "content": [{"type": "text", "text": '```json\n{"ok": true}\n```'}],
        }

    monkeypatch.setattr(model_provider, "_request", gateway)
    prompt = {"instructions": "Check the draft", "context": "Draft", "json_result": True}
    for provider, key, model in [
        ("anthropic", "sample-claude-key", "claude-sonnet-4-6"), ("ollama", "", "llama3.2"),
    ]:
        assert json.loads(await model_provider.invoke(provider, key=key, model=model, **prompt)) == {"ok": True}

    claude_url, claude, claude_options = requests[0]
    assert claude_url == "https://api.anthropic.com/v1/messages"
    assert claude_options["headers"]["x-api-key"] == "sample-claude-key"
    assert claude["system"].startswith(prompt["instructions"])
    assert claude["messages"] == [{"role": "user", "content": "Draft"}]
    ollama_url, ollama, ollama_options = requests[1]
    assert ollama_url == "http://127.0.0.1:11434/api/chat"
    assert ollama_options == {"local": True}
    assert ollama["model"] == "llama3.2"
    assert ollama["format"] == "json" and ollama["stream"] is False


@pytest.mark.asyncio
async def test_profiles_keep_separate_provider_connections(client, session_factory, monkeypatch):
    from uuid import UUID

    monkeypatch.setattr(settings, "model_encryption_key", Fernet.generate_key().decode())
    monkeypatch.setattr(settings, "ollama_base_url", "http://127.0.0.1:11434")
    calls = []

    async def fake_invoke(provider, *, key, model, context, json_result=False, **_):
        if key == "rejected-key":
            raise model_provider.ModelError("connection_invalid")
        if context == "Connection check.":
            return "OK"
        calls.append((provider, key, model))
        if json_result:
            assert json.loads(context)["draft_to_review"] == "Draft"
            return '{"verdict":"ready","findings":"Checked"}'
        return "Draft"

    monkeypatch.setattr(model_provider, "invoke", fake_invoke)
    owner = await _signup(client)
    other = await _signup(client, slug="other-team", email="owner@other.example")

    async def connect(provider, model, key=None):
        body = {"provider": provider, "model": model}
        if key is not None:
            body["api_key"] = key
        return await client.put("/ai/connection", headers=owner, json=body)

    assert (await connect("openai", "draft-model", "openai-test-key")).status_code == 200
    legacy_input = {"name": "Author", "instructions": "Write the draft"}
    worker = (await client.post("/ai/profiles", headers=owner, json=legacy_input)).raise_for_status().json()
    assert worker["provider"] == "openai"
    assert (await connect("anthropic", "claude-default", "claude-test-key")).status_code == 200
    assert (await connect("anthropic", "wrong-model", "rejected-key")).status_code == 422
    all_connections = (await connect("ollama", "local-model")).raise_for_status()
    assert [(item["provider"], item["model"]) for item in all_connections.json()["connections"]] == [
        ("openai", "draft-model"), ("anthropic", "claude-default"), ("ollama", "local-model"),
    ]
    assert "test-key" not in all_connections.text
    assert (await client.get("/ai/setup", headers=other)).json()["connections"] == []

    reviewer_input = {"name": "Reviewer", "instructions": "Check the draft", "provider": "anthropic",
                      "model": "claude-review"}
    assert (await client.post("/ai/profiles", headers=other, json=reviewer_input)).status_code == 409
    reviewer = (await client.post("/ai/profiles", headers=owner, json=reviewer_input)).raise_for_status().json()
    assert (await client.put(
        f"/ai/profiles/{worker['id']}", headers=owner, json=legacy_input,
    )).json()["provider"] == "openai"

    _, _, task_id, _, _ = await _bootstrap_agent_task(client, owner)
    (await client.patch(f"/tasks/{task_id}", headers=owner, json={"assignee_id": None})).raise_for_status()
    path = f"/ai/tasks/{task_id}"
    started = (await client.post(
        f"{path}/start", headers=owner, json={"worker_id": worker["id"], "reviewer_id": reviewer["id"]},
    )).raise_for_status().json()["attempts"][0]
    assert (await client.put(f"/ai/profiles/{reviewer['id']}", headers=owner, json={
        **reviewer_input, "provider": "ollama", "model": None,
    })).json()["provider"] == "ollama"
    assert await ai_workflows.process_next(session_factory)
    assert await ai_workflows.process_next(session_factory)
    assert calls == [
        ("openai", "openai-test-key", "draft-model"), ("anthropic", "claude-test-key", "claude-review"),
    ]
    assert (await client.get(path, headers=owner)).json()["attempts"][0]["review"]["verdict"] == "ready"
    (await client.post(
        f"{path}/decision", headers=owner, json={"attempt_id": started["id"], "decision": "cancel"},
    )).raise_for_status()

    started = (await client.post(
        f"{path}/start", headers=owner, json={"worker_id": worker["id"]},
    )).raise_for_status().json()["attempts"][0]
    async with session_factory.begin() as session:
        attempt = await session.get(AiAttempt, UUID(started["id"]))
        snapshot = dict(attempt.snapshot)
        work = dict(snapshot["work"])
        snapshot["provider"] = work.pop("provider")
        attempt.snapshot = {**snapshot, "work": work}
    assert await ai_workflows.process_next(session_factory)
    assert calls[-1] == ("openai", "openai-test-key", "draft-model")


@pytest.mark.asyncio
async def test_launch_templates_are_reusable_and_private(client, monkeypatch):
    monkeypatch.setattr(settings, "model_encryption_key", Fernet.generate_key().decode())

    async def fake_complete(**_):
        return "OK"

    monkeypatch.setattr(model_provider, "complete", fake_complete)
    owner = await _signup(client)
    stranger = await _signup(client, slug="unrelated", email="owner@unrelated.example")
    connection = {"api_key": "test-provider-key", "model": "worker-model"}
    for member in (owner, stranger):
        saved = await client.put("/ai/connection", headers=member, json=connection)
        assert saved.status_code == 200
    _, agent, task_id, _, _ = await _bootstrap_agent_task(client, owner)
    assert (
        await client.patch(f"/tasks/{task_id}", headers=owner, json={"assignee_id": None})
    ).status_code == 200

    profiles = []
    for name in ("Analyst", "Reviewer"):
        response = await client.post(
            "/ai/profiles", headers=owner, json={"name": name, "instructions": "Check the task."}
        )
        assert response.status_code == 201
        profiles.append(response.json()["id"])
    worker, reviewer = profiles
    body = {"name": " Weekly analysis ", "worker_id": worker, "reviewer_id": reviewer}
    path = "/ai/templates"
    saved = await client.post(path, headers=owner, json=body)
    assert saved.status_code == 201 and saved.json()["name"] == "Weekly analysis"
    template = saved.json()
    template_path = f"{path}/{template['id']}"
    assert (await client.get(path, headers=owner)).json() == [template]
    assert (await client.get(path, headers=stranger)).json() == []
    assert (await client.get(path, headers=agent)).status_code == 401
    assert (await client.put(template_path, headers=stranger, json=body)).status_code == 404
    assert (await client.delete(template_path, headers=stranger)).status_code == 404
    assert (await client.post(path, headers=stranger, json=body)).status_code == 404
    duplicate_agent = {**body, "reviewer_id": worker}
    assert (await client.post(path, headers=owner, json=duplicate_agent)).status_code == 422

    workflow = f"/ai/tasks/{task_id}"
    assert (await client.get(workflow, headers=owner)).json()["attempts"] == []
    changed = await client.put(
        template_path, headers=owner, json={**body, "name": "Solo analysis", "reviewer_id": None}
    )
    assert changed.status_code == 200 and changed.json()["reviewer_id"] is None
    selection = {
        key: changed.json()[key] for key in ("worker_id", "reviewer_id")
    }
    started = await client.post(f"{workflow}/start", headers=owner, json=selection)
    assert started.status_code == 201 and started.json()["attempts"][0]["reviewer"] is None
    assert (await client.delete(template_path, headers=owner)).status_code == 204
    assert (await client.get(path, headers=owner)).json() == []
    assert len((await client.get(workflow, headers=owner)).json()["attempts"]) == 1


@pytest.mark.asyncio
async def test_managed_workflow_with_human_rework(client, session_factory, monkeypatch):
    monkeypatch.setattr(settings, "model_encryption_key", Fernet.generate_key().decode())
    contexts = []

    async def fake_complete(
        *, key, model, instructions, context, max_tokens=1700, json_result=False
    ):
        assert key == "test-provider-key"
        if max_tokens == 16:
            return "OK"
        contexts.append((model, instructions, json.loads(context)))
        if json_result:
            return (
                '{"verdict":"ready","findings":"The draft matches the task.","evidence":["Title"]}'
            )
        return "Draft for human review"

    monkeypatch.setattr(model_provider, "complete", fake_complete)
    human = await _signup(client)
    stranger = await _signup(client, slug="unrelated", email="owner@unrelated.example")
    _, agent, task_id, _, _ = await _bootstrap_agent_task(client, human)
    task_path = f"/tasks/{task_id}"
    assert (
        await client.patch(task_path, headers=human, json={"assignee_id": None})
    ).status_code == 200
    workflow = f"/ai/tasks/{task_id}"

    connected = await client.put(
        "/ai/connection",
        headers=human,
        json={"api_key": "test-provider-key", "model": "worker-model"},
    )
    assert connected.status_code == 200 and connected.json()["connected"]
    assert "test-provider-key" not in connected.text
    async with session_factory() as session:
        owner_id = (await client.get("/auth/me", headers=human)).json()["id"]
        from uuid import UUID

        connection = await session.get(ModelConnection, (UUID(owner_id), "openai"))
        assert connection.encrypted_key != "test-provider-key"

    worker = (
        await client.post(
            "/ai/profiles", headers=human, json={"name": "Writer", "instructions": "Write a draft."}
        )
    ).json()
    reviewer = (
        await client.post(
            "/ai/profiles",
            headers=human,
            json={
                "name": "Reviewer",
                "instructions": "Inspect the facts.",
                "model": "review-model",
            },
        )
    ).json()
    assert (await client.get(workflow, headers=stranger)).status_code == 404
    assert (await client.get(workflow, headers=agent)).status_code == 401
    assert (
        await client.post(
            f"{workflow}/start",
            headers=human,
            json={"worker_id": worker["id"], "reviewer_id": worker["id"]},
        )
    ).status_code == 422

    assignment = {"worker_id": worker["id"], "reviewer_id": reviewer["id"]}
    started = await client.post(f"{workflow}/start", headers=human, json=assignment)
    assert started.status_code == 201
    first_id = started.json()["attempts"][0]["id"]
    assert (
        await client.post(f"{workflow}/start", headers=human, json=assignment)
    ).status_code == 409
    assert (
        await client.patch(task_path, headers=human, json={"status": "done"})
    ).status_code == 409
    assert (
        await client.post(
            f"{workflow}/decision",
            headers=human,
            json={"attempt_id": first_id, "decision": "approve"},
        )
    ).status_code == 409

    assert await ai_workflows.process_next(session_factory)
    assert await ai_workflows.process_next(session_factory)
    current = (await client.get(workflow, headers=human)).json()["attempts"][0]
    assert current["state"] == "approval"
    assert current["review"]["verdict"] == "ready"
    assert (await client.get(task_path, headers=human)).json()["status"] == "awaiting_review"
    assert contexts[0][0] == "worker-model"
    assert contexts[1][0] == "review-model"
    assert contexts[1][2]["draft_to_review"] == "Draft for human review"

    decision = {"attempt_id": first_id, "decision": "changes"}
    assert (
        await client.post(f"{workflow}/decision", headers=human, json=decision)
    ).status_code == 422
    revised = await client.post(
        f"{workflow}/decision", headers=human, json={**decision, "feedback": "Include one example."}
    )
    assert revised.status_code == 200
    second, first = revised.json()["attempts"]
    assert first["state"] == "rework" and first["draft"]
    assert await ai_workflows.process_next(session_factory)
    assert await ai_workflows.process_next(session_factory)
    assert contexts[2][2]["feedback"] == "Include one example."
    assert not await ai_workflows.process_next(session_factory)
    approved = await client.post(
        f"{workflow}/decision",
        headers=human,
        json={"attempt_id": second["id"], "decision": "approve"},
    )
    assert approved.status_code == 200
    assert approved.json()["attempts"][0]["state"] == "approved"
    assert (await client.get(task_path, headers=human)).json()["status"] == "done"


@pytest.mark.asyncio
async def test_solo_run_returns_to_the_human_after_rework(client, session_factory, monkeypatch):
    monkeypatch.setattr(settings, "model_encryption_key", Fernet.generate_key().decode())
    inputs = []

    async def fake_complete(
        *, key, model, instructions, context, max_tokens=1700, json_result=False
    ):
        if max_tokens == 16:
            return "OK"
        assert not json_result
        assert instructions.endswith("Summarize customer feedback.")
        inputs.append(json.loads(context))
        return "Summary of feedback"

    monkeypatch.setattr(model_provider, "complete", fake_complete)
    human = await _signup(client)
    _, _, task_id, _, _ = await _bootstrap_agent_task(client, human)
    task_path = f"/tasks/{task_id}"
    workflow = f"/ai/tasks/{task_id}"
    assert (
        await client.patch(task_path, headers=human, json={"assignee_id": None})
    ).status_code == 200
    connected = await client.put(
        "/ai/connection",
        headers=human,
        json={"api_key": "test-provider-key", "model": "worker-model"},
    )
    assert connected.status_code == 200
    analyst = await client.post(
        "/ai/profiles",
        headers=human,
        json={"name": "Feedback analyst", "instructions": "Summarize customer feedback."},
    )
    assert analyst.status_code == 201
    started = await client.post(
        f"{workflow}/start", headers=human, json={"worker_id": analyst.json()["id"]}
    )
    assert started.status_code == 201
    first = started.json()["attempts"][0]
    assert first["reviewer"] is None

    assert await ai_workflows.process_next(session_factory)
    assert not await ai_workflows.process_next(session_factory)
    current = (await client.get(workflow, headers=human)).json()["attempts"][0]
    assert current["state"] == "approval"
    assert current["draft"] == "Summary of feedback" and current["review"] is None
    assert (await client.get(task_path, headers=human)).json()["status"] == "awaiting_review"

    revised = await client.post(
        f"{workflow}/decision",
        headers=human,
        json={"attempt_id": first["id"], "decision": "changes", "feedback": "Add an example."},
    )
    assert revised.status_code == 200
    second = revised.json()["attempts"][0]
    assert await ai_workflows.process_next(session_factory)
    assert not await ai_workflows.process_next(session_factory)
    assert len(inputs) == 2 and inputs[1]["feedback"] == "Add an example."
    approved = await client.post(
        f"{workflow}/decision",
        headers=human,
        json={"attempt_id": second["id"], "decision": "approve"},
    )
    assert approved.status_code == 200
    assert approved.json()["attempts"][0]["reviewer"] is None
    assert (await client.get(task_path, headers=human)).json()["status"] == "done"


@pytest.mark.asyncio
async def test_project_rule_provenance_and_attempt_snapshot(client, session_factory, monkeypatch):
    monkeypatch.setattr(settings, "model_encryption_key", Fernet.generate_key().decode())
    contexts = []

    async def fake_complete(*, context, max_tokens=1700, json_result=False, **_):
        if max_tokens == 16:
            return "OK"
        contexts.append(json.loads(context))
        if json_result:
            return '{"verdict":"ready","findings":"Policy applied.","evidence":["Project rule"]}'
        return "Use the restaurant time zone."

    monkeypatch.setattr(model_provider, "complete", fake_complete)
    owner = await _signup(client)
    stranger = await _signup(client, slug="other-context", email="owner@other.example")
    _, agent, source_id, product_id, area_id = await _bootstrap_agent_task(client, owner)
    rule_path = f"/products/{product_id}/rules"
    create_path = f"/tasks/{source_id}/project-rules"
    source_url = "https://github.com/example/reporting/pull/42"
    body = {"text": " Use the restaurant time zone for date filters. ", "source_url": source_url}
    assert (await client.get(rule_path, headers=stranger)).status_code == 404
    assert (await client.post(create_path, headers=stranger, json=body)).status_code == 404
    assert (await client.post(create_path, headers=agent, json=body)).status_code == 401
    unsafe_source = {**body, "source_url": "javascript:alert(1)"}
    assert (await client.post(create_path, headers=owner, json=unsafe_source)).status_code == 422

    response = await client.post(create_path, headers=owner, json=body)
    assert response.status_code == 201
    saved = response.json()
    assert saved["source_task_id"] == source_id
    assert saved["source_task_title"] == "Add CSV export"
    assert saved["created_by_name"] == "Owner"
    assert (await client.get(rule_path, headers=owner)).json() == [saved]

    target = await client.post(
        "/tasks",
        headers=owner,
        json={
            "product_id": product_id,
            "area_id": area_id,
            "type_key": "feature",
            "title": "Add date filters",
            "custom_fields": {"what": "date filters"},
        },
    )
    assert target.status_code == 201
    target_id = target.json()["id"]
    attached = await client.post(f"/tasks/{target_id}/attachments", headers=owner,
        files={"file": ("notes.md", "# Example\nUse the agreed date boundary.", "text/markdown")})
    assert attached.status_code == 201, attached.text
    upload = await client.post(f"/tasks/{target_id}/attachments", headers=owner,
        files={"file": ("example.pdf", b"%PDF-1.6", "application/pdf")})
    assert upload.status_code == 201, upload.text
    workflow = f"/ai/tasks/{target_id}"
    connection = {"api_key": "test-provider-key", "model": "worker-model"}
    assert (await client.put("/ai/connection", headers=owner, json=connection)).status_code == 200
    profiles = []
    for name in ("Worker", "Reviewer"):
        profile = await client.post(
            "/ai/profiles", headers=owner, json={"name": name, "instructions": "Check the task."}
        )
        assert profile.status_code == 201
        profiles.append(profile.json()["id"])
    run = {"worker_id": profiles[0], "reviewer_id": profiles[1], "project_rule_ids": [saved["id"]]}
    response = await client.post(f"{workflow}/start", headers=owner, json=run)
    assert response.status_code == 201, response.text
    expected = [{
        "id": saved["id"], "text": body["text"].strip(),
        "source_task_id": source_id, "source_url": source_url,
    }]
    attempt = response.json()["attempts"][0]
    assert attempt["project_rules"] == expected
    assert {file["name"]: file["state"] for file in attempt["attachments"]} == {
        "notes.md": "included", "example.pdf": "unsupported",
    }
    assert all("text" not in file for file in attempt["attachments"])

    archive_path = f"{rule_path}/{saved['id']}"
    archived = await client.patch(archive_path, headers=owner, json={"is_archived": True})
    assert archived.status_code == 200 and archived.json()["is_archived"]
    assert await ai_workflows.process_next(session_factory)
    assert await ai_workflows.process_next(session_factory)
    assert [context["project_rules"] for context in contexts] == [expected, expected]
    assert [context["attachments"] for context in contexts] == [[{
        "name": "notes.md", "state": "included", "text": "# Example\nUse the agreed date boundary.",
    }]] * 2

    decision = {"attempt_id": attempt["id"], "decision": "approve"}
    approved = await client.post(f"{workflow}/decision", headers=owner, json=decision)
    assert approved.status_code == 200
    stale = await client.post(f"{workflow}/start", headers=owner, json=run)
    assert stale.status_code == 409 and stale.json()["detail"] == "project_rule_unavailable"
    previous = (await client.get(workflow, headers=owner)).json()["attempts"]
    assert len(previous) == 1 and previous[0]["project_rules"] == expected

    restored = await client.patch(archive_path, headers=owner, json={"is_archived": False})
    assert restored.status_code == 200 and not restored.json()["is_archived"]
    assert (await client.post(f"{workflow}/start", headers=owner, json=run)).status_code == 201


@pytest.mark.asyncio
async def test_import_rules_once_with_a_shared_source_and_journal_entry(client):
    owner = await _signup(client)
    _, _, task_id, product_id, _ = await _bootstrap_agent_task(client, owner)
    path = f"/tasks/{task_id}/project-rules/import"
    texts = [f"Requirement {number}" for number in range(40)]
    source = "https://docs.google.com/document/d/sample/edit"
    response = await client.post(path, headers=owner, json={"texts": texts, "source_url": source})
    assert response.status_code == 201, response.text
    assert [rule["text"] for rule in response.json()] == texts
    repeat = await client.post(path, headers=owner, json={"texts": texts, "source_url": source})
    assert repeat.status_code == 201 and repeat.json() == []
    records = (await client.get(f"/products/{product_id}/rules", headers=owner)).json()
    assert len(records) == 40
    assert all(record["source_url"] == source and record["source_task_id"] == task_id for record in records)
    events = (await client.get("/events?kind=project_rule_created", headers=owner)).json()
    assert [event["task_id"] for event in events] == [task_id]
