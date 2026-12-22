"""UXO AI HTTP endpoints: AG-UI streaming chat and deterministic proposal validation.

Concurrency policy (process-local, see `app.ai.shared.concurrency`):

* Level A admits at most `ai_max_active_runs` concurrent customer runs with a
  brief bounded admission wait and a bounded waiting list; sustained overload is
  rejected with HTTP 503 `ai_capacity_exceeded`. Run capacity is released only
  when the actual AG-UI response stream finishes or is closed.
* Level B is enforced inside `CountingModel` for the lifetime of each real
  provider operation.
* Only one active generation is allowed for the same verified owner and
  conversation (`409 ai_run_in_progress`).

Ownership: authenticated users are identified by the verified session; guests
receive a server-established signed HttpOnly guest cookie (`pc_ai_guest`). A
client-supplied run/thread/account label is never proof of ownership. Every
actionable proposal is registered in the bounded in-memory proposal registry and
the validation endpoint derives permitted effects exclusively from it.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import time
from decimal import Decimal
from typing import Annotated, Any

from ag_ui.core import (
    AssistantMessage,
    CustomEvent,
    EventType,
    RunAgentInput,
    UserMessage,
)
from ag_ui.encoder import EventEncoder
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from pydantic_ai.ui.ag_ui import AGUIAdapter
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request as StarletteRequest
from starlette.responses import Response

from app.ai.shared.concurrency import (
    UXO_DOMAIN,
    CapacityExceededError,
    CapacitySettings,
    RunPermit,
    capacity,
)
from app.ai.shared.image_input import (
    MAX_IMAGE_BYTES,
    ImageValidationError,
    RequestImage,
    run_image_processing,
    validate_image_bytes,
)
from app.ai.uxo.authorization import interpret_operation, resolve_reference
from app.ai.uxo.dependencies import (
    SessionFactory,
    UserIdentity,
    UXODeps,
    get_ai_session_factory,
)
from app.ai.uxo.guards import (
    ModelCallDiagnostics,
    RunBudget,
    chat_rate_limiter,
    clean_text,
    reset_model_call_context,
    set_model_call_context,
)
from app.ai.uxo.orchestrator import (
    get_agent_suite,
    orchestrator_limits,
    specialist_limits,
    visual_execution_timeout,
)
from app.ai.uxo.proposal_validation import (
    build_draft_snapshot,
    proposal_diagnostics,
    reject_malformed_request,
    slots_from_signature,
    validate_proposal,
)
from app.ai.uxo.proposals import proposal_registry
from app.ai.uxo.requirements import parse_requirements
from app.ai.uxo.routing import plan_required_execution, wants_visual_product_search
from app.ai.uxo.schemas import (
    ChatRequestContext,
    ForwardedProps,
    ProposalAppliedRequest,
    ProposalAppliedResponse,
    ProposalValidationRequest,
    ProposalValidationResponse,
    ValueResult,
)
from app.ai.uxo.skills.catalog.product_search.handler import to_product_reference
from app.ai.uxo.skills.catalog.visual_product_search.handler import (
    search_products_by_image as visual_search_handler,
)
from app.ai.uxo.skills.orchestrator.conversation_management.handler import (
    prepare_context,
)
from app.ai.uxo.value_execution import (
    build_value_task,
    deterministic_price_execution,
    select_comparison_subjects,
    summarize_value_result,
    verify_value_result,
)
from app.api.deps import OptionalUserDep
from app.core.security import get_settings
from app.services import catalog as catalog_service
from app.services.errors import (
    InvalidInputError,
    PayloadTooLargeError,
    ServiceUnavailableError,
)

logger = logging.getLogger("app.ai")

router = APIRouter(prefix="/api/v1/ai", tags=["ai"])

MAX_BODY_BYTES = 200_000
# Image-capable atomic chat transport: ordinary JSON requests keep the strict
# 200 kB limit; only the dedicated bounded binary content type carries one
# validated photograph, framed as [4-byte JSON length][JSON][image bytes].
AI_BINARY_CONTENT_TYPE = "application/vnd.pcbuilder.ai-chat+bin"
MAX_BINARY_BODY_BYTES = 4 + MAX_BODY_BYTES + MAX_IMAGE_BYTES
GUEST_COOKIE = "pc_ai_guest"
GUEST_COOKIE_MAX_AGE = 60 * 60 * 12
# Server-established guest ownership: a per-process HMAC secret signs the opaque
# guest token. No secret is ever sent to the model or browser (HttpOnly cookie).
_GUEST_SECRET = secrets.token_bytes(32)
_encoder = EventEncoder()

_process_config: tuple[Any, ...] | None = None


def _ensure_process_config() -> None:
    """Apply settings-driven capacity/registry limits once per config change."""
    global _process_config
    settings = get_settings()
    fingerprint = (
        settings.ai_max_active_runs,
        settings.ai_max_waiting_runs,
        settings.ai_admission_wait_seconds,
        settings.ai_max_provider_calls,
        settings.ai_provider_wait_seconds,
        settings.ai_proposal_ttl_seconds,
        settings.ai_proposal_max_entries,
    )
    if fingerprint == _process_config:
        return
    capacity.configure(
        CapacitySettings(
            max_active_runs=settings.ai_max_active_runs,
            max_waiting_runs=settings.ai_max_waiting_runs,
            admission_wait_seconds=settings.ai_admission_wait_seconds,
            max_provider_calls=settings.ai_max_provider_calls,
            provider_wait_seconds=settings.ai_provider_wait_seconds,
        )
    )
    proposal_registry.configure(
        settings.ai_proposal_ttl_seconds, settings.ai_proposal_max_entries
    )
    _process_config = fingerprint


def configure_process_state() -> None:
    """Explicit hook used by the app lifespan and tests."""
    global _process_config
    _process_config = None
    _ensure_process_config()


def _sign_guest(token: str) -> str:
    signature = hmac.new(
        _GUEST_SECRET, token.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return f"{token}.{signature[:32]}"


def _verify_guest(value: str | None) -> str | None:
    if not value or "." not in value:
        return None
    token, _, signature = value.partition(".")
    if not token or not signature:
        return None
    expected = hmac.new(
        _GUEST_SECRET, token.encode("utf-8"), hashlib.sha256
    ).hexdigest()[:32]
    if not hmac.compare_digest(signature, expected):
        return None
    return token


def _resolve_owner(request: Request, user: Any | None) -> tuple[str, str | None]:
    """Verified owner key + optional new guest cookie value to set."""
    if user is not None:
        return f"user:{user.id}", None
    existing = _verify_guest(request.cookies.get(GUEST_COOKIE))
    if existing is not None:
        return f"guest:{existing}", None
    token = secrets.token_urlsafe(18)
    return f"guest:{token}", _sign_guest(token)


def _set_guest_cookie(response: Response, value: str | None) -> None:
    if not value:
        return
    response.set_cookie(
        GUEST_COOKIE,
        value,
        max_age=GUEST_COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        path="/api/v1/ai",
    )


def _receive(body: bytes):
    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": body, "more_body": False}

    return receive


async def _read_bounded_body(request: Request, limit: int) -> bytes:
    """Read the request body in bounded chunks; never trust Content-Length."""
    buffer = bytearray()
    async for chunk in request.stream():
        if not chunk:
            continue
        if len(buffer) + len(chunk) > limit:
            raise PayloadTooLargeError("AI request body is too large")
        buffer.extend(chunk)
    return bytes(buffer)


async def _read_chat_body(request: Request) -> tuple[bytes, bytes | None]:
    """Read either the ordinary JSON chat body or one image-bearing body.

    Both paths are bounded while streaming into memory only — no temporary file
    spooling, no disk writes. Returns `(agui_json_bytes, image_bytes_or_none)`.
    """
    content_type = (
        (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    )
    if content_type != AI_BINARY_CONTENT_TYPE:
        return await _read_bounded_body(request, MAX_BODY_BYTES), None
    raw = await _read_bounded_body(request, MAX_BINARY_BODY_BYTES)
    if len(raw) < 4:
        raise InvalidInputError("Invalid image-enabled chat request body")
    json_length = int.from_bytes(raw[:4], "big")
    if json_length <= 0 or json_length > MAX_BODY_BYTES or 4 + json_length > len(raw):
        raise InvalidInputError("Invalid image-enabled chat request body")
    return raw[4 : 4 + json_length], raw[4 + json_length :]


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


def _augment_pool_from_catalog(
    db: Session, message: str, existing_ids: set[int]
) -> list[Any]:
    """Bounded catalog lookups for product names/brands used in an operation.

    Only runs for messages that carry a mutation wording; at most two bounded
    searches. Resolved identities still come from verified catalog records.
    """
    tokens = [
        token
        for token in clean_text(message, 400).replace("/", " ").split()
        if len(token.strip(".,!?«»\"'()")) >= 2
    ]
    known_verbs = {
        "замени",
        "поменяй",
        "смени",
        "вместо",
        "поставь",
        "установи",
        "добавь",
        "удали",
        "убери",
        "replace",
        "swap",
        "with",
        "на",
        "the",
        "and",
        "для",
        "мне",
        "сборку",
        "сборке",
    }
    queries: list[str] = []
    for token in tokens:
        normalized = token.lower().strip(".,!?«»\"'()")
        if normalized in known_verbs or len(normalized) < 2:
            continue
        if normalized not in queries:
            queries.append(normalized)
        if len(queries) >= 2:
            break
    refs: list[Any] = []
    for query in queries:
        try:
            page = catalog_service.list_products(
                db, page=1, page_size=4, q=query, sort="relevance"
            )
        except Exception as exc:
            logger.info(
                "uxo_catalog_pool_lookup_failed query=%s error_class=%s",
                query[:40],
                type(exc).__name__,
            )
            continue
        ids = [item.id for item in page.items if item.id not in existing_ids]
        if not ids:
            continue
        details = catalog_service.get_active_products_by_ids(db, ids)
        for pid in ids:
            detail = details.get(pid)
            if detail is None:
                continue
            existing_ids.add(pid)
            refs.append(to_product_reference(detail))
        if len(refs) >= 8:
            break
    return refs


def _prepare_chat_payload(
    session_factory: SessionFactory,
    forwarded: ForwardedProps,
    owner_scope: str,
    history: list[dict[str, str]],
    current_text: str,
) -> dict[str, Any]:
    """Synchronous DB-dependent pre-stream preparation in a worker thread.

    Owns one short-lived session that is always closed before any model capacity
    is awaited, so no database connection is retained during model execution.
    """
    session = session_factory()
    try:
        draft_snapshot = build_draft_snapshot(
            session, forwarded.draft, owner_scope=owner_scope, source="current_draft"
        )
        previous_snapshot = build_draft_snapshot(
            session,
            forwarded.previous_snapshot,
            owner_scope=owner_scope,
            source="proposed",
        )
        previous_post_snapshot = build_draft_snapshot(
            session,
            forwarded.previous_snapshot_post,
            owner_scope=owner_scope,
            source="proposed",
        )
        conversation = forwarded.conversation
        candidate_ids: list[int] = []
        if conversation is not None:
            for pid in conversation.offered_product_ids:
                if isinstance(pid, int) and pid > 0 and pid not in candidate_ids:
                    candidate_ids.append(pid)
        candidate_refs: list[Any] = []
        known_ids: set[int] = set()
        # Previously offered product references keep the bounded maximum of 12
        # (an eight-component build plus its alternatives). One batch lookup.
        offered_ids = candidate_ids[:12]
        if offered_ids:
            details_by_id = catalog_service.get_products_by_ids(
                session, offered_ids, include_inactive=True
            )
            ordered = [pid for pid in offered_ids if pid in details_by_id]
            candidate_refs = [
                to_product_reference(details_by_id[pid]) for pid in ordered
            ]
            known_ids = set(ordered)
        draft_refs: list[Any] = []
        if draft_snapshot is not None:
            draft_ids = list(
                dict.fromkeys(
                    pid
                    for pid in draft_snapshot.slots.as_dict().values()
                    if isinstance(pid, int) and pid > 0 and pid not in known_ids
                )
            )
            if draft_ids:
                # One bounded batch lookup instead of a per-product query (N+1).
                draft_details = catalog_service.get_products_by_ids(
                    session, draft_ids[:12], include_inactive=True
                )
                for pid in draft_ids[:12]:
                    detail = draft_details.get(pid)
                    if detail is None:
                        continue
                    draft_refs.append(to_product_reference(detail))
                    known_ids.add(pid)
        resolved = resolve_reference(
            current_text,
            candidate_refs,
            conversation=conversation,
            history=history,
            draft_snapshot=draft_snapshot,
        )
        pool_extra: list[Any] = []
        lowered = current_text.lower()
        if any(
            verb in lowered
            for verb in ("замени", "поменяй", "смени", "вместо", "replace", "swap")
        ):
            pool_extra = _augment_pool_from_catalog(session, current_text, known_ids)
        parsed_customer = parse_requirements(current_text)
        authorization, directive = interpret_operation(
            current_text,
            locale=forwarded.locale,
            conversation=conversation,
            resolved=resolved,
            parsed_category_slug=parsed_customer.category_slug,
            draft_snapshot=draft_snapshot,
            candidates=list(candidate_refs) + pool_extra,
            draft_products=draft_refs,
        )
        # Resolved target product for a replace operation (for Value/catalog data).
        resolved_target_ref = None
        if directive.target_product_id is not None:
            for ref in list(candidate_refs) + pool_extra + draft_refs:
                if ref.product_id == directive.target_product_id:
                    resolved_target_ref = ref
                    break
        return {
            "draft_snapshot": draft_snapshot,
            "previous_snapshot": previous_snapshot,
            "previous_post_snapshot": previous_post_snapshot,
            "candidate_refs": candidate_refs,
            "draft_refs": draft_refs,
            "extra_refs": pool_extra,
            "resolved": resolved,
            "authorization": authorization,
            "directive": directive,
            "parsed_customer": parsed_customer,
            "resolved_target_ref": resolved_target_ref,
        }
    finally:
        session.close()


def _sse_custom(name: str, value: dict[str, Any]) -> str:
    event = CustomEvent(type=EventType.CUSTOM, name=name, value=value)
    return _encoder.encode(event)


def _diagnostics_for(
    deps: UXODeps,
    agent: str,
    stage: str,
    limits,
    reserve_seconds: float,
) -> ModelCallDiagnostics:
    diagnostics = ModelCallDiagnostics(
        run_id=deps.run_id,
        agent=agent,
        domain=UXO_DOMAIN,
        stage=stage,
        tool_calls=0,
        request_limit=limits.request_limit,
        tool_calls_limit=limits.tool_calls_limit,
        results_available=False,
        reserve_seconds=reserve_seconds,
        budget=deps.budget,
    )
    diagnostics.sync_from_budget()
    return diagnostics


async def _precompute_mandatory_visual(
    deps: UXODeps, context: ChatRequestContext
) -> list[str]:
    """Deterministically execute a qualifying visual product search once.

    Guarantees the Catalog-owned visual operation actually runs for a request
    that carries a validated photograph and explicitly asks for an identical or
    visually similar store product, regardless of the orchestrator model's tool
    choice. The verified result is stored in the shared request results so the
    later Catalog delegation (when requested by the model) reuses it instead of
    executing a second visual search. No catalog delegation slot is consumed
    here: the model may still present the verified result through Catalog.
    """
    if not wants_visual_product_search(context):
        return []
    if deps.image is None or deps.results is None:
        return []
    existing = deps.results.get("catalog", "catalog_visual_result")
    if existing is not None:
        return []
    settings = get_settings()
    limits = specialist_limits("catalog")
    timeout = visual_execution_timeout(deps.budget.remaining(), settings)
    token = set_model_call_context(
        _diagnostics_for(
            deps,
            "catalog",
            "precomputed_visual_search",
            limits,
            settings.ai_specialist_reserve_seconds,
        )
    )
    frames: list[str] = []
    try:
        result = await visual_search_handler(
            deps,
            goal=(context.message or "")[:200] or None,
            limit=6,
            timeout=timeout,
        )
        deps.store_result("catalog", "catalog_visual_result", result)
        logger.info(
            "uxo_precomputed_visual run_id=%s status=%s products=%d deadline_s=%.1f",
            deps.run_id,
            result.status,
            len(result.products),
            timeout,
        )
        frames.append(
            _sse_custom(
                "uxo_visual_preinvoked",
                {
                    "agent": "catalog",
                    "status": "completed" if result.error is None else "failed",
                    "error_kind": result.error.kind if result.error else None,
                },
            )
        )
    except Exception as exc:
        logger.warning(
            "uxo_precomputed_visual_failed run_id=%s error_class=%s",
            deps.run_id,
            type(exc).__name__,
        )
        frames.append(
            _sse_custom(
                "uxo_visual_preinvoked",
                {"agent": "catalog", "status": "failed", "error_kind": "unknown"},
            )
        )
    finally:
        reset_model_call_context(token)
    return frames


async def _precompute_mandatory_value(
    suite: Any,
    deps: UXODeps,
    prepared: dict[str, Any],
    context: ChatRequestContext,
    current_text: str,
) -> list[str]:
    """Execute mandatory Value work BEFORE the orchestrator stream starts.

    Deterministic arithmetic runs the real handler without an extra provider
    call; qualitative financial judgement invokes the real Value agent. Returns
    AG-UI SSE frames describing the truthful activity actually performed.
    """
    required = plan_required_execution(context)
    if not required.financial:
        return []
    settings = get_settings()
    # Comparison subjects are the explicitly selected products only (offered
    # recommendations / resolved reference / explicit replacement pair / the
    # draft when the request is about the draft). Unrelated draft components
    # never contaminate a price comparison.
    conversation = context.conversation
    resolved = context.resolved_reference
    refs: list[Any] = select_comparison_subjects(
        required=required,
        message=current_text,
        offered_ids=(
            list(conversation.offered_product_ids) if conversation is not None else []
        ),
        candidate_refs=list(prepared.get("candidate_refs") or []),
        extra_refs=list(prepared.get("extra_refs") or []),
        draft_refs=list(prepared.get("draft_refs") or []),
        resolved_id=(
            resolved.product_id
            if resolved is not None and resolved.status == "resolved"
            else None
        ),
        resolved_ref=prepared.get("resolved_target_ref"),
        directive=prepared.get("directive"),
    )
    frames: list[str] = []
    if required.value_mode == "deterministic":
        execution = deterministic_price_execution(refs, deps.locale)
        if execution.satisfied and execution.result.product_comparison is not None:
            deps.store_result(
                "value", "value_comparison", execution.result.product_comparison
            )
            if execution.result.price_snapshot is not None:
                deps.store_result(
                    "value", "price_snapshot", execution.result.price_snapshot
                )
            deps.request_audit["value_summary"] = execution.summary
            deps.request_audit["value_product_ids"] = execution.product_ids
            deps.request_audit["value_execution"] = "deterministic"
            frames.append(
                _sse_custom(
                    "uxo_value_deterministic",
                    {
                        "operation": execution.operation,
                        "mode": "deterministic",
                        "product_ids": execution.product_ids,
                        "status": "completed",
                    },
                )
            )
        return frames

    # Full Value specialist (qualitative judgement).
    limits = specialist_limits("value")
    task = build_value_task(
        required,
        current_text,
        refs,
        budget_rub=context.hard_total_budget_rub or context.hard_budget_rub,
    )
    prompt = (
        "Customer request for the Value specialist.\n"
        f"Task: {task.goal}\n"
        f"Structured task: {task.model_dump_json()}\n"
        f"Reply language: {deps.locale}"
    )
    token = set_model_call_context(
        _diagnostics_for(
            deps,
            "value",
            "precomputed_value",
            limits,
            settings.ai_specialist_reserve_seconds,
        )
    )
    try:
        deps.budget.reserve_delegation("value")
        remaining = deps.budget.remaining()
        timeout = max(
            1.0,
            min(
                remaining - settings.ai_specialist_reserve_seconds,
                settings.effective_specialist_timeout,
            ),
        )
        result = await suite.value.run(
            prompt,
            deps=deps,
            usage_limits=limits.usage_limits(),
            timeout=timeout,
        )
        value_result: ValueResult = result.output
        deps.budget.complete_delegation("value", success=value_result.error is None)
        missing = verify_value_result(
            value_result,
            required=required,
            required_product_ids=[ref.product_id for ref in refs][:6],
        )
        if value_result.product_comparison is not None:
            deps.store_result(
                "value", "value_comparison", value_result.product_comparison
            )
        if value_result.price_snapshot is not None:
            deps.store_result("value", "price_snapshot", value_result.price_snapshot)
        if value_result.budget_assessment is not None:
            deps.store_result(
                "value", "budget_assessment", value_result.budget_assessment
            )
        summary = summarize_value_result(value_result)
        if summary:
            deps.request_audit["value_summary"] = summary
        deps.request_audit["value_execution"] = "agent"
        deps.request_audit["value_missing"] = missing
        frames.append(
            _sse_custom(
                "uxo_specialist_preinvoked",
                {
                    "agent": "value",
                    "status": "completed" if not missing else "failed",
                    "error_kind": (
                        value_result.error.kind if value_result.error else None
                    )
                    or (missing[0] if missing else None),
                },
            )
        )
    except Exception as exc:
        deps.budget.complete_delegation("value", success=False)
        logger.warning(
            "uxo_precomputed_value_failed run_id=%s error_class=%s",
            deps.run_id,
            type(exc).__name__,
        )
        frames.append(
            _sse_custom(
                "uxo_specialist_preinvoked",
                {"agent": "value", "status": "failed", "error_kind": "unknown"},
            )
        )
    finally:
        reset_model_call_context(token)
    return frames


@router.post("/chat")
async def chat(
    request: Request,
    user: OptionalUserDep,
    session_factory: Annotated[SessionFactory, Depends(get_ai_session_factory)],
) -> Response:
    """Stream the real PydanticAI UXO orchestrator over the AG-UI protocol."""
    _ensure_process_config()
    settings = get_settings()
    key, limit = _rate_limit_key(request, user)
    chat_rate_limiter.check(key, limit)

    body, image_bytes = await _read_chat_body(request)
    validated_image: RequestImage | None = None
    if image_bytes is not None:
        try:
            # Pillow decoding/verification/normalization is CPU-heavy and runs
            # off the event loop inside a bounded worker pool.
            validated_image = await run_image_processing(
                validate_image_bytes, image_bytes
            )
        except ImageValidationError as exc:
            if exc.code == "image_too_large":
                raise PayloadTooLargeError("Uploaded image is too large") from exc
            # Only the safe validation code is reported — never image data.
            raise InvalidInputError(f"Invalid image: {exc.code}") from exc
        finally:
            image_bytes = None

    def _discard_validated_image() -> None:
        if validated_image is not None:
            validated_image.clear()

    try:
        run_input: RunAgentInput = AGUIAdapter.build_run_input(body)
    except ValidationError as exc:
        _discard_validated_image()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invalid AG-UI run input",
        ) from exc

    raw_forwarded = run_input.forwarded_props or {}
    try:
        forwarded = ForwardedProps.model_validate(raw_forwarded)
    except ValidationError as exc:
        _discard_validated_image()
        raise InvalidInputError("Invalid request context") from exc

    thread_id = clean_text(run_input.thread_id, 128) or "thread"
    run_id = clean_text(run_input.run_id, 128) or "run"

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
        _discard_validated_image()
        raise InvalidInputError("A user message is required")
    # Only an actually validated, request-scoped photograph counts as an image:
    # a filename or an attachment flag alone never claims image support.
    has_image = validated_image is not None

    current_text = text_messages[-1][1]
    history = [
        {"role": role, "content": content} for role, content in text_messages[:-1]
    ]
    history_dicts = [{"role": role, "content": content} for role, content in history]

    owner_scope, guest_cookie = _resolve_owner(request, user)

    # One active generation per verified owner + conversation identity.
    if not capacity.active_runs.acquire(owner_scope, thread_id):
        # Rejected duplicate conversation: release the validated photograph of
        # this request immediately.
        _discard_validated_image()
        return JSONResponse(
            status_code=409,
            content={
                "code": "ai_run_in_progress",
                "detail": "AI run already in progress",
            },
        )

    # Two independent resources are owned by this request:
    #   * the conversation lock (acquired above), and
    #   * one run admission permit (acquired below, may stay unacquired).
    # Neither is ever released by an exception handler: a single owner
    # (this `finally`, or the stream lifecycle after ownership transfer)
    # releases each resource exactly once.
    run_permit: RunPermit | None = None
    stream_owns_lifecycle = False
    deps: UXODeps | None = None
    closed_run = {"done": False}
    try:
        # Bounded admission wait; no database connection or run budget exists yet.
        try:
            run_permit = await capacity.runs.acquire_lease(UXO_DOMAIN)
        except CapacityExceededError:
            return JSONResponse(
                status_code=503,
                content={
                    "code": "ai_capacity_exceeded",
                    "detail": "The assistant is currently busy. Please try again shortly.",
                },
            )

        # Blocking SQLAlchemy preparation moved off the event loop; the session
        # closes before the model is invoked, so no connection is held while
        # waiting for model capacity or completion.
        prepared = await run_in_threadpool(
            _prepare_chat_payload,
            session_factory,
            forwarded,
            owner_scope,
            history_dicts,
            current_text,
        )
        draft_snapshot = prepared["draft_snapshot"]
        previous_snapshot = prepared["previous_snapshot"]
        previous_post_snapshot = prepared["previous_post_snapshot"]
        resolved = prepared["resolved"]
        authorization = prepared["authorization"]
        directive = prepared["directive"]
        parsed_customer = prepared["parsed_customer"]
        hard_budget = parsed_customer.max_budget_rub
        hard_total_budget = (
            hard_budget
            if hard_budget is not None and parsed_customer.category_slug is None
            else None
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
            conversation=forwarded.conversation,
            resolved_reference=resolved,
            operation_directive=directive,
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
            image=validated_image,
            owner_scope=owner_scope,
        )
        budget = deps.budget

        sanitized_messages: list[Any] = []
        for index, turn in enumerate(bounded.history):
            model = UserMessage if turn.role == "user" else AssistantMessage
            sanitized_messages.append(
                model(id=f"history-{index}", content=turn.content)
            )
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
        # The adapter always receives the canonical JSON content type, even when
        # the atomic image transport used its bounded binary content type.
        inner_scope = dict(request.scope)
        inner_scope["headers"] = [
            (key, value)
            for key, value in inner_scope.get("headers", [])
            if key.lower() != b"content-type"
        ] + [(b"content-type", b"application/json")]
        inner_request = StarletteRequest(
            scope=inner_scope, receive=_receive(sanitized_body)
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
            prelude_events = await _precompute_mandatory_visual(deps, context)
            prelude_events.extend(
                await _precompute_mandatory_value(
                    suite, deps, prepared, context, current_text
                )
            )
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
            raise ServiceUnavailableError(
                "AI service is temporarily unavailable"
            ) from exc
        logger.info(
            "uxo_chat_dispatched run_id=%s elapsed=%.2f",
            run_id,
            time.monotonic() - started,
        )
        _set_guest_cookie(response, guest_cookie)

        def _close_run() -> None:
            if closed_run["done"]:
                return
            closed_run["done"] = True
            _release_run(owner_scope, thread_id, run_permit)
            # Release the application-owned image buffer immediately.
            deps.release_image()

        response = _with_run_diagnostics(
            response,
            deps,
            limits,
            prelude_events,
            on_close=_close_run,
        )
        # Ownership of both resources moved to the stream lifecycle.
        stream_owns_lifecycle = True
        return response
    finally:
        if not stream_owns_lifecycle:
            if run_permit is not None:
                run_permit.release()
            capacity.active_runs.release(owner_scope, thread_id)
            if deps is not None:
                deps.release_image()
            elif validated_image is not None:
                validated_image.clear()


def _release_run(
    owner_scope: str, thread_id: str, run_permit: RunPermit | None
) -> None:
    if run_permit is not None:
        run_permit.release()
    capacity.active_runs.release(owner_scope, thread_id)


def _with_run_diagnostics(
    response: Response,
    deps: UXODeps,
    limits,
    prelude_events: list[str],
    *,
    on_close: Any,
) -> Response:
    body_iterator = getattr(response, "body_iterator", None)
    if body_iterator is None:
        on_close()
        return response
    diagnostics = ModelCallDiagnostics(
        run_id=deps.run_id,
        agent="orchestrator",
        domain=UXO_DOMAIN,
        stage="chat",
        request_limit=limits.request_limit,
        tool_calls_limit=limits.tool_calls_limit,
        results_available=False,
        reserve_seconds=0.0,
        budget=deps.budget,
    )

    async def streaming():
        token = set_model_call_context(diagnostics)
        closed = False
        try:
            for frame in prelude_events:
                yield frame.encode("utf-8")
            async for chunk in body_iterator:
                diagnostics.sync_from_budget()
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
            if not closed:
                closed = True
                on_close()
            logger.info(
                "uxo_chat_finished run_id=%s elapsed=%.2f bus=%s",
                deps.run_id,
                deps.budget.elapsed(),
                deps.budget.snapshot(),
            )

    response.body_iterator = streaming()
    # Safety net: if the stream generator is never started (early disconnect)
    # the background task still releases the run resources and image buffer.
    response.background = BackgroundTask(on_close)
    return response


@router.post("/proposals/validate", response_model=ProposalValidationResponse)
async def validate_proposal_endpoint(
    request: Request,
    response: Response,
    user: OptionalUserDep,
    session_factory: Annotated[SessionFactory, Depends(get_ai_session_factory)],
) -> ProposalValidationResponse:
    """Read-only deterministic validation derived from the registered proposal.

    Client-supplied authorization claims are ignored: permitted slots, removal
    and target product ids come exclusively from the server-side registry entry
    authenticated for this verified owner.
    """
    _ensure_process_config()
    key, limit = _rate_limit_key(request, user)
    # Separate namespace for proposal completion so normal chat capacity and
    # proposal validation/confirmation never consume each other's budget.
    chat_rate_limiter.check(f"proposal:{key}", limit)
    owner_scope, guest_cookie = _resolve_owner(request, user)
    try:
        payload = await request.json()
    except Exception:
        return reject_malformed_request(["invalid_json"])
    if not isinstance(payload, dict):
        return reject_malformed_request(["invalid_body"])
    proposal_id = payload.get("proposal_id")
    raw_items = payload.get("items")
    if not isinstance(raw_items, list) or len(raw_items) == 0:
        rejection = reject_malformed_request(
            ["empty_selection"],
            code="unauthorized_operation",
            stage="authorization",
            proposal_id=proposal_id if isinstance(proposal_id, str) else None,
        )
        logger.warning(
            "uxo_proposal_rejected proposal_id=%s operation=%s code=%s stage=%s reasons=%s",
            proposal_id if isinstance(proposal_id, str) else None,
            payload.get("operation"),
            rejection.code,
            rejection.stage,
            rejection.reasons[:4],
        )
        return rejection
    try:
        body = ProposalValidationRequest.model_validate(payload)
    except ValidationError as exc:
        rejection = reject_malformed_request(
            [f"schema_invalid:{len(exc.errors())}"],
            code="malformed_proposal",
            stage="request",
            proposal_id=proposal_id if isinstance(proposal_id, str) else None,
        )
        logger.warning(
            "uxo_proposal_rejected proposal_id=%s code=%s stage=%s errors=%d",
            proposal_id if isinstance(proposal_id, str) else None,
            rejection.code,
            rejection.stage,
            len(exc.errors()),
        )
        return rejection

    def _run_validation() -> ProposalValidationResponse:
        session = session_factory()
        try:
            return validate_proposal(
                session, body, registry=proposal_registry, owner_key=owner_scope
            )
        finally:
            session.close()

    result = await run_in_threadpool(_run_validation)
    _set_guest_cookie(response, guest_cookie)
    diagnostics = proposal_diagnostics(body)
    if result.valid:
        # Successful validation is NOT an application: it only issues a token for
        # this exact validated snapshot and never marks the proposal applied.
        if body.proposal_id:
            token = proposal_registry.mark_validated(
                body.proposal_id,
                owner_scope,
                total_price_rub=result.total_price_rub,
                signature=result.signature,
                draft_id=body.draft_id,
                draft_revision=body.draft_revision,
            )
            if token is not None:
                result = result.model_copy(update={"confirmation_token": token})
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


@router.post("/proposals/applied", response_model=ProposalAppliedResponse)
async def proposal_applied_endpoint(
    request: Request,
    response: Response,
    user: OptionalUserDep,
    session_factory: Annotated[SessionFactory, Depends(get_ai_session_factory)],
) -> ProposalAppliedResponse:
    """Report a proposal as applied — only after the configurator changed.

    The client-side builder store is the application source of truth: this
    endpoint records the successful mutation for the server registry. A report
    is accepted only with the confirmation token of the exact validated
    snapshot; if catalogue prices moved since validation, the old confirmation
    is invalidated and the new amount is returned for explicit approval.
    """
    _ensure_process_config()
    key, limit = _rate_limit_key(request, user)
    chat_rate_limiter.check(f"proposal:{key}", limit)
    owner_scope, guest_cookie = _resolve_owner(request, user)
    try:
        body = ProposalAppliedRequest.model_validate(await request.json())
    except Exception as exc:
        raise InvalidInputError("Invalid proposal application report") from exc

    record = proposal_registry.get(body.proposal_id, owner_scope)
    if record is None:
        return ProposalAppliedResponse(applied=False, code="proposal_expired")
    if (
        record.validation_token is None
        or body.confirmation_token != record.validation_token
    ):
        return ProposalAppliedResponse(applied=False, code="stale_validation")
    # Signature of the validated snapshot used for the fresh price lookup; the
    # registry is rechecked atomically after the asynchronous catalog work, so a
    # concurrent state change can never be acknowledged with stale assumptions.
    validated_signature = record.validated_signature

    def _current_total(signature: str | None) -> Decimal | None:
        slots = slots_from_signature(signature)
        if not slots:
            return None
        ids = [pid for pid in slots.values() if isinstance(pid, int) and pid > 0]
        if not ids:
            return None
        session = session_factory()
        try:
            details = catalog_service.get_active_products_by_ids(session, ids)
        finally:
            session.close()
        if len(details) != len(set(ids)):
            return None
        return sum((detail.price for detail in details.values()), Decimal("0.00"))

    current_total = await run_in_threadpool(_current_total, validated_signature)
    outcome = proposal_registry.complete_application(
        body.proposal_id,
        owner_scope,
        token=body.confirmation_token,
        draft_id=body.draft_id,
        draft_revision=body.draft_revision,
        signature=body.signature,
        current_total_rub=current_total,
        total_signature=validated_signature,
    )
    _set_guest_cookie(response, guest_cookie)
    if outcome.code == "changed_price":
        logger.info(
            "uxo_proposal_price_moved proposal_id=%s owner_scope=%s",
            body.proposal_id,
            owner_scope,
        )
        return ProposalAppliedResponse(
            applied=False,
            code="changed_price",
            total_price_rub=outcome.total_price_rub,
            confirmation_token=outcome.token,
        )
    if not outcome.applied:
        logger.warning(
            "uxo_proposal_applied_rejected proposal_id=%s owner_scope=%s code=%s",
            body.proposal_id,
            owner_scope,
            outcome.code,
        )
        return ProposalAppliedResponse(
            applied=False, code=outcome.code or "stale_validation"
        )
    logger.info(
        "uxo_proposal_applied proposal_id=%s owner_scope=%s revision=%s "
        "duplicate=%s status=%s",
        body.proposal_id,
        owner_scope,
        body.draft_revision,
        outcome.duplicate,
        outcome.status,
    )
    return ProposalAppliedResponse(applied=True)


__all__ = ["configure_process_state", "router"]
