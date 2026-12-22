"""Single DeepSeek model factory shared by every agent domain.

All agents (UXO and BAO) share one provider configuration created from
`AppSettings` (`DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`). The model is wrapped in a
counting model so every attempted provider request passes the process-wide cost
gate of `app.ai.shared.concurrency`.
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

from app.ai.shared.concurrency import capacity
from app.ai.shared.run_context import (
    ModelRequestGate,
    current_execution_domain,
    current_model_call,
)
from app.core.security import get_settings
from app.services.errors import ServiceUnavailableError

logger = logging.getLogger("app.ai.shared.model")
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(levelname)s %(name)s %(message)s"))
    logger.addHandler(_handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False

# Re-exported so agents configure the approved model settings explicitly.
DeepSeekSettings = OpenAIChatModelSettings


class CountingModel(WrapperModel):
    """Counts each attempted provider request and enforces process concurrency.

    A provider-call permit (Level B of `app.ai.shared.concurrency`) is held only for
    the lifetime of the actual provider operation and released on completion,
    failure or cancellation. Budget-aware: after a permit is obtained, the
    whole-request deadline, aggregate execution budget and temporary live-test
    budget are checked with the diagnostics context of the running agent.
    Nothing is charged when the attempt is refused before provider dispatch.
    """

    @property
    def model_name(self) -> str:  # pragma: no cover - delegated
        return self.wrapped.model_name

    @staticmethod
    def _prepare_attempt(*, stream: bool) -> tuple[int, str]:
        diag = current_model_call()
        run_id = diag.run_id if diag else "-"
        agent = diag.agent if diag else "-"
        if diag is not None:
            diag.request_seq += 1
            if diag.budget is not None:
                # Non-mutating pre-check: a refusal must not charge the budget.
                diag.budget.check_model_request_capacity(
                    reserve_seconds=diag.reserve_seconds
                )
        # Temporary live-test cap / diagnostics counter (no production window).
        attempt = ModelRequestGate.consume()
        if diag is not None and diag.budget is not None:
            diag.budget.charge_model_request(reserve_seconds=diag.reserve_seconds)
        if diag is not None and diag.budget is not None:
            remaining = round(diag.budget.remaining(), 2)
            elapsed = round(diag.budget.elapsed(), 2)
            diag.sync_from_budget()
        else:
            remaining = -1.0
            elapsed = -1.0
        logger.info(
            "ai_model_request run_id=%s agent=%s stage=%s stream=%s attempt=%d "
            "specialist_requests=%d/%d specialist_tools=%d/%d "
            "aggregate_requests=%d/%d aggregate_tools=%d/%d "
            "remaining_s=%.2f elapsed_s=%.2f results_available=%s temp_used=%d",
            run_id,
            agent,
            diag.stage if diag else "-",
            "true" if stream else "false",
            attempt,
            diag.request_seq if diag else 0,
            diag.request_limit if diag else 0,
            diag.tool_calls if diag else 0,
            diag.tool_calls_limit if diag else 0,
            diag.aggregate_requests_used if diag else 0,
            diag.aggregate_request_limit if diag else 0,
            diag.aggregate_tool_calls_used if diag else 0,
            diag.aggregate_tool_call_limit if diag else 0,
            remaining,
            elapsed,
            bool(diag.results_available) if diag else False,
            ModelRequestGate.temporary_used(),
        )
        return attempt, run_id

    async def request(  # type: ignore[override]
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
    ) -> ModelResponse:
        # The domain of this provider call comes from the trusted execution
        # context of the running request, so a saturated storefront population
        # can never consume the reserved administrative provider capacity.
        async with capacity.providers.slot(current_execution_domain()):
            self._prepare_attempt(stream=False)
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
        async with capacity.providers.slot(current_execution_domain()):
            self._prepare_attempt(stream=True)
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
        timeout=settings.effective_provider_attempt_timeout,
        max_retries=0,
    )


def clear_model_cache() -> None:
    """Test seam: drop cached provider instances."""
    _build_model.cache_clear()
