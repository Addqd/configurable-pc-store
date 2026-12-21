"""UXO AI HTTP endpoints: AG-UI streaming chat and deterministic proposal validation."""

from __future__ import annotations

import hashlib
import logging
import time
from typing import Annotated, Any

from ag_ui.core import AssistantMessage, RunAgentInput, UserMessage
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import ValidationError
from pydantic_ai.ui.ag_ui import AGUIAdapter
from sqlalchemy.orm import Session
from starlette.requests import Request as StarletteRequest
from starlette.responses import Response

from app.ai.authorization import authorize_request, resolve_reference
from app.ai.dependencies import (
    SessionFactory,
    UserIdentity,
    UXODeps,
    get_ai_session_factory,
)
from app.ai.guards import (
    ModelCallDiagnostics,
    RunBudget,
    chat_rate_limiter,
    clean_text,
    reset_model_call_context,
    set_model_call_context,
)
from app.ai.orchestrator import get_agent_suite, orchestrator_limits
from app.ai.proposal_validation import (
    build_draft_snapshot,
    proposal_diagnostics,
    reject_malformed_request,
    validate_proposal,
)
from app.ai.requirements import parse_requirements
from app.ai.schemas import (
    ChatRequestContext,
    ForwardedProps,
    ProposalValidationRequest,
    ProposalValidationResponse,
)
from app.ai.skills.catalog.product_search.handler import to_product_reference
from app.ai.skills.orchestrator.conversation_management.handler import prepare_context
from app.api.deps import OptionalUserDep
from app.core.security import get_settings
from app.db.session import get_db_session
from app.services import catalog as catalog_service
from app.services.errors import (
    InvalidInputError,
    PayloadTooLargeError,
    ServiceUnavailableError,
)

logger = logging.getLogger("app.ai")

router = APIRouter(prefix="/api/v1/ai", tags=["ai"])

MAX_BODY_BYTES = 200_000


def _receive(body: bytes):
    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": body, "more_body": False}

    return receive


def _rate_limit_key(request: Request, user: Any | None) -> tuple[str, int]:
    settings = get_settings()
    if user is not None:
        return f"user:{user.id}", settings.ai_user_requests_per_minute
    fingerprint = request.headers.get("user-agent", "")[:200]
    host = request.client.host if request.client else "unknown"
    digest = hashlib.sha256(f"{host}|{fingerprint}".encode()).hexdigest()[:24]
    return f"guest:{digest}", settings.ai_guest_requests_per_minute


def _extract_text_and_images(message: Any) -> tuple[str, bool]:
    content = getattr(message, "content", None)
    if isinstance(content, str):
        return content, False
    if not isinstance(content, list):
        return "", False
    texts: list[str] = []
    has_image = False
    for part in content:
        part_type = getattr(part, "type", None)
        if isinstance(part, dict):
            part_type = part.get("type")
        if part_type == "text":
            value = (
                part.get("text")
                if isinstance(part, dict)
                else getattr(part, "text", "")
            )
            if isinstance(value, str):
                texts.append(value)
        elif part_type in ("image", "binary"):
            has_image = True
    return "\n".join(texts), has_image


@router.post("/chat")
async def chat(
    request: Request,
    user: OptionalUserDep,
    db: Annotated[Session, Depends(get_db_session, scope="function")],
    session_factory: Annotated[SessionFactory, Depends(get_ai_session_factory)],
) -> Response:
    """Stream the real PydanticAI UXO orchestrator over the AG-UI protocol.

    The request-scoped `db` session is used only for synchronous pre-stream
    validation (auth dependency + draft snapshot). It is closed before the
    streamed response is consumed; streamed specialist tools acquire their own
    short-lived sessions through `session_factory`.
    """
    settings = get_settings()
    key, limit = _rate_limit_key(request, user)
    chat_rate_limiter.check(key, limit)

    body = await request.body()
    if len(body) > MAX_BODY_BYTES:
        raise PayloadTooLargeError("AI request body is too large")
    try:
        run_input: RunAgentInput = AGUIAdapter.build_run_input(body)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invalid AG-UI run input",
        ) from exc

    raw_forwarded = run_input.forwarded_props or {}
    try:
        forwarded = ForwardedProps.model_validate(raw_forwarded)
    except ValidationError as exc:
        raise InvalidInputError("Invalid request context") from exc

    thread_id = clean_text(run_input.thread_id, 128) or "thread"
    run_id = clean_text(run_input.run_id, 128) or "run"

    # Extract plain text only; binary/attachment content is never forwarded.
    text_messages: list[tuple[str, str]] = []
    has_image = False
    for message in run_input.messages:
        role = getattr(message, "role", None)
        if role not in ("user", "assistant"):
            continue
        text, images = _extract_text_and_images(message)
        has_image = has_image or images
        cleaned = clean_text(text, 8000)
        if cleaned:
            text_messages.append((str(role), cleaned))

    if not text_messages or text_messages[-1][0] != "user":
        raise InvalidInputError("A user message is required")
    has_image = has_image or forwarded.has_image_attachment

    current_text = text_messages[-1][1]
    history = [
        {"role": role, "content": content} for role, content in text_messages[:-1]
    ]

    owner_scope = f"user:{user.id}" if user is not None else "guest"
    # The explicit customer maximum budget is parsed deterministically from the
    # customer's own message (never from model output) and carried through the
    # whole request. It constrains the complete configuration when no single
    # component is named; a named component keeps it as that component's limit.
    parsed_customer = parse_requirements(current_text)
    hard_budget = parsed_customer.max_budget_rub
    hard_total_budget = (
        hard_budget
        if hard_budget is not None and parsed_customer.category_slug is None
        else None
    )
    draft_snapshot = build_draft_snapshot(
        db, forwarded.draft, owner_scope=owner_scope, source="current_draft"
    )
    previous_snapshot = build_draft_snapshot(
        db, forwarded.previous_snapshot, owner_scope=owner_scope, source="proposed"
    )
    previous_post_snapshot = build_draft_snapshot(
        db,
        forwarded.previous_snapshot_post,
        owner_scope=owner_scope,
        source="proposed",
    )
    # Conversational product references are resolved against re-verified catalog
    # records, never trusted from model output or client-supplied ids.
    conversation = forwarded.conversation
    candidate_ids: list[int] = []
    if conversation is not None:
        for pid in conversation.offered_product_ids:
            if isinstance(pid, int) and pid > 0 and pid not in candidate_ids:
                candidate_ids.append(pid)
    candidate_refs = []
    if candidate_ids:
        details_by_id = catalog_service.get_products_by_ids(
            db, candidate_ids[:6], include_inactive=True
        )
        ordered = [pid for pid in candidate_ids[:6] if pid in details_by_id]
        candidate_refs = [to_product_reference(details_by_id[pid]) for pid in ordered]
    history_dicts = [{"role": role, "content": content} for role, content in history]
    resolved = resolve_reference(
        current_text,
        candidate_refs,
        conversation=conversation,
        history=history_dicts,
        draft_snapshot=draft_snapshot,
    )
    authorization = authorize_request(
        current_text,
        locale=forwarded.locale,
        conversation=conversation,
        resolved=resolved,
        parsed_category_slug=parsed_customer.category_slug,
        draft_snapshot=draft_snapshot,
    )
    context = ChatRequestContext(
        locale=forwarded.locale,
        thread_id=thread_id,
        run_id=run_id,
        user_id=user.id if user is not None else None,
        owner_scope=owner_scope,
        draft=forwarded.draft,
        message=current_text[:4000],
        has_image_attachment=has_image,
        hard_budget_rub=hard_budget,
        hard_total_budget_rub=hard_total_budget,
        conversation=conversation,
        resolved_reference=resolved,
        authorized_operation=authorization.operation,
        authorized_slots=list(authorization.allowed_slots),
        removal_allowed=authorization.removal_allowed,
        explicit_rollback=authorization.explicit_rollback,
        clarification_required=authorization.clarification,
    )
    bounded = prepare_context(
        history,
        context,
        max_messages=settings.ai_max_history_messages,
        max_chars=max(4000, settings.ai_max_history_messages * 2000),
    )

    deps = UXODeps(
        user=UserIdentity(id=user.id, role=user.role) if user is not None else None,
        locale=bounded.locale,
        thread_id=thread_id,
        run_id=run_id,
        request_context=context,
        draft_input=forwarded.draft,
        draft_snapshot=draft_snapshot,
        previous_snapshot=previous_snapshot,
        previous_post_snapshot=previous_post_snapshot,
        budget=RunBudget(
            max_delegations=settings.ai_max_delegations_per_run,
            timeout_seconds=settings.ai_run_timeout_seconds,
            max_total_requests=settings.ai_aggregate_request_limit,
            max_total_tool_calls=settings.ai_aggregate_tool_call_limit,
        ),
        session_factory=session_factory,
    )
    budget = deps.budget

    # Rebuild a bounded, tool-free AG-UI input for the adapter.
    sanitized_messages: list[Any] = []
    for index, turn in enumerate(bounded.history):
        model = UserMessage if turn.role == "user" else AssistantMessage
        sanitized_messages.append(model(id=f"history-{index}", content=turn.content))
    sanitized_messages.append(
        UserMessage(id="current-user-message", content=bounded.message)
    )
    sanitized_input = run_input.model_copy(
        update={
            "thread_id": thread_id,
            "run_id": run_id,
            "messages": sanitized_messages,
            "tools": [],
            "context": [],
            "state": {},
            "forwarded_props": {},
        }
    )
    sanitized_body = sanitized_input.model_dump_json(by_alias=True).encode("utf-8")
    inner_request = StarletteRequest(
        scope=request.scope, receive=_receive(sanitized_body)
    )

    try:
        suite = get_agent_suite()
    except ServiceUnavailableError as exc:
        raise ServiceUnavailableError("AI service is not configured") from exc

    started = time.monotonic()
    limits = orchestrator_limits()
    logger.info(
        "uxo_chat_start run_id=%s scope=%s locale=%s history=%d "
        "limits=requests:%d/tools:%d aggregate=requests:%d/tools:%d timeout_s=%.1f",
        run_id,
        owner_scope,
        bounded.locale,
        len(bounded.history),
        limits.request_limit,
        limits.tool_calls_limit,
        budget.max_total_requests,
        budget.max_total_tool_calls,
        budget.timeout_seconds,
    )
    try:
        response = await AGUIAdapter.dispatch_request(
            inner_request,
            agent=suite.orchestrator,
            deps=deps,
            usage_limits=limits.usage_limits(),
            timeout=deps.budget.remaining(),
            manage_message_history="client",
        )
    except ServiceUnavailableError:
        if deps.results is not None:
            deps.results.discard_all()
        raise
    except Exception as exc:
        if deps.results is not None:
            deps.results.discard_all()
        logger.exception(
            "uxo_chat_failed run_id=%s error_class=%s elapsed=%.2f",
            run_id,
            type(exc).__name__,
            time.monotonic() - started,
        )
        raise ServiceUnavailableError("AI service is temporarily unavailable") from exc
    logger.info(
        "uxo_chat_dispatched run_id=%s elapsed=%.2f", run_id, time.monotonic() - started
    )
    # The streamed body runs in the same request task; the diagnostics context
    # (run_id, agent, limits, remaining budget) must therefore be attached while
    # the body is consumed and always reset afterwards.
    response = _with_run_diagnostics(response, deps, limits)
    return response


def _with_run_diagnostics(response: Response, deps: UXODeps, limits) -> Response:
    body_iterator = getattr(response, "body_iterator", None)
    if body_iterator is None:
        return response
    diagnostics = ModelCallDiagnostics(
        run_id=deps.run_id,
        agent="orchestrator",
        stage="chat",
        request_limit=limits.request_limit,
        tool_calls_limit=limits.tool_calls_limit,
        results_available=False,
        reserve_seconds=0.0,
        budget=deps.budget,
    )

    async def streaming():
        token = set_model_call_context(diagnostics)
        try:
            async for chunk in body_iterator:
                diagnostics.tool_calls = deps.budget.tool_calls_used
                diagnostics.results_available = bool(
                    deps.results and deps.results.has_results("builder")
                )
                yield chunk
        except BaseException:
            # Cancellation / disconnect: never recover cancelled results later.
            if deps.results is not None:
                deps.results.discard_all()
            raise
        finally:
            reset_model_call_context(token)
            logger.info(
                "uxo_chat_finished run_id=%s elapsed=%.2f bus=%s",
                deps.run_id,
                deps.budget.elapsed(),
                deps.budget.snapshot(),
            )

    response.body_iterator = streaming()
    return response


@router.post("/proposals/validate", response_model=ProposalValidationResponse)
async def validate_proposal_endpoint(
    request: Request,
    user: OptionalUserDep,
    db: Annotated[Session, Depends(get_db_session, scope="function")],
) -> ProposalValidationResponse:
    """Read-only deterministic validation of a proposed configuration.

    The strict request schema keeps its `min_length=1` constraint. An empty
    selection (which would remove every component) or a schema-invalid body is
    rejected with a structured code instead of a generic 422 collapse.
    """
    key, limit = _rate_limit_key(request, user)
    chat_rate_limiter.check(key, limit)
    try:
        payload = await request.json()
    except Exception:
        return reject_malformed_request(["invalid_json"])
    if not isinstance(payload, dict):
        return reject_malformed_request(["invalid_body"])
    proposal_id = payload.get("proposal_id")
    raw_items = payload.get("items")
    if not isinstance(raw_items, list) or len(raw_items) == 0:
        response = reject_malformed_request(
            ["empty_selection"],
            code="unauthorized_operation",
            stage="authorization",
            proposal_id=proposal_id if isinstance(proposal_id, str) else None,
        )
        logger.warning(
            "uxo_proposal_rejected proposal_id=%s operation=%s code=%s stage=%s reasons=%s",
            proposal_id if isinstance(proposal_id, str) else None,
            payload.get("operation"),
            response.code,
            response.stage,
            response.reasons[:4],
        )
        return response
    try:
        body = ProposalValidationRequest.model_validate(payload)
    except ValidationError as exc:
        response = reject_malformed_request(
            [f"schema_invalid:{len(exc.errors())}"],
            code="malformed_proposal",
            stage="request",
            proposal_id=proposal_id if isinstance(proposal_id, str) else None,
        )
        logger.warning(
            "uxo_proposal_rejected proposal_id=%s code=%s stage=%s errors=%d",
            proposal_id if isinstance(proposal_id, str) else None,
            response.code,
            response.stage,
            len(exc.errors()),
        )
        return response
    result = validate_proposal(db, body)
    diagnostics = proposal_diagnostics(body)
    if result.valid:
        logger.info(
            "uxo_proposal_valid run_id=%s proposal_id=%s operation=%s slots=%s total=%s",
            diagnostics["run_id"],
            diagnostics["proposal_id"],
            diagnostics["operation"],
            diagnostics["slots"],
            result.total_price_rub,
        )
    else:
        logger.warning(
            "uxo_proposal_rejected run_id=%s proposal_id=%s operation=%s slots=%s "
            "removal_allowed=%s code=%s stage=%s reasons=%s",
            diagnostics["run_id"],
            diagnostics["proposal_id"],
            diagnostics["operation"],
            diagnostics["slots"],
            diagnostics["removal_allowed"],
            result.code,
            result.stage,
            result.reasons[:6],
        )
    return result


__all__ = ["router"]
