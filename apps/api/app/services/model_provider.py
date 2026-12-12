"""Model providers for managed task runs."""

import asyncio
import hmac
import json
from tempfile import TemporaryDirectory
from typing import Literal
from urllib.parse import urlsplit

import httpx
from cryptography.fernet import Fernet, InvalidToken

from app.config import settings

DEFAULT_MODEL = "gpt-4.1-mini"
Provider = Literal["openai", "anthropic", "ollama", "codex"]
DEFAULT_MODELS: dict[Provider, str] = {
    "openai": DEFAULT_MODEL,
    "anthropic": "claude-sonnet-4-6",
    "ollama": "",
    "codex": "default",
}


class ModelError(Exception):
    """A stable, user-safe error code."""


def local_codex_available() -> bool:
    return bool(
        settings.local_codex_executable and len(settings.local_codex_pairing_code or "") >= 20
    )


def ollama_url() -> str | None:
    if settings.env == "desktop":
        return "http://127.0.0.1:11434"
    url = (settings.ollama_base_url or "").strip().rstrip("/")
    try:
        parts = urlsplit(url)
        if (
            parts.scheme in ("http", "https") and parts.hostname and not parts.username
            and parts.password is None and not parts.query and not parts.fragment
        ):
            return url
    except ValueError:
        pass
    return None


def available_providers() -> list[Provider]:
    providers: list[Provider] = ["openai", "anthropic"]
    if ollama_url():
        providers.append("ollama")
    if local_codex_available():
        providers.append("codex")
    return providers


async def invoke(provider: str, **kwargs) -> str:
    if provider == "openai":
        return await complete(**kwargs)
    if provider == "anthropic":
        return await complete_anthropic(**kwargs)
    if provider == "ollama":
        return await complete_ollama(**kwargs)
    if provider == "codex":
        return await complete_codex(**kwargs)
    raise ModelError("provider_disabled")


async def complete_codex(
    *,
    key: str,
    model: str,
    instructions: str,
    context: str,
    max_tokens: int = 1700,
    json_result: bool = False,
) -> str:
    if not local_codex_available():
        raise ModelError("codex_unavailable")
    if not hmac.compare_digest(key.encode(), settings.local_codex_pairing_code.encode()):
        raise ModelError("connection_invalid")
    args = [
        settings.local_codex_executable,
        "exec",
        "--ignore-user-config",
        "--ephemeral",
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "--disable",
        "shell_tool",
        "--disable",
        "shell_snapshot",
        "--disable",
        "apps",
        "-c",
        'web_search="disabled"',
        "-c",
        'model_reasoning_effort="low"',
        "--json",
    ]
    if model != "default":
        args.append(f"--model={model}")
    prompt = f"{instructions}\nDo not use tools. Reply in at most {max_tokens} tokens.\n\n{context}"
    if json_result:
        prompt += "\nReturn raw JSON without Markdown fences."
    with TemporaryDirectory(prefix="queflow-codex-") as cwd:
        try:
            child = await asyncio.create_subprocess_exec(
                *args,
                "-",
                cwd=cwd,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
        except OSError:
            raise ModelError("codex_unavailable") from None
        try:
            async with asyncio.timeout(80):
                output, _ = await child.communicate(prompt.encode())
        except TimeoutError:
            raise ModelError("provider_timeout") from None
        finally:
            if child.returncode is None:
                try:
                    child.kill()
                except ProcessLookupError:
                    pass
                await child.wait()
    if child.returncode:
        raise ModelError("codex_failed")
    answers = []
    for line in output.decode(errors="replace").splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        item = event.get("item", {})
        if event.get("type") == "item.completed" and item.get("type") == "agent_message":
            answers.append(item.get("text", ""))
    if not answers or not answers[-1].strip():
        raise ModelError("invalid_response")
    return _content(answers[-1], json_result)


def key_cipher() -> Fernet:
    try:
        return Fernet((settings.model_encryption_key or "").encode())
    except ValueError:
        raise ModelError("encryption_unavailable") from None


def decrypt_key(value: str) -> str:
    try:
        return key_cipher().decrypt(value.encode()).decode()
    except InvalidToken:
        raise ModelError("connection_invalid") from None


async def complete(
    *,
    key: str,
    model: str,
    instructions: str,
    context: str,
    max_tokens: int = 1700,
    json_result: bool = False,
) -> str:
    body = {
        "model": model,
        "messages": [
            {"role": "system", "content": instructions},
            {"role": "user", "content": context},
        ],
        "max_completion_tokens": max_tokens,
        "store": False,
    }
    if json_result:
        body["response_format"] = {"type": "json_object"}
    payload = await _request(
        "https://api.openai.com/v1/chat/completions", body,
        headers={"Authorization": f"Bearer {key}"},
    )
    try:
        choice = payload["choices"][0]
        content = choice["message"]["content"]
        if choice.get("finish_reason") not in ("stop", None):
            raise ModelError("invalid_response")
    except (KeyError, TypeError, IndexError, AttributeError):
        raise ModelError("invalid_response") from None
    return _content(content, json_result)


async def complete_anthropic(
    *, key: str, model: str, instructions: str, context: str,
    max_tokens: int = 1700, json_result: bool = False,
) -> str:
    if json_result:
        instructions += "\nReturn only one JSON object. Do not wrap it in Markdown."
    payload = await _request(
        "https://api.anthropic.com/v1/messages",
        {
            "model": model,
            "max_tokens": max_tokens,
            "system": instructions,
            "messages": [{"role": "user", "content": context}],
        },
        headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
    )
    try:
        if payload["stop_reason"] not in ("end_turn", "stop_sequence"):
            raise ModelError("invalid_response")
        content = "\n".join(
            block["text"] for block in payload["content"] if block["type"] == "text"
        )
    except (KeyError, TypeError):
        raise ModelError("invalid_response") from None
    return _content(content, json_result)


async def complete_ollama(
    *, key: str, model: str, instructions: str, context: str,
    max_tokens: int = 1700, json_result: bool = False,
) -> str:
    url = ollama_url()
    if not url:
        raise ModelError("provider_disabled")
    body = {
        "model": model,
        "messages": [
            {"role": "system", "content": instructions},
            {"role": "user", "content": context},
        ],
        "stream": False,
        "options": {"num_predict": max_tokens},
    }
    if json_result:
        body["format"] = "json"
    # The endpoint belongs to the installation. Clients cannot submit URLs.
    payload = await _request(f"{url}/api/chat", body, local=True)
    try:
        if payload["done"] is not True or payload.get("done_reason") == "length":
            raise ModelError("invalid_response")
        return _content(payload["message"]["content"], json_result)
    except (KeyError, TypeError, AttributeError):
        raise ModelError("invalid_response") from None


def _content(content: object, json_result: bool) -> str:
    if not isinstance(content, str):
        raise ModelError("invalid_response")
    text = content.strip()
    if json_result and text.startswith("```") and text.endswith("```"):
        text = text.partition("\n")[2][:-3].strip()
    if not text:
        raise ModelError("invalid_response")
    return text


async def _request(
    url: str, body: dict, *, headers: dict | None = None, local: bool = False,
) -> dict:
    timeout = httpx.Timeout(75 if local else 45, connect=5)
    unavailable = "ollama_unavailable" if local else "provider_unavailable"
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=not local) as client:
            response = await client.post(url, headers=headers, json=body)
    except httpx.TimeoutException:
        raise ModelError("provider_timeout") from None
    except httpx.RequestError:
        raise ModelError(unavailable) from None
    if not response.is_success:
        errors = {
            400: "model_unavailable", 401: "connection_invalid", 402: "provider_limit",
            403: "model_unavailable", 404: "model_unavailable", 429: "provider_limit",
        }
        raise ModelError(errors.get(response.status_code, unavailable))
    try:
        payload = response.json()
    except ValueError:
        raise ModelError("invalid_response") from None
    if not isinstance(payload, dict):
        raise ModelError("invalid_response")
    return payload
