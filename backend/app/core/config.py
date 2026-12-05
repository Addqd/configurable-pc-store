"""Validated application settings; no embedded authentication secrets."""

from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import URL

_ROOT_DIR = Path(__file__).resolve().parents[3]


class AppSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=_ROOT_DIR / ".env", env_file_encoding="utf-8", extra="ignore"
    )

    postgres_db: str
    postgres_user: str
    postgres_password: SecretStr
    postgres_host: str = "127.0.0.1"
    postgres_port: int = 55432

    # `development` allows plain-HTTP local cookies; `production` is HTTPS-only.
    app_env: Literal["development", "production"] = "development"

    # Authentication is disabled until a private, sufficiently long key is set.
    # No publicly known key is ever used as a fallback.
    jwt_secret_key: SecretStr | None = None
    jwt_algorithm: Literal["HS256"] = "HS256"
    access_token_minutes: int = Field(default=15, ge=1, le=60)
    refresh_token_days: int = Field(default=7, ge=1, le=30)
    cookie_domain: str | None = None
    cookie_secure: bool = False  # Set True when using HTTPS.
    cookie_samesite: Literal["lax", "strict", "none"] = "lax"

    # Non-authoritative server-side cache. Redis is never the source of truth:
    # every cached read group falls back to PostgreSQL when Redis is unavailable.
    redis_url: str = "redis://127.0.0.1:6379/0"

    # Controlled, project-local directory for administratively uploaded images.
    # Never point this outside the workspace; the media route resolves every
    # request path against this root and rejects anything that escapes it.
    media_root: Path = _ROOT_DIR / "backend" / "media"

    @model_validator(mode="after")
    def validate_cookie_security(self) -> AppSettings:
        if self.cookie_samesite == "none" and not self.cookie_secure:
            raise ValueError("SameSite=None requires COOKIE_SECURE=true")
        # An HTTPS deployment must never issue session cookies without `Secure`.
        if self.app_env == "production" and not self.cookie_secure:
            raise ValueError("APP_ENV=production requires COOKIE_SECURE=true")
        return self

    @property
    def database_url(self) -> URL:
        return URL.create(
            drivername="postgresql+psycopg",
            username=self.postgres_user,
            password=self.postgres_password.get_secret_value(),
            host=self.postgres_host,
            port=self.postgres_port,
            database=self.postgres_db,
        )
