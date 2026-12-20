"""Single DeepSeek model factory for every UXO agent.

All four agents share one provider configuration created from `AppSettings`
(`DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`). The model is wrapped in a counting model
so every attempted provider request passes the process-wide cost gate.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any

from pydantic_ai import RunContext
from pydantic_ai.messages import ModelMessage, ModelResponse
from pydantic_ai.models import Model, ModelRequestParameters
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIChatModelSettings
from pydantic_ai.models.wrapper import WrapperModel
from pydantic_ai.providers.deepseek import DeepSeekProvider
from pydantic_ai.settings import ModelSettings

from app.ai.guards import ModelRequestGate
from app.core.security import get_settings
from app.services.errors import ServiceUnavailableError

logger = logging.getLogger("app.ai.model")
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(levelname)s %(name)s %(message)s"))
    logger.addHandler(_handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False

# Re-exported so agents configure the approved model settings explicitly.
DeepSeekSettings = OpenAIChatModelSettings


class CountingModel(WrapperModel):
    """Counts each attempted provider request and enforces the process cap."""

    @property
    def model_name(self) -> str:  # pragma: no cover - delegated
        return self.wrapped.model_name

    async def request(  # type: ignore[override]
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
    ) -> ModelResponse:
        attempt = ModelRequestGate.consume()
        logger.info(
            "uxo_model_request attempt=%d stream=false temp_used=%d",
            attempt,
            ModelRequestGate.temporary_used(),
        )
        return await self.wrapped.request(
            messages, model_settings, model_request_parameters
        )

    @asynccontextmanager
    async def request_stream(  # type: ignore[override]
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
        run_context: RunContext[Any] | None = None,
    ) -> AsyncGenerator[Any]:
        attempt = ModelRequestGate.consume()
        logger.info(
            "uxo_model_request attempt=%d stream=true temp_used=%d",
            attempt,
            ModelRequestGate.temporary_used(),
        )
        async with self.wrapped.request_stream(
            messages, model_settings, model_request_parameters, run_context
        ) as stream:
            yield stream


@lru_cache(maxsize=4)
def _build_model(api_key: str, model_name: str) -> Model:
    provider = DeepSeekProvider(api_key=api_key)
    base = OpenAIChatModel(model_name, provider=provider)
    return CountingModel(base)


def get_deepseek_model() -> Model:
    """Return the one shared DeepSeek model, or fail closed when unconfigured."""
    settings = get_settings()
    ModelRequestGate.configure_production(
        settings.ai_model_requests_per_window, settings.ai_model_window_seconds
    )
    if (
        settings.deepseek_api_key is None
        or not settings.deepseek_api_key.get_secret_value().strip()
    ):
        raise ServiceUnavailableError("AI model is not configured")
    return _build_model(
        settings.deepseek_api_key.get_secret_value(),
        settings.deepseek_model,
    )


def default_model_settings() -> DeepSeekSettings:
    """Thinking disabled; bounded per-attempt timeout; no hidden SDK retries."""
    settings = get_settings()
    return OpenAIChatModelSettings(
        thinking=False,
        timeout=min(settings.ai_run_timeout_seconds, 25.0),
        max_retries=0,
    )


def clear_model_cache() -> None:
    """Test seam: drop cached provider instances."""
    _build_model.cache_clear()
