# Install QueviFlow

[Русский](INSTALL.ru.md) · [Install with an AI agent](INSTALL-AGENT.md)

## Desktop app

1. Download the installer from [GitHub Releases](https://github.com/DianaDorozhAI/queviflow-app/releases/latest).
2. On Windows x64, run the `.exe`. Open **QueviFlow** from the Start menu or the desktop shortcut. On macOS 13 or later, choose the `.dmg` for Apple Silicon (arm64) or Intel (x64), open it, and drag **QueviFlow** to **Applications**.
3. Open QueviFlow and select **Create workspace**. The installer contains the desktop UI, API and SQLite. You can work on tasks offline. Cloud models require an internet connection and your own API key. To connect a model from the desktop app, start at step 3 under [Connect a model](#connect-a-model). Use the server installation for external REST or MCP clients.

From version 0.5.2, select the down arrow beside the language switcher to open **Updates**, read release notes and download the installer for your computer. On earlier versions, download the update manually from GitHub Releases.

At startup QueviFlow requests the latest stable release from GitHub. The request contains no project data, email address or installation ID. GitHub sees the network address of the request. You can disable automatic checks in **Updates** or postpone a reminder for 24 hours.

To update, quit QueviFlow and install the new version over the existing one. The workspace database, attachments, login session and interface preferences are in the system user profile. QueviFlow uses `%APPDATA%\queflow-desktop` on Windows, including when the app is installed on another drive. On macOS, look for the app's profile under `~/Library/Application Support`. For a backup, quit the app and copy the whole folder.

The Windows installer is unsigned and SmartScreen may show a prompt. The macOS installers use an ad-hoc signature and have no Apple notarization. A download may require [approval in Privacy & Security](https://support.apple.com/en-us/102445).

## With Docker

Follow the [quickstart](../README.md#install-locally). Compose starts React, FastAPI, PostgreSQL and Redis. The API applies migrations automatically. The web and API ports bind to the local computer. PostgreSQL uses a named Docker volume and attachments go under `storage/`.

Use `docker compose logs api web` to investigate startup errors, and `docker compose down` to stop. If ports 5173 or 8000 are occupied, free them before starting. The [local API reference](http://localhost:8000/docs) is available once the API is up.

## Connect a model

1. Generate a Fernet encryption key.

```bash
docker compose run --rm --no-deps api python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

2. Put the result in `QUEFLOW_MODEL_ENCRYPTION_KEY` in your local `.env`. Run `docker compose up -d --force-recreate api`. Keep that value stable to read any previously saved provider keys.
3. Open **Agents → Model connections → Connect a model**. For OpenAI API or Claude API, enter your own key and a model available to your account. Cloud requests may incur costs. For Ollama, start it on your computer and enter the name of an installed model. For server installations, the administrator sets the Ollama URL with `QUEFLOW_OLLAMA_BASE_URL`. Select **Test and save**. You can save several connections.
4. Create an agent profile with a connection and instructions. Leave the model field empty to use the connection's default. Choose the agent in a task and start the run. To add an AI review, select a second profile. It can use a different provider.
   For recurring tasks, open **Launch templates** in the task and save the agent and optional review agent. Select the template in another task and start the run when ready.
5. Read the draft and review. Accept the result or request changes. Each attempt stays on the task.

For a signed-in Codex CLI running on the same machine as a natively run API, set `QUEFLOW_LOCAL_CODEX_EXECUTABLE` to the direct executable and `QUEFLOW_LOCAL_CODEX_PAIRING_CODE` to your own random value of at least 20 characters. In **Agents**, select **Codex**, use that code, and enter model `default`. Keep this provider disabled on shared deployments. For external agents, see [REST and MCP setup](../apps/agent/README.md).

## Without Docker

Use Python 3.12+ and Node.js 22.12+. In the first terminal, from the repository root:

```bash
cd apps/api
python -m venv .venv
source .venv/bin/activate
python -m pip install -e ".[dev]"
python scripts/dev_sqlite_server.py
```

In Windows PowerShell, use `.venv\Scripts\Activate.ps1` or run `.venv\Scripts\python.exe` directly for the last two commands.

In a second terminal, from the repository root:

```bash
cd apps/web
npm ci
npm run dev -- --host 127.0.0.1
```

Open [127.0.0.1:5173](http://127.0.0.1:5173). SQLite mode is for local development. Set optional model settings in the API process environment before launching it.

Run `python -m pytest -q` from `apps/api` and `npm run build` from `apps/web` to verify local changes.
