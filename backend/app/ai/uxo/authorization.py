"""Deterministic conversational context, reference resolution and authorization.

Natural-language model output never authorizes a destructive configuration
change. This module resolves contextual product references against verified
catalog records and derives the operation a customer message actually authorizes
(install a slot, build from scratch, explicit rollback, explicit removal, or a
read-only review). All builder tools and the pre-apply validation enforce the
result independently of the model.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import Decimal

from app.ai.uxo.schemas import (
    AuthorizedOperation,
    BuildChangeSet,
    BuildProposal,
    BuildSnapshot,
    ConversationContext,
    ProductReference,
    ResolvedReference,
    StructuredOperation,
)
from app.schemas.build import VALID_SLOTS, Slot

ALL_SLOTS: tuple[Slot, ...] = (
    "cpu",
    "mobo",
    "gpu",
    "ram",
    "storage",
    "psu",
    "case",
    "cooling",
)

# Category slug -> component slot (one item of the eight-slot configurator).
CATEGORY_SLOTS: dict[str, tuple[Slot, ...]] = {
    "cpu": ("cpu",),
    "mobo": ("mobo",),
    "motherboard": ("mobo",),
    "gpu": ("gpu",),
    "ram": ("ram",),
    "memory": ("ram",),
    "storage": ("storage",),
    "ssd": ("storage",),
    "hdd": ("storage",),
    "psu": ("psu",),
    "case": ("case",),
    "cooling": ("cooling",),
    "cooler": ("cooling",),
}

ROLLBACK_MARKERS = (
    "верни всё как было",
    "верни все как было",
    "верни как было",
    "отмени изменения",
    "откати",
    "rollback",
    "undo",
    "restore previous",
)
NEW_BUILD_MARKERS = (
    "собери",
    "подбери",
    "подобрать",
    "assemble",
    "configure",
    "new build",
    "с нуля",
    "новая сборка",
    "собери новый",
    "собери мне пк",
    "собери пк",
)
FULL_REPLACEMENT_MARKERS = (
    "с нуля",
    "полностью замени",
    "замени всё",
    "замени все",
    "replace all",
    "new build",
    "новая сборка",
)
MODIFY_MARKERS = (
    "засунь",
    "поставь",
    "установи",
    "добавь",
    "замени",
    "поменяй",
    "обнови",
    "апгрейд",
    "install",
    "put",
    "add",
    "insert",
    "replace",
    "swap",
    "upgrade",
)
REMOVE_MARKERS = (
    "удали",
    "убери",
    "сними",
    "remove",
    "delete",
    "uninstall",
)
REVIEW_MARKERS = (
    "проверь совместимость",
    "проверить совместимость",
    "проверь сборку",
    "проверь конфигурацию",
    "check compatibility",
    "check the build",
    "review build",
    "review my build",
    "что улучшить",
    "что заменить",
)
REFERENCE_MARKERS = (
    "его",
    "её",
    "ее",
    "этот",
    "эту",
    "это",
    "данный",
    "it",
    "this one",
    "that one",
    "him",
)
AFFIRMATION_MARKERS = (
    "давай",
    "беру",
    "выбираю",
    "хочу",
    "ок",
    "окей",
    "подходит",
    "согласен",
    "yes",
    "ok",
    "take",
    "choose",
)

QUESTION_MARKERS = (
    "?",
    " стоит ли",
    "стоит ли ",
    "что значит",
    "что означает",
    "объясни",
    "объясните",
    "как понять",
    "что такое",
    "what does",
    "what is ",
    "explain",
    "is it worth",
    "should i",
    "how to understand",
)
NEGATION_MARKERS = (
    "не удаляй",
    "не меняй",
    "не трогай",
    "ничего не меняй",
    "ничего не удаляй",
    "ничего не заменяй",
    "не заменяй",
    "не устанавливай",
    "не надо менять",
    "без изменений",
    "don't remove",
    "don't change",
    "do not remove",
    "do not change",
    "without changing",
    "leave it as is",
)
HYPOTHETICAL_MARKERS = (
    "если бы",
    "что если",
    "если заменить",
    "если поставить",
    "что будет если",
    "what if",
    "if i replace",
    "if i install",
    "hypothetically",
)
_QUOTED_RE = re.compile(r"«[^»]*»|\"[^\"]*\"|“[^”]*”|'[^']*'")
_REPLACE_RE = re.compile(
    r"(?:замени|заменить|поменяй|поменять|смени|сменить|replace|swap)\s+(.+?)\s+(?:на|with)\s+(.+)"
)
_INSTEAD_RE = re.compile(
    r"вместо\s+(.+?)\s+(?:поставь|поставьте|установи|установите|постав|put|install|use|поставить)\s*(.*)"
)
_MUTATION_VERBS = (
    "замени",
    "поменяй",
    "смени",
    "поставь",
    "установи",
    "добавь",
    "удали",
    "убери",
    "replace",
    "swap",
    "install",
    "put",
    "add",
    "remove",
    "delete",
)

ORDINALS: tuple[tuple[re.Pattern[str], int], ...] = (
    (re.compile(r"\b(перв|первый|первая|первое|1-?й|1-?ый)\b"), 0),
    (re.compile(r"\b(втор|второй|вторая|второе|второй вариант|2-?й|2-?ой)\b"), 1),
    (re.compile(r"\b(трет|третий|третья|третье|3-?й|3-?ий)\b"), 2),
)

_LATIN_TO_CYRILLIC: tuple[tuple[str, str], ...] = (
    ("shch", "щ"),
    ("sch", "щ"),
    ("sh", "ш"),
    ("ch", "ч"),
    ("zh", "ж"),
    ("kh", "х"),
    ("ts", "ц"),
    ("yu", "ю"),
    ("ya", "я"),
    ("yo", "ё"),
    ("a", "а"),
    ("b", "б"),
    ("c", "к"),
    ("d", "д"),
    ("e", "е"),
    ("f", "ф"),
    ("g", "г"),
    ("h", "х"),
    ("i", "и"),
    ("j", "дж"),
    ("k", "к"),
    ("l", "л"),
    ("m", "м"),
    ("n", "н"),
    ("o", "о"),
    ("p", "п"),
    ("q", "к"),
    ("r", "р"),
    ("s", "с"),
    ("t", "т"),
    ("u", "у"),
    ("v", "в"),
    ("w", "в"),
    ("x", "кс"),
    ("y", "и"),
    ("z", "з"),
)

_TOKEN_RE = re.compile(r"[a-zа-я0-9]+", re.IGNORECASE)


def normalize_text(value: str) -> str:
    """Lowercase, yo-normalized text with collapsed whitespace."""
    return re.sub(
        r"\s+", " ", value.replace("Ё", "Е").replace("ё", "е").lower()
    ).strip()


def transliterate(value: str) -> str:
    """Best-effort Latin -> Cyrillic transliteration for brand matching."""
    result: list[str] = []
    index = 0
    lowered = value.lower()
    while index < len(lowered):
        for latin, cyrillic in _LATIN_TO_CYRILLIC:
            if lowered.startswith(latin, index):
                result.append(cyrillic)
                index += len(latin)
                break
        else:
            result.append(lowered[index])
            index += 1
    return "".join(result)


def _tokens(value: str) -> list[str]:
    return [
        token for token in _TOKEN_RE.findall(normalize_text(value)) if len(token) >= 2
    ]


def _stems(value: str) -> list[str]:
    return [token[:5] for token in _tokens(value) if len(token) >= 3]


def _has_marker(text: str, markers: tuple[str, ...]) -> bool:
    return any(marker in text for marker in markers)


def slot_for_category(category_slug: str | None) -> Slot | None:
    if not category_slug:
        return None
    slots = CATEGORY_SLOTS.get(category_slug.strip().lower())
    return slots[0] if slots else None


def slot_for_product(product: ProductReference) -> Slot | None:
    return slot_for_category(product.category_slug)


def _candidate_aliases(product: ProductReference) -> set[str]:
    """Searchable stems for one verified product (name, brand, slug, specs)."""
    parts: list[str] = [product.name, product.manufacturer_name or "", product.slug]
    aliases: set[str] = set()
    for part in parts:
        for token in _tokens(part):
            aliases.add(token)
            if len(token) >= 3:
                aliases.add(token[:5])
            if re.search(r"[a-z]", token):
                cyrillic = transliterate(token)
                aliases.add(cyrillic)
                if len(cyrillic) >= 3:
                    aliases.add(cyrillic[:5])
    # Keep only meaningful stems (skip generic words).
    generic = {"pro", "black", "plus", "the", "and", "gb", "tb"}
    return {alias for alias in aliases if len(alias) >= 3 and alias not in generic}


def _product_match_score(product: ProductReference, message: str) -> int:
    text = normalize_text(message)
    tokens = _tokens(message)
    if not tokens:
        return 0
    aliases = _candidate_aliases(product)
    score = 0
    for token in tokens:
        if len(token) < 3:
            continue
        if token in aliases:
            score += 3
            continue
        if any(
            alias.startswith(token) or token.startswith(alias)
            for alias in aliases
            if len(alias) >= 4
        ):
            score += 2
            continue
        if any(
            alias in token or token in alias for alias in aliases if len(alias) >= 4
        ):
            score += 1
    for alias in aliases:
        if len(alias) >= 5 and alias in text:
            score += 1
    return score


def _ordinal_index(message: str) -> int | None:
    text = normalize_text(message)
    for pattern, index in ORDINALS:
        if pattern.search(text):
            return index
    return None


def _resolve_direct(
    message: str,
    candidates: list[ProductReference],
) -> ResolvedReference:
    """Ordinal or explicit name/brand/model match against verified candidates."""
    if not candidates:
        return ResolvedReference(status="none")
    ordinal = _ordinal_index(message)
    if ordinal is not None:
        if 0 <= ordinal < len(candidates):
            chosen = candidates[ordinal]
            return ResolvedReference(
                status="resolved",
                product_id=chosen.product_id,
                slot=slot_for_product(chosen),
                candidates=[chosen.product_id],
                product_name=chosen.name,
            )
        return ResolvedReference(
            status="ambiguous",
            candidates=[item.product_id for item in candidates][:6],
        )
    scored = [(item, _product_match_score(item, message)) for item in candidates]
    best = max((score for _, score in scored), default=0)
    if best <= 0:
        return ResolvedReference(status="none")
    winners = [item for item, score in scored if score == best]
    if len(winners) == 1:
        chosen = winners[0]
        return ResolvedReference(
            status="resolved",
            product_id=chosen.product_id,
            slot=slot_for_product(chosen),
            candidates=[chosen.product_id],
            product_name=chosen.name,
        )
    return ResolvedReference(
        status="ambiguous",
        candidates=[item.product_id for item in winners][:6],
    )


def _is_reference_only(message: str) -> bool:
    text = normalize_text(message)
    return _has_marker(text, REFERENCE_MARKERS) or _has_marker(
        text, AFFIRMATION_MARKERS
    )


def resolve_selected_from_history(
    history: list[dict[str, str]],
    candidates: list[ProductReference],
) -> int | None:
    """Last candidate explicitly named by the customer in bounded history."""
    if not candidates:
        return None
    selected: int | None = None
    for entry in history:
        if entry.get("role") != "user":
            continue
        content = entry.get("content") or ""
        direct = _resolve_direct(content, candidates)
        if direct.status == "resolved" and direct.product_id is not None:
            selected = direct.product_id
    return selected


def resolve_reference(
    message: str,
    candidates: list[ProductReference],
    *,
    conversation: ConversationContext | None = None,
    history: list[dict[str, str]] | None = None,
    draft_snapshot: BuildSnapshot | None = None,
) -> ResolvedReference:
    """Resolve a contextual product reference to a verified catalog product."""
    direct = _resolve_direct(message, candidates)
    if direct.status in ("resolved", "ambiguous"):
        if direct.status == "resolved" and direct.product_id is not None:
            # A reference to the product already installed in the draft is still
            # resolved; the caller decides whether it is an unchanged outcome.
            return direct
        return direct

    # Pronoun / short affirmation: use the previously selected candidate or the
    # single offered one. Multiple equally valid candidates require clarification.
    selected_id: int | None = None
    if conversation is not None and conversation.selected_product_id is not None:
        selected_id = conversation.selected_product_id
    if selected_id is None:
        selected_id = resolve_selected_from_history(history or [], candidates)
    if selected_id is None and len(candidates) == 1:
        selected_id = candidates[0].product_id
    selected = next(
        (item for item in candidates if item.product_id == selected_id), None
    )
    if selected is not None and _is_reference_only(message):
        return ResolvedReference(
            status="resolved",
            product_id=selected.product_id,
            slot=slot_for_product(selected),
            candidates=[selected.product_id],
            product_name=selected.name,
        )
    if (
        len(candidates) > 1
        and _is_reference_only(message)
        and not _has_marker(normalize_text(message), REMOVE_MARKERS)
    ):
        return ResolvedReference(
            status="ambiguous",
            candidates=[item.product_id for item in candidates][:6],
        )

    # The draft itself can anchor an ellipsis ("поставь в сборку" of a slot that
    # has a pending offered candidate). Nothing is inferred from an empty context.
    if draft_snapshot is not None and selected is None:
        installed_ids = {
            pid for pid in draft_snapshot.slots.as_dict().values() if pid is not None
        }
        matching_offered = [
            item for item in candidates if item.product_id in installed_ids
        ]
        if len(matching_offered) == 1 and _is_reference_only(message):
            chosen = matching_offered[0]
            return ResolvedReference(
                status="resolved",
                product_id=chosen.product_id,
                slot=slot_for_product(chosen),
                candidates=[chosen.product_id],
                product_name=chosen.name,
            )
    return ResolvedReference(status="none")


def strip_quoted(text: str) -> tuple[str, bool]:
    """Remove quoted examples; returns (text_without_quotes, had_quotes)."""
    cleaned = _QUOTED_RE.sub(" ", text)
    return cleaned, cleaned != text


def _is_question(text: str) -> bool:
    return _has_marker(text, QUESTION_MARKERS)


def _is_negated(text: str) -> bool:
    return _has_marker(text, NEGATION_MARKERS)


def _is_hypothetical(text: str) -> bool:
    return _has_marker(text, HYPOTHETICAL_MARKERS)


def _match_product_in_text(
    value: str, pool: list[ProductReference]
) -> tuple[ProductReference | None, list[int]]:
    """Match one side of an operation against verified products (never guesses)."""
    if not pool or not value.strip():
        return None, []
    tokens = _tokens(value)

    def side_score(item: ProductReference) -> int:
        score = _product_match_score(item, value)
        haystack = set(
            _tokens(f"{item.name} {item.manufacturer_name or ''} {item.slug}")
        )
        for token in tokens:
            if len(token) >= 2 and token in haystack:
                score += 3
        return score

    scored = [(item, side_score(item)) for item in pool]
    best = max((score for _, score in scored), default=0)
    if best <= 0:
        return None, []
    winners = [item for item, score in scored if score == best]
    if len(winners) == 1:
        return winners[0], [winners[0].product_id]
    return None, [item.product_id for item in winners][:6]


def interpret_operation(
    message: str,
    *,
    locale: str,
    conversation: ConversationContext | None,
    resolved: ResolvedReference,
    parsed_category_slug: str | None,
    draft_snapshot: BuildSnapshot | None,
    candidates: list[ProductReference] | None = None,
    draft_products: list[ProductReference] | None = None,
) -> tuple[Authorization, StructuredOperation]:
    """Structured semantic interpretation of the requested operation.

    Questions, negated commands, quoted examples and hypothetical operations
    never authorize mutations. Explicit replace patterns distinguish the source
    product (what is being replaced) from the target product (what replaces it)
    against verified offered/draft catalog products. Ambiguity produces one
    concise clarification question instead of a guess.
    """
    original = normalize_text(message)
    unquoted, had_quotes = strip_quoted(original)
    question = _is_question(unquoted)
    negated = _is_negated(unquoted)
    hypothetical = _is_hypothetical(unquoted)
    pool: list[ProductReference] = []
    seen_ids: set[int] = set()
    for product in list(candidates or []) + list(draft_products or []):
        if product.product_id not in seen_ids:
            seen_ids.add(product.product_id)
            pool.append(product)
    offered = [item.product_id for item in (candidates or [])][:6]
    parsed_slot = slot_for_category(parsed_category_slug)

    def directive(**updates: object) -> StructuredOperation:
        base: dict[str, object] = {
            "offered_candidates": offered,
            "quoted": had_quotes,
            "negated": negated,
            "hypothetical": hypothetical,
            "question": question,
        }
        base.update(updates)
        return StructuredOperation(**base)  # type: ignore[arg-type]

    # Non-authorizing utterances: questions, negations, hypotheticals, or text
    # whose only operation wording sits inside quotes.
    if question or negated or hypothetical:
        reason = (
            "clarify"
            if hypothetical and any(verb in unquoted for verb in _MUTATION_VERBS)
            else None
        )
        return (
            Authorization(
                operation="review"
                if _has_marker(unquoted, REVIEW_MARKERS)
                else "general",
                clarification=None,
            ),
            directive(
                intent="review" if _has_marker(unquoted, REVIEW_MARKERS) else "general",
                action="none",
                authorization_effect="none" if reason is None else "clarification",
            ),
        )

    # Explicit replace patterns: source vs target must be distinguishable.
    replace_match = _REPLACE_RE.search(unquoted) or _INSTEAD_RE.search(unquoted)
    if replace_match is not None:
        source_text = replace_match.group(1).strip()
        target_text = (replace_match.group(2) or unquoted).strip()
        source, _ = _match_product_in_text(source_text, pool)
        target, _ = _match_product_in_text(target_text, pool)
        slot = None
        if source is not None:
            slot = slot_for_product(source)
        if slot is None and target is not None:
            slot = slot_for_product(target)
        if slot is None:
            slot = parsed_slot
        ambiguous = source is None or target is None
        if (
            source is not None
            and target is not None
            and source.product_id == target.product_id
        ):
            ambiguous = True
        if (
            not ambiguous
            and slot is not None
            and target is not None
            and slot_for_product(target) not in (None, slot)
        ):
            ambiguous = True
        if ambiguous:
            clarification = _clarification_text(locale)
            return (
                Authorization(operation="general", clarification=clarification),
                directive(
                    intent="general",
                    action="replace",
                    slot=slot,
                    source_product_id=source.product_id if source else None,
                    target_product_id=target.product_id if target else None,
                    ambiguity=True,
                    clarification_required=clarification,
                    authorization_effect="clarification",
                ),
            )
        assert source is not None and target is not None and slot is not None
        return (
            Authorization(
                operation="modify_slots",
                allowed_slots=(slot,),
                removal_allowed=False,
            ),
            directive(
                intent="modify_slots",
                action="replace",
                slot=slot,
                source_product_id=source.product_id,
                target_product_id=target.product_id,
                authorization_effect="authorized",
            ),
        )

    auth = authorize_request(
        message,
        locale=locale,
        conversation=conversation,
        resolved=resolved,
        parsed_category_slug=parsed_category_slug,
        draft_snapshot=draft_snapshot,
    )
    action = "none"
    slot = None
    target_id = None
    if auth.operation == "rollback":
        action = "rollback"
    elif auth.operation == "new_build":
        action = "build"
    elif auth.operation == "modify_slots":
        slot = auth.allowed_slots[0] if auth.allowed_slots else None
        action = "remove" if auth.removal_allowed else "replace"
        if resolved.status == "resolved" and resolved.product_id is not None:
            target_id = resolved.product_id
    return (
        auth,
        directive(
            intent=auth.operation,
            action=action,
            slot=slot
            or (resolved.slot if resolved.status == "resolved" else parsed_slot),
            target_product_id=target_id,
            explicit_removal=auth.removal_allowed,
            explicit_rollback=auth.explicit_rollback,
            ambiguity=resolved.status == "ambiguous",
            clarification_required=auth.clarification,
            authorization_effect=(
                "clarification"
                if auth.clarification
                else "authorized"
                if auth.mutations_allowed
                else "none"
            ),
        ),
    )


@dataclass(frozen=True)
class Authorization:
    """Deterministic authority of one request; the model cannot widen it."""

    operation: AuthorizedOperation
    allowed_slots: tuple[Slot, ...] = ()
    removal_allowed: bool = False
    explicit_rollback: bool = False
    clarification: str | None = None

    @property
    def mutations_allowed(self) -> bool:
        return self.operation in ("new_build", "modify_slots", "rollback")

    def slot_allowed(self, slot: str) -> bool:
        if self.operation in ("new_build", "rollback"):
            return True
        if self.operation == "modify_slots":
            return slot in self.allowed_slots
        return False


def _clarification_text(locale: str, candidates: list[int] | None = None) -> str:
    if locale == "en":
        return "Please clarify which exact product option you mean before I change the build."
    return (
        "Уточните, пожалуйста, какой именно вариант товара имеется в виду, "
        "прежде чем менять сборку."
    )


def authorize_request(
    message: str,
    *,
    locale: str,
    conversation: ConversationContext | None,
    resolved: ResolvedReference,
    parsed_category_slug: str | None,
    draft_snapshot: BuildSnapshot | None,
) -> Authorization:
    """Derive the authorized operation from the customer's own words + context."""
    text = normalize_text(message)
    unquoted, _ = strip_quoted(text)
    # Questions, negations, hypotheticals and quoted examples never authorize a
    # mutation (for example: «Объясни, что означает команда верни как было»).
    if _is_question(unquoted) or _is_negated(unquoted) or _is_hypothetical(unquoted):
        if _has_marker(unquoted, REVIEW_MARKERS):
            return Authorization(operation="review")
        return Authorization(operation="general")
    text = unquoted
    parsed_slot = slot_for_category(parsed_category_slug)

    if _has_marker(text, ROLLBACK_MARKERS):
        return Authorization(
            operation="rollback", explicit_rollback=True, removal_allowed=True
        )

    has_remove = _has_marker(text, REMOVE_MARKERS)
    has_modify = _has_marker(text, MODIFY_MARKERS)
    has_review = _has_marker(text, REVIEW_MARKERS)
    has_new_build = _has_marker(text, NEW_BUILD_MARKERS)
    full_replacement = _has_marker(text, FULL_REPLACEMENT_MARKERS)

    populated = bool(
        draft_snapshot is not None
        and any(pid is not None for pid in draft_snapshot.slots.as_dict().values())
    )

    if resolved.status == "ambiguous" and (has_modify or has_remove or has_new_build):
        return Authorization(
            operation="general",
            clarification=_clarification_text(locale, resolved.candidates),
        )

    slot: Slot | None = resolved.slot if resolved.status == "resolved" else None
    if slot is None:
        slot = parsed_slot

    # Removing a component requires an explicit removal command for one slot.
    if has_remove and not has_new_build:
        if slot is not None:
            return Authorization(
                operation="modify_slots",
                allowed_slots=(slot,),
                removal_allowed=True,
            )
        return Authorization(
            operation="general",
            clarification=_clarification_text(locale),
        )

    # An install/replace command is always scoped to the referenced slot; the
    # word "сборка" alone never widens it into a new build.
    if has_modify and not has_new_build:
        if slot is not None:
            return Authorization(
                operation="modify_slots",
                allowed_slots=(slot,),
                removal_allowed=False,
            )
        # A modification verb without a resolvable slot: ask one concise question.
        return Authorization(
            operation="general",
            clarification=_clarification_text(locale),
        )

    if has_new_build:
        # Explicit creation intent. A populated draft is only fully replaced when
        # the customer explicitly asked for a new build from scratch; otherwise
        # existing selections are preserved unless the request names one slot.
        if not populated:
            return Authorization(
                operation="new_build",
                allowed_slots=ALL_SLOTS,
                removal_allowed=False,
            )
        if full_replacement:
            return Authorization(
                operation="new_build",
                allowed_slots=ALL_SLOTS,
                removal_allowed=False,
            )
        if slot is not None:
            return Authorization(
                operation="modify_slots",
                allowed_slots=(slot,),
                removal_allowed=False,
            )
        # Generic "собери" with a populated draft without a full-replacement
        # phrase is a new configuration proposal that must not silently remove
        # existing parts; replacements require explicit confirmation.
        return Authorization(
            operation="new_build",
            allowed_slots=ALL_SLOTS,
            removal_allowed=False,
        )

    if has_review:
        return Authorization(operation="review")

    # A bare reference/choice ("давай самсунговский") selects a candidate without
    # mutating the build; the next imperative turn performs the change.
    if resolved.status == "resolved":
        return Authorization(operation="general")
    return Authorization(operation="general")


def affected_slots(
    before: dict[str, int | None], after: dict[str, int | None]
) -> list[Slot]:
    changed: list[Slot] = []
    for slot in VALID_SLOTS:
        if before.get(slot) != after.get(slot):
            changed.append(slot)  # type: ignore[arg-type]
    return changed


def removal_slots(
    before: dict[str, int | None], after: dict[str, int | None]
) -> list[Slot]:
    removed: list[Slot] = []
    for slot in VALID_SLOTS:
        if before.get(slot) is not None and after.get(slot) is None:
            removed.append(slot)  # type: ignore[arg-type]
    return removed


def authorization_violations(
    before: dict[str, int | None],
    after: dict[str, int | None],
    auth: Authorization,
) -> list[str]:
    """Reason codes for a change that exceeds the authorized operation."""
    violations: list[str] = []
    changed = affected_slots(before, after)
    if changed and not auth.mutations_allowed:
        violations.append("unauthorized_operation")
    for slot in changed:
        if not auth.slot_allowed(slot):
            violations.append(f"unexpected_slot:{slot}")
    for slot in removal_slots(before, after):
        if not auth.removal_allowed:
            violations.append(f"unauthorized_removal:{slot}")
    return violations


def proposal_violations(
    proposal: BuildProposal,
    before: BuildSnapshot,
    auth: Authorization,
) -> list[str]:
    """Validate one full proposal against the deterministic authorization."""
    violations: list[str] = []
    before_map = before.slots.as_dict()
    after_map: dict[str, int | None] = dict(before_map)
    seen: set[str] = set()
    for item in proposal.items:
        if item.slot in seen:
            violations.append(f"duplicate_slot:{item.slot}")
            continue
        seen.add(item.slot)
        # A partial proposal preserves every slot it does not mention.
        after_map[str(item.slot)] = item.product_id
        if item.product_id is not None and item.product is None:
            violations.append(f"unverified_product:{item.slot}")
    if affected_slots(before_map, after_map) == []:
        violations.append("no_changes")
    violations.extend(authorization_violations(before_map, after_map, auth))
    return violations


def changeset_violations(
    changeset: BuildChangeSet,
    before: BuildSnapshot,
    auth: Authorization,
) -> list[str]:
    """Validate one change set against the deterministic authorization."""
    violations: list[str] = []
    before_map = before.slots.as_dict()
    after_map: dict[str, int | None] = dict(before_map)
    for change in changeset.changes:
        slot = str(change.slot)
        if before_map.get(slot) != change.old_product_id:
            violations.append(f"stale_change:{slot}")
        if change.operation == "remove":
            if change.new_product_id is not None:
                violations.append(f"malformed_change:{slot}")
            after_map[slot] = None
        elif change.operation == "add":
            if before_map.get(slot) is not None or change.new_product_id is None:
                violations.append(f"malformed_change:{slot}")
            after_map[slot] = change.new_product_id
        else:
            if change.new_product_id is None:
                violations.append(f"malformed_change:{slot}")
            after_map[slot] = change.new_product_id
    if not changeset.changes:
        violations.append("no_changes")
    violations.extend(authorization_violations(before_map, after_map, auth))
    return violations


def format_rub(amount: Decimal, locale: str = "ru") -> str:
    """Deterministic localized money formatting for server-owned sentences."""
    rounded = amount.quantize(Decimal(1))
    value = int(rounded)
    if locale == "en":
        return f"{value:,} RUB".replace(",", " ")
    grouped = f"{value:,}".replace(",", " ")
    return f"{grouped} ₽"


def unchanged_message(
    product_name: str | None,
    total_rub: Decimal | None,
    locale: str = "ru",
) -> str:
    """Dedicated unchanged outcome sentence with the authoritative total."""
    total_text = format_rub(total_rub, locale) if total_rub is not None else None
    name = (product_name or "").strip()
    if locale == "en":
        if name and total_text:
            return (
                f"{name} is already installed in your build. No changes are needed. "
                f"The current build total is {total_text}."
            )
        if total_text:
            return (
                "The selected configuration is already in your build. No changes are "
                f"needed. The current build total is {total_text}."
            )
        return "The selected configuration is already in your build. No changes are needed."
    if name and total_text:
        return (
            f"{name} уже установлен в твоей сборке. Менять ничего не нужно. "
            f"Текущая стоимость сборки — {total_text}."
        )
    if total_text:
        return (
            "Выбранная конфигурация уже собрана в твоей сборке. Менять ничего не нужно. "
            f"Текущая стоимость сборки — {total_text}."
        )
    return "Выбранная конфигурация уже собрана в твоей сборке. Менять ничего не нужно."


def localized_tool_error(locale: str, ru: str, en: str) -> str:
    return en if locale == "en" else ru
