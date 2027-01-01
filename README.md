# QueviFlow

**English** · [Русский](README.ru.md)

A self-hosted workspace for tasks shared by people and AI agents. Run an agent with an optional AI review, then accept the result or request changes.

**[Open the website](https://queviflow.ru/)** · **[Download QueviFlow](https://github.com/DianaDorozhAI/queviflow-app/releases/latest)** · [Install locally](#install-locally) · [QueviFlow Plus](https://queviflow.ru/?utm_source=github&utm_medium=referral&utm_campaign=plus&utm_content=readme_en#pricing) · [Product Overview](docs/PRODUCT-OVERVIEW.md)

![Build and tests](https://github.com/DianaDorozhAI/queviflow-app/actions/workflows/checks.yml/badge.svg)

![Tasks view with fictional data](apps/web/public/landing/board.webp)

## What it includes

- Tasks grouped by status, priority matrix, road map, sprints, activity journal, and CRM.
- Model connections, reusable agent profiles, and personal launch templates.
- Human approval and revision requests, with each attempt recorded on the task.
- CRM with CSV import, custom deal stages, and company links to contacts, deals, tasks, and sprints.
- REST and MCP for external agents. Russian and English interfaces.

QueviFlow Plus adds GitHub repository connections, task branches, draft pull requests, and checks on linked pull requests. These features require an active license for the workspace.

## Desktop app

Download an installer from [GitHub Releases](https://github.com/DianaDorozhAI/queviflow-app/releases/latest). Open QueviFlow from the Start menu or desktop shortcut on Windows, or from Applications on macOS. The desktop app starts its own local API and uses SQLite. See the [desktop installation guide](docs/INSTALL.md#desktop-app) for updates, platform requirements, and signing status.

## Install locally

Use Docker with the Compose plugin. Cloning the repository also requires Git. If you [download the release ZIP](https://github.com/DianaDorozhAI/queviflow-app/releases/latest), extract it and start with the copy command.

```bash
git clone https://github.com/DianaDorozhAI/queviflow-app.git
cd queviflow-app
cp .env.example .env
docker compose up --build
```

In Windows PowerShell, use `Copy-Item .env.example .env` for the copy step. Open [localhost:5173](http://localhost:5173) and select **Create a workspace**.

You can manage tasks without a model key. See the [install guide](docs/INSTALL.md) for model setup, a first review, and a SQLite option without Docker. The GitHub Pages site is a public walkthrough. Installation runs the app and API on your machine.

## Documentation

- [Installation and development](docs/INSTALL.md)
- [Install with an AI agent](docs/INSTALL-AGENT.md)
- [Product Overview](docs/PRODUCT-OVERVIEW.md)
- [Release notes and checksums](https://github.com/DianaDorozhAI/queviflow-app/releases/latest)
- [Third-party notices](THIRD_PARTY_NOTICES.md)

Early release. Created by [Diana / DianaDorozhAI](https://github.com/DianaDorozhAI). [MIT License](LICENSE).
