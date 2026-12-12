"""Start the bundled API on a private, ephemeral loopback port."""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import socket
import sqlite3
import sys
import threading
from contextlib import closing
from pathlib import Path

import uvicorn

RESOURCES = Path(__file__).resolve().parent
MIGRATIONS = (
    "0001_initial.sql", "0002_project_rules.sql", "0003_github.sql", "0004_github_signin.sql",
    "0005_report_rule_review.sql", "0006_github_rule_delivery.sql", "0007_context_sources.sql",
    "0008_context_documents.sql", "0009_github_license.sql", "0010_model_providers.sql",
)


def migrate(database: Path) -> None:
    with closing(sqlite3.connect(database)) as conn:
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        if version > len(MIGRATIONS):
            raise RuntimeError("This workspace requires a newer version of QueviFlow.")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA journal_mode=WAL")
        for number, filename in enumerate(MIGRATIONS[version:], start=version + 1):
            script = (RESOURCES / "migrations" / filename).read_text(encoding="utf-8")
            conn.executescript(f"BEGIN IMMEDIATE;\n{script}\nPRAGMA user_version={number};\nCOMMIT;")


def watch_parent(server: uvicorn.Server, loop: asyncio.AbstractEventLoop) -> None:
    os.read(sys.stdin.fileno(), 1)
    loop.call_soon_threadsafe(setattr, server, "should_exit", True)


async def serve(port: socket.socket, token: bytes) -> None:
    from app.main import app

    async def private_api(scope, receive, send):
        if scope["type"] == "http" and not any(
            key == b"x-queflow-desktop" and secrets.compare_digest(value, token)
            for key, value in scope["headers"]
        ):
            await send({"type": "http.response.start", "status": 403, "headers": []})
            await send({"type": "http.response.body", "body": b""})
            return
        await app(scope, receive, send)

    class Server(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets)
            if self.started:
                print(json.dumps({"port": port.getsockname()[1]}), flush=True)

    server = Server(uvicorn.Config(
        private_api, loop="asyncio", http="h11", ws="none", proxy_headers=False,
        access_log=False, timeout_graceful_shutdown=5,
    ))
    threading.Thread(
        target=watch_parent, args=(server, asyncio.get_running_loop()), daemon=True
    ).start()
    await server.serve(sockets=[port])


def main() -> None:
    launch = json.loads(sys.stdin.buffer.readline())
    # Keep the same key bytes for existing profiles. Fernet requires the URL-safe alphabet.
    encryption_key = launch["modelKey"].replace("+", "-").replace("/", "_")
    profile = Path(sys.argv[1]).resolve()
    data = profile / "workspace"
    data.mkdir(parents=True, exist_ok=True)
    database = data / "queflow.sqlite3"
    migrate(database)

    # Ignore ambient server configuration, including a developer's DATABASE_URL.
    for name in tuple(os.environ):
        if name.upper().startswith("QUEFLOW_") or name.upper() in {"DATABASE_URL", "REDIS_URL"}:
            del os.environ[name]
    os.environ.update({
        "QUEFLOW_ENV": "desktop",
        "QUEFLOW_DATABASE_URL": str(database),
        "QUEFLOW_STORAGE_LOCAL_PATH": str(data / "files"),
        "QUEFLOW_PRODUCT_CONFIG": str(RESOURCES / "config" / "examples" / "example.yaml"),
        "QUEFLOW_SECRET_KEY": launch["sessionKey"],
        "QUEFLOW_MODEL_ENCRYPTION_KEY": encryption_key,
        "QUEFLOW_GITHUB_CLIENT_ID": launch.get("githubClientId") or "",
        "QUEFLOW_GITHUB_LICENSE_PUBLIC_KEY": launch.get("githubLicensePublicKey") or "",
        "QUEFLOW_GITHUB_ENCRYPTION_KEY": encryption_key,
        "QUEFLOW_CORS_ORIGINS_RAW": "",
    })

    with socket.socket() as port:
        port.bind(("127.0.0.1", 0))
        port.listen()
        asyncio.run(serve(port, launch["transportKey"].encode("ascii")))


if __name__ == "__main__":
    main()
