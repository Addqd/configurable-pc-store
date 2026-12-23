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

    # UXO (PC Builder AI) model configuration. The API key is a secret and is
    # never logged, serialized into prompts or sent to the browser. The model
    # name defaults to the approved `deepseek-flash`.
    deepseek_api_key: SecretStr | None = None
    deepseek_model: str = "deepseek-flash"
    # Bounded agent budgets: history, model requests per run, specialist
    # delegations, tool calls, timeouts and process-wide rate limits.
    ai_max_history_messages: int = Field(default=12, ge=2, le=40)
    # Orchestrator-level policy (whole customer answer).
    ai_run_request_limit: int = Field(default=15, ge=1, le=60)
    ai_run_tool_call_limit: int = Field(default=25, ge=1, le=120)
    # Complete customer request deadline (seconds) and nested deadlines.
    ai_run_timeout_seconds: float = Field(default=180.0, ge=10.0, le=300.0)
    ai_specialist_timeout_seconds: float = Field(default=120.0, ge=5.0, le=240.0)
    ai_delegation_tool_timeout_seconds: float = Field(default=135.0, ge=5.0, le=280.0)
    ai_provider_attempt_timeout_seconds: float = Field(default=45.0, ge=5.0, le=120.0)
    # Time kept aside so the final answer can still be composed.
    ai_final_reserve_seconds: float = Field(default=15.0, ge=0.0, le=60.0)
    ai_specialist_reserve_seconds: float = Field(default=5.0, ge=0.0, le=30.0)
    # Independent bounded policies of the three specialists.
    ai_catalog_request_limit: int = Field(default=12, ge=1, le=40)
    ai_catalog_tool_call_limit: int = Field(default=25, ge=1, le=80)
    ai_builder_request_limit: int = Field(default=20, ge=1, le=60)
    ai_builder_tool_call_limit: int = Field(default=40, ge=1, le=120)
    ai_value_request_limit: int = Field(default=12, ge=1, le=40)
    ai_value_tool_call_limit: int = Field(default=25, ge=1, le=80)
    # Aggregate ceiling of the whole request (all agents combined), so independent
    # specialist limits can never multiply into uncontrolled consumption.
    ai_aggregate_request_limit: int = Field(default=60, ge=1, le=200)
    ai_aggregate_tool_call_limit: int = Field(default=90, ge=1, le=300)
    ai_max_delegations_per_run: int = Field(default=4, ge=1, le=6)
    # Process-local concurrency admission (replaces the removed global
    # 120-requests-per-minute provider window). Level A bounds active user runs
    # and waiting requests; Level B bounds real concurrent provider calls.
    # max_active_runs < max_provider_calls reserves progress capacity for
    # accepted runs and their final responses.
    ai_max_active_runs: int = Field(default=16, ge=1, le=200)
    ai_max_waiting_runs: int = Field(default=32, ge=0, le=500)
    ai_admission_wait_seconds: float = Field(default=2.0, ge=0.0, le=30.0)
    ai_max_provider_calls: int = Field(default=24, ge=1, le=400)
    ai_provider_wait_seconds: float = Field(default=15.0, ge=0.0, le=120.0)
    # Process-local proposal registry limits: bounded TTL and size, automatic
    # expiration cleanup. No database, Redis or migration is involved.
    ai_proposal_ttl_seconds: float = Field(default=1800.0, ge=60.0, le=86400.0)
    ai_proposal_max_entries: int = Field(default=256, ge=1, le=10000)
    ai_guest_requests_per_minute: int = Field(default=6, ge=1, le=120)
    ai_user_requests_per_minute: int = Field(default=20, ge=1, le=240)
    # Explicit allowlist of remote catalog media origins (scheme://host[:port])
    # accepted for visual-search candidate covers. Empty by default: managed
    # local media works without network access and arbitrary URLS stored in
    # database records are never trusted.
    ai_trusted_image_origins: list[str] = Field(default_factory=list)

    @property
    def effective_delegation_tool_timeout(self) -> float:
        """Delegation tool deadline clamped inside the whole-request deadline."""
        return min(self.ai_delegation_tool_timeout_seconds, self.ai_run_timeout_seconds)

    @property
    def effective_specialist_timeout(self) -> float:
        """Nested specialist deadline; always inside its parent tool deadline."""
        return min(
            self.ai_specialist_timeout_seconds,
            self.effective_delegation_tool_timeout,
        )

    @property
    def effective_provider_attempt_timeout(self) -> float:
        """One provider attempt must fit inside every enclosing deadline."""
        return min(
            self.ai_provider_attempt_timeout_seconds,
            self.effective_specialist_timeout,
            self.ai_run_timeout_seconds,
        )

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
