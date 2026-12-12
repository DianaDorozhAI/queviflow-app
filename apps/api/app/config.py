"""Application configuration, loaded from environment (.env)."""

from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_prefix="QUEFLOW_",
        extra="ignore",
    )

    # Core
    env: str = "development"  # development | production | desktop
    secret_key: str = "change-me"
    base_url: str = "http://localhost:8000"

    # Datastores (read without the QUEFLOW_ prefix — these are conventional names)
    database_url: str = "postgresql+asyncpg://queflow:queflow@localhost:5432/queflow"
    redis_url: str = "redis://localhost:6379/0"

    # Managed Postgres behind PgBouncer (transaction mode, e.g. Yandex Cloud)
    # needs TLS and no server-side prepared statements. Set this to the CA cert
    # path to enable TLS; ``statement_cache_size=0`` is applied for asyncpg
    # regardless (harmless on direct PG). Unset locally (SQLite/plain PG) → no
    # SSL. Env: QUEFLOW_DB_SSL_CA_PATH.
    db_ssl_ca_path: str | None = None

    # Object storage for attachments
    storage_backend: str = "local"  # local | s3
    storage_local_path: str = "./storage"
    max_attachment_mb: int = 10  # per-file upload cap

    # Product structure config
    product_config: str = "./config/examples/example.yaml"

    # CORS — comma-separated origins (kept as str; see cors_origins)
    cors_origins_raw: str = "http://localhost:5173"

    # Auth
    access_token_ttl_minutes: int = 60 * 24

    # Embed SSO — shared secret that lets a trusted host (e.g. RIQ) mint a
    # QueviFlow session for one of its already-authenticated users, with no
    # password. Unset -> the /auth/embed-sso endpoint is disabled (503).
    # Env: QUEFLOW_EMBED_SECRET. Never sent to the browser; the host proxies it.
    embed_secret: str | None = None

    # Notifications — Telegram Bot API token (env QUEFLOW_TELEGRAM_BOT_TOKEN).
    # Unset -> notifications fall back to the console adapter.
    telegram_bot_token: str | None = None

    # Fernet key kept by the deployment for encrypting member-owned model keys.
    model_encryption_key: str | None = None
    ollama_base_url: str | None = None
    local_codex_executable: str | None = None
    local_codex_pairing_code: str | None = None

    github_client_id: str | None = None
    github_encryption_key: str | None = None
    github_license_public_key: str | None = None
    github_webhook_secret: SecretStr | None = None
    github_webhook_read_token: SecretStr | None = None
    github_webhook_repository: str | None = None

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.cors_origins_raw.split(",") if o.strip()]

    @property
    def is_production(self) -> bool:
        return self.env == "production"


# DATABASE_URL / REDIS_URL are conventionally unprefixed. Pull them in explicitly
# so both QUEFLOW_DATABASE_URL and DATABASE_URL work.
import os  # noqa: E402


@lru_cache
def get_settings() -> Settings:
    overrides: dict[str, str] = {}
    if (db := os.getenv("DATABASE_URL")) is not None:
        overrides["database_url"] = db
    if (redis := os.getenv("REDIS_URL")) is not None:
        overrides["redis_url"] = redis
    if os.getenv("QUEFLOW_ENV") == "desktop":
        return Settings(_env_file=None, **overrides)
    return Settings(**overrides)


settings = get_settings()
