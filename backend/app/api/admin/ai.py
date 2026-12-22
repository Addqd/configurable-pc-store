"""`/api/v1/admin/ai` — the protected BAO administrative assistant API (§8.1).

Every route runs under `Depends(get_current_admin)` of the admin package and adds
its own verified `AdminUserDep`; the actor, its role and its capabilities come from
the server session only. The streaming chat endpoint never writes to the store:
the only write path is `app.ai.bao.execution`, reached by the proposal endpoints
after a real click.

Request bodies are bounded while streaming into memory only — no temporary file
spooling and no disk writes. An image-bearing request uses the framed binary
content type `[4-byte big-endian JSON length][JSON metadata][file bytes...]`,
exactly like the existing UXO transport.
"""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from typing import Annotated, Any

from ag_ui.core import CustomEvent, EventType, RunAgentInput
from ag_ui.encoder import EventEncoder
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse, Response
from pydantic import ValidationError
from pydantic_ai.ui.ag_ui import AGUIAdapter
from starlette.background import BackgroundTask
from starlette.requests import Request as StarletteRequest

from app.ai.bao.attachments import AttachmentPurpose, attachment_store
from app.ai.bao.authorization import AdminIdentity, BAOForbiddenError
from app.ai.bao.dependencies import (
    BAOBudget,
    BAODeps,
    SessionFactory,
    get_bao_session_factory,
)
from app.ai.bao.execution import (
    ProposalRevisionError,
    ProposalUnavailableError,
    apply_transition,
    discard_proposal,
    proposal_views,
    undo_transition,
)
from app.ai.bao.orchestrator import (
    ORCHESTRATOR_USAGE,
    default_reviews_navigation,
    get_bao_agent_suite,
)
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import (
    BaoChatContext,
    ProposalDiscardRequest,
    ProposalStateRequest,
    ProposalStateResponse,
    ProposalTransitionRequest,
    ProposalTransitionResponse,
    ReviewSet,
    SearchResult,
)
from app.ai.bao.stream_events import (
    CUSTOM_RESULT_EVENT,
    bao_result_value,
    blocks_from_tool_result,
)
from app.ai.shared.concurrency import (
    BAO_DOMAIN,
    CapacityExceededError,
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
from app.ai.shared.run_context import (
    ModelCallDiagnostics,
    reset_model_call_context,
    set_model_call_context,
)
from app.ai.uxo.guards import clean_text
from app.api.deps import AdminUserDep
from app.core.security import get_settings
from app.services.errors import (
    InvalidInputError,
    PayloadTooLargeError,
    ServiceUnavailableError,
)

logger = logging.getLogger("app.ai.bao")

router = APIRouter(prefix="/ai", tags=["admin: ai"])

MAX_JSON_BYTES = 200_000
ADMIN_AI_BINARY_CONTENT_TYPE = "application/vnd.pcbuilder.admin-ai+bin"
MAX_FILES = 2
MAX_BINARY_BYTES = 4 + MAX_JSON_BYTES + MAX_FILES * MAX_IMAGE_BYTES
ALLOWED_PURPOSES = ("search", "publish")

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_NUMBER_LOOKUP_RE = re.compile(
    r"(?:\u2116|пользовател[а-я]*\s+|user\s+|id\s?=\s?)(\d{1,12})",
    re.IGNORECASE,
)

_encoder = EventEncoder()


def _identity(admin: Any) -> AdminIdentity:
    return AdminIdentity(
        id=int(admin.id),
        role=str(admin.role),
        display_name=str(getattr(admin, "display_name", "") or ""),
    )


def _receive(body: bytes):
    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": body, "more_body": False}

    return receive


async def _read_bounded(request: Request, limit: int) -> bytes:
    buffer = bytearray()
    async for chunk in request.stream():
        if not chunk:
            continue
        if len(buffer) + len(chunk) > limit:
            raise PayloadTooLargeError("Request body is too large")
        buffer.extend(chunk)
    return bytes(buffer)


async def _read_body(request: Request) -> tuple[bytes, list[dict[str, Any]]]:
    """Return `(json_bytes, files)`, bounded in memory with no disk spooling."""
    content_type = (
        (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    )
    if content_type != ADMIN_AI_BINARY_CONTENT_TYPE:
        return await _read_bounded(request, MAX_JSON_BYTES), []
    raw = await _read_bounded(request, MAX_BINARY_BYTES)
    if len(raw) < 4:
        raise InvalidInputError("Invalid image-enabled request body")
    json_length = int.from_bytes(raw[:4], "big")
    if json_length <= 0 or json_length > MAX_JSON_BYTES or 4 + json_length > len(raw):
        raise InvalidInputError("Invalid image-enabled request body")
    payload = raw[4 : 4 + json_length]
    tail = raw[4 + json_length :]
    try:
        metadata = json.loads(payload.decode("utf-8"))
    except UnicodeDecodeError, json.JSONDecodeError:
        raise InvalidInputError("Invalid request metadata") from None
    declared = metadata.get("files") or []
    if not isinstance(declared, list) or len(declared) > MAX_FILES:
        raise InvalidInputError("Too many attached files")
    files: list[dict[str, Any]] = []
    offset = 0
    for item in declared:
        size = int(item.get("size") or 0)
        if size <= 0 or size > MAX_IMAGE_BYTES:
            raise InvalidInputError("Invalid attachment size")
        chunk = tail[offset : offset + size]
        if len(chunk) != size:
            raise InvalidInputError("Truncated attachment")
        files.append(
            {
                "filename": str(item.get("filename") or "image")[:120],
                "bytes": chunk,
            }
        )
        offset += size
    if offset != len(tail):
        raise InvalidInputError("Unexpected trailing data in request body")
    metadata.pop("files", None)
    return json.dumps(metadata).encode("utf-8"), files


def _extract_text(run_input: RunAgentInput) -> tuple[str, list[dict[str, str]]]:
    messages: list[tuple[str, str]] = []
    for message in run_input.messages:
        role = getattr(message, "role", None)
        if role not in ("user", "assistant"):
            continue
        content = getattr(message, "content", None)
        text = content if isinstance(content, str) else ""
        if not isinstance(content, str) and isinstance(content, list):
            parts = []
            for part in content:
                value = (
                    part.get("text")
                    if isinstance(part, dict)
                    else getattr(part, "text", "")
                )
                if isinstance(value, str):
                    parts.append(value)
            text = "\n".join(parts)
        cleaned = clean_text(text, 8000)
        if cleaned:
            messages.append((str(role), cleaned))
    if not messages or messages[-1][0] != "user":
        raise InvalidInputError("A user message is required")
    history = [{"role": role, "content": content} for role, content in messages[:-1]]
    return messages[-1][1], history


def _register_user_lookups(owner: str, text: str) -> tuple[str, list[str]]:
    """Replace contacts with owner-scoped lookup refs before any model call."""
    refs: list[str] = []

    def remember(term: str) -> str:
        record = reference_registry.register(
            kind="user_lookup",
            owner=owner,
            payload={"term": term},
            filters={"lookup": True},
        )
        refs.append(record.ref)
        return f"[lookup {record.ref}]"

    redacted = _EMAIL_RE.sub(lambda match: remember(match.group(0)), text)

    def replace_number(match: re.Match[str]) -> str:
        return remember(match.group(1))

    redacted = _NUMBER_LOOKUP_RE.sub(replace_number, redacted)
    return redacted, refs


def _extract_purpose(run_input: RunAgentInput) -> AttachmentPurpose:
    """Typed attachment purpose of this request, never derived from the page.

    `context.page` carries the administrative route the administrator currently
    has open, which says nothing about what an attached photograph is for. The
    client states the purpose explicitly and an unknown value is refused instead
    of silently falling back to a different lifetime.
    """
    raw = run_input.forwarded_props or {}
    candidate = raw.get("purpose") if isinstance(raw, dict) else None
    if candidate is None:
        return "search"
    if candidate not in ALLOWED_PURPOSES:
        raise InvalidInputError("Unsupported attachment purpose")
    return candidate


def _extract_context(run_input: RunAgentInput, locale: str) -> BaoChatContext:
    raw = run_input.forwarded_props or {}
    candidate = raw.get("context") if isinstance(raw, dict) else None
    try:
        context = BaoChatContext.model_validate(candidate or {})
    except ValidationError:
        context = BaoChatContext()
    if not context.locale:
        forwarded_locale = raw.get("locale") if isinstance(raw, dict) else None
        context.locale = (
            forwarded_locale if forwarded_locale in ("ru", "en") else locale
        )
    return context


@router.post("/chat")
async def admin_chat(
    request: Request,
    admin: AdminUserDep,
    session_factory: Annotated[SessionFactory, Depends(get_bao_session_factory)],
) -> Response:
    """Stream the BAO orchestrator over AG-UI for the verified administrator.

    Lifecycle: every resource this request can acquire (conversation
    registration, run permit, validated image buffers, request-owned attachment
    references, `BAODeps`, streaming ownership) is tracked separately and is
    released by one idempotent cleanup path. Before streaming ownership is
    transferred the outer `finally` owns it; afterwards the streaming wrapper and
    its background fallback own the same path. Cancellation is never swallowed
    and never turned into a successful response.
    """
    identity = _identity(admin)
    owner_scope = identity.owner_scope
    try:
        body, raw_files = await _read_body(request)
    except PayloadTooLargeError as error:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail=str(error)
        ) from error
    except InvalidInputError as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(error)
        ) from error

    validated: list[tuple[dict[str, Any], RequestImage]] = []
    attachment_refs: list[str] = []
    deps: BAODeps | None = None
    permit: RunPermit | None = None
    thread_id = ""
    conversation_registered = False
    stream_owns_lifecycle = False
    closed = {"done": False}

    def _close() -> None:
        """Release exactly what this request acquired; safe to call repeatedly."""
        if closed["done"]:
            return
        closed["done"] = True
        if permit is not None:
            permit.release()
        if conversation_registered:
            capacity.active_runs.release(owner_scope, thread_id)
        if deps is not None:
            deps.release_attachments()
        # Only request-owned files: a publication attachment transferred to a
        # valid proposal keeps its bytes, and recovery material needed by Undo
        # is never released here either.
        for attachment_id in attachment_refs:
            attachment_store.release_unowned(attachment_id, owner_scope)
        # Buffers that never reached the store are dropped immediately.
        for _, image in validated:
            image.clear()
        validated.clear()

    try:
        for item in raw_files:
            try:
                image = await run_image_processing(validate_image_bytes, item["bytes"])
            except ImageValidationError as error:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Invalid image: {error.code}",
                ) from error
            validated.append((item, image))
        try:
            run_input = AGUIAdapter.build_run_input(body)
        except ValidationError as error:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Invalid AG-UI run input",
            ) from error

        current_text, history = _extract_text(run_input)
        locale = "ru"
        context = _extract_context(run_input, locale)
        purpose = _extract_purpose(run_input)
        if validated:
            if purpose == "search" and len(validated) != 1:
                raise InvalidInputError("Image search accepts exactly one photograph")
            if purpose == "publish" and len(validated) > MAX_FILES:
                raise InvalidInputError("At most two photographs can be attached")
        redacted_text, lookup_refs = _register_user_lookups(owner_scope, current_text)
        # All-or-nothing batch registration: a rejected upload leaves every
        # existing attachment untouched and this batch is released by `_close`.
        while validated:
            item, image = validated[0]
            stored = attachment_store.put(
                owner=owner_scope,
                purpose=purpose,
                image=image,
                filename=item["filename"],
            )
            attachment_refs.append(stored.attachment_id)
            validated.pop(0)

        thread_id = (
            clean_text(run_input.thread_id, 128)
            or f"admin-thread-{uuid.uuid4().hex[:12]}"
        )
        run_id = clean_text(run_input.run_id, 128) or f"run_{uuid.uuid4().hex[:12]}"
        context.refs = [*lookup_refs, *attachment_refs][:40]
        context.selected_product_ids = context.selected_product_ids[:50]

        if not capacity.active_runs.acquire(owner_scope, thread_id):
            return JSONResponse(
                status_code=409,
                content={
                    "code": "ai_run_in_progress",
                    "detail": "AI run already in progress",
                },
            )
        conversation_registered = True

        try:
            # Administrative admission uses the trusted server-side domain: the
            # reserved slot is never queued behind the storefront population.
            permit = await capacity.runs.acquire_lease(BAO_DOMAIN)
        except CapacityExceededError:
            return JSONResponse(
                status_code=503,
                content={
                    "code": "ai_capacity_exceeded",
                    "detail": "The assistant is busy",
                },
            )

        settings = get_settings()
        budget = BAOBudget(
            timeout_seconds=float(
                getattr(settings, "ai_run_timeout_seconds", 90.0) or 90.0
            ),
        )
        deps = BAODeps(
            admin=identity,
            locale=context.locale or "ru",
            run_id=run_id,
            thread_id=thread_id,
            context=context,
            budget=budget,
            session_factory=session_factory,
        )
        for attachment_id in attachment_refs:
            deps.track_attachment(attachment_id)

        sanitized = run_input.model_dump(mode="json")
        sanitized["threadId"] = thread_id
        sanitized["runId"] = run_id
        sanitized["messages"] = [
            *[
                {"id": f"h-{index}", "role": item["role"], "content": item["content"]}
                for index, item in enumerate(history[-12:])
            ],
            {"id": "current", "role": "user", "content": redacted_text},
        ]
        sanitized["forwardedProps"] = {
            "context": context.model_dump(mode="json", exclude_none=True),
            "purpose": purpose,
        }
        sanitized_body = json.dumps(sanitized).encode("utf-8")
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
            suite = get_bao_agent_suite()
        except ServiceUnavailableError as error:
            raise ServiceUnavailableError("AI service is not configured") from error

        started = time.monotonic()
        try:
            response = await AGUIAdapter.dispatch_request(
                inner_request,
                agent=suite.orchestrator,
                deps=deps,
                usage_limits=ORCHESTRATOR_USAGE,
                timeout=budget.remaining(),
                manage_message_history="client",
            )
        except Exception as error:
            logger.exception(
                "bao_chat_failed run_id=%s error_class=%s elapsed=%.2f",
                run_id,
                type(error).__name__,
                time.monotonic() - started,
            )
            raise ServiceUnavailableError(
                "AI service is temporarily unavailable"
            ) from error

        logger.info(
            "bao_chat_dispatched run_id=%s admin=%s elapsed=%.2f",
            run_id,
            identity.id,
            time.monotonic() - started,
        )

        # Transfer ownership of every acquired resource to the stream lifecycle.
        response = _with_stream_lifecycle(response, deps, run_id, on_close=_close)
        stream_owns_lifecycle = True
        return response
    finally:
        if not stream_owns_lifecycle:
            _close()


def _bao_blocks(deps: BAODeps) -> list[dict[str, Any]]:
    """Verified blocks of the delegations that actually ran in this request.

    Navigation actions are produced by an orchestrator tool, not by a specialist
    delegation, so they are emitted from their own recorded results instead of
    disappearing together with the missing specialist activity row.
    """
    blocks: list[dict[str, Any]] = []
    for tool_name, agent in (
        ("delegate_to_search", "search"),
        ("delegate_to_analysis", "analysis"),
        ("delegate_to_editor", "editor"),
    ):
        recorded = deps.recall(agent, "last")
        if recorded is None:
            continue
        for block in blocks_from_tool_result(tool_name, recorded):
            blocks.append({**block, "block_id": f"{tool_name}_{len(blocks)}"})
    for navigation in deps.navigation_results():
        for block in blocks_from_tool_result("prepare_admin_navigation", navigation):
            blocks.append({**block, "block_id": f"navigation_{len(blocks)}"})
    if not deps.navigation_results():
        fallback = _reviews_fallback_block(deps)
        if fallback is not None:
            blocks.append({**fallback, "block_id": f"navigation_{len(blocks)}"})
    return blocks


def _reviews_fallback_block(deps: BAODeps) -> dict[str, Any] | None:
    """Actionable transition for a verified review result without a model button."""
    recorded = deps.recall("search", "last")
    if recorded is None:
        return None
    data = getattr(recorded, "data", None)
    review_set = data.reviews if isinstance(data, SearchResult) else None
    if not isinstance(review_set, ReviewSet):
        return None
    navigation = default_reviews_navigation(
        deps,
        review_set,
        dict(getattr(recorded, "applied_filters", {}) or {}),
    )
    if navigation is None:
        return None
    blocks = blocks_from_tool_result("prepare_admin_navigation", navigation)
    return blocks[0] if blocks else None


def _with_stream_lifecycle(
    response: Response, deps: BAODeps, run_id: str, *, on_close: Any
) -> Response:
    body_iterator = getattr(response, "body_iterator", None)
    if body_iterator is None:
        on_close()
        return response
    diagnostics = ModelCallDiagnostics(
        run_id=run_id,
        agent="orchestrator",
        domain=BAO_DOMAIN,
        stage="chat",
        budget=deps.budget,
    )

    async def streaming():
        token = set_model_call_context(diagnostics)
        try:
            try:
                async for chunk in body_iterator:
                    yield chunk
            except Exception as error:
                # Sanitized diagnostics: run id, agent, stage and the error class
                # only — never the message, the payload or a provider trace.
                logger.warning(
                    "bao_stream_failed run_id=%s agent=orchestrator stage=stream "
                    "error_class=%s counters=%s",
                    run_id,
                    type(error).__name__,
                    deps.budget.snapshot(),
                )
                raise
            blocks = _bao_blocks(deps)
            if blocks:
                event = CustomEvent(
                    type=EventType.CUSTOM,
                    name=CUSTOM_RESULT_EVENT,
                    value=bao_result_value(run_id, blocks),
                )
                yield _encoder.encode(event).encode("utf-8")
        finally:
            try:
                reset_model_call_context(token)
            finally:
                # Finalization of the run never depends on the context reset.
                on_close()
                logger.info(
                    "bao_chat_finished run_id=%s budget=%s",
                    run_id,
                    deps.budget.snapshot(),
                )

    response.body_iterator = streaming()
    response.background = BackgroundTask(on_close)
    return response


def _http_error(error: Exception) -> HTTPException:
    if isinstance(error, ProposalUnavailableError):
        return HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "proposal_unavailable"},
        )
    if isinstance(error, ProposalRevisionError):
        return HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "proposal_revision_mismatch"},
        )
    if isinstance(error, BAOForbiddenError):
        return HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail={"code": error.code}
        )
    return HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST, detail={"code": "invalid_request"}
    )


@router.post("/proposals/state", response_model=ProposalStateResponse)
def proposals_state(
    body: ProposalStateRequest,
    admin: AdminUserDep,
    session_factory: Annotated[SessionFactory, Depends(get_bao_session_factory)],
) -> ProposalStateResponse:
    try:
        return proposal_views(session_factory, _identity(admin), body.proposal_ids)
    except (ProposalUnavailableError, BAOForbiddenError) as error:
        raise _http_error(error) from error


@router.post(
    "/proposals/{proposal_id}/apply", response_model=ProposalTransitionResponse
)
def proposals_apply(
    proposal_id: str,
    body: ProposalTransitionRequest,
    admin: AdminUserDep,
    session_factory: Annotated[SessionFactory, Depends(get_bao_session_factory)],
) -> ProposalTransitionResponse:
    try:
        return apply_transition(
            session_factory,
            _identity(admin),
            proposal_id,
            body.transition_id,
            body.expected_revision,
        )
    except (
        ProposalUnavailableError,
        ProposalRevisionError,
        BAOForbiddenError,
    ) as error:
        raise _http_error(error) from error


@router.post("/proposals/{proposal_id}/undo", response_model=ProposalTransitionResponse)
def proposals_undo(
    proposal_id: str,
    body: ProposalTransitionRequest,
    admin: AdminUserDep,
    session_factory: Annotated[SessionFactory, Depends(get_bao_session_factory)],
) -> ProposalTransitionResponse:
    try:
        return undo_transition(
            session_factory,
            _identity(admin),
            proposal_id,
            body.transition_id,
            body.expected_revision,
        )
    except (
        ProposalUnavailableError,
        ProposalRevisionError,
        BAOForbiddenError,
    ) as error:
        raise _http_error(error) from error


@router.post(
    "/proposals/{proposal_id}/discard", response_model=ProposalTransitionResponse
)
def proposals_discard(
    proposal_id: str,
    body: ProposalDiscardRequest,
    admin: AdminUserDep,
    session_factory: Annotated[SessionFactory, Depends(get_bao_session_factory)],
) -> ProposalTransitionResponse:
    try:
        return discard_proposal(
            session_factory, _identity(admin), proposal_id, body.expected_revision
        )
    except (
        ProposalUnavailableError,
        ProposalRevisionError,
        BAOForbiddenError,
    ) as error:
        raise _http_error(error) from error


__all__ = ["ADMIN_AI_BINARY_CONTENT_TYPE", "router"]
