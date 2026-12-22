"""Deterministic parsing of natural-language customer requirements (RU/EN).

The parser extracts hard constraints (budget, minimum capacity, maximum noise,
excluded manufacturers) separately from soft preferences (quiet, workload,
resolution, preferred manufacturers) and never invents values that are absent
from the text. Units are normalized explicitly and category-aware:

* money: ``50 000 рублей``, ``70 тысяч`` -> RUB Decimal;
* capacity: ``32 ГБ`` / ``2 ТБ`` -> GB Decimal (1 TB = 1024 GB);
* noise: ``25 дБА`` / ``30 dB`` -> dBA Decimal.

Used by catalog ranking, candidate filtering and the Builder configuration
engine so a natural-language request is evaluated on real stored characteristics
instead of literal token coincidence.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

_SPACE = re.compile(r"[\s\u00a0\u202f]+")
# A number with optional space-grouped thousands and an optional decimal part:
# "150 000", "150,000", "149 999,99", "150.5".
_NUMBER = r"(\d+(?:[\s\u00a0\u202f]\d{3})*(?:[.,]\d+)?)"
_CURRENCY = r"(?:руб\w*|₽|rub|р\.?)"
_BUDGET_CONNECTOR = (
    r"(?:\s+(?:ограничен\w*|составляет|это|около|примерно|приблизительно|"
    r"ориентировочно|порядка))?"
)
_BUDGET_WORDS = (
    r"(?:до|не\s+дороже|не\s+более|не\s+больше|не\s+выше|не\s+превышает|"
    r"бюджет\w*" + _BUDGET_CONNECTOR + r"|в\s+пределах|за|максимум|макс\.?|"
    r"under|up\s+to|no\s+more\s+than|not\s+more\s+than|below|at\s+most|"
    r"max(?:imum)?|budget|within|limited\s+to)"
)
_UNIT_NOT_MONEY = r"(?:гб|gb|тб|tb|мгц|mhz|ггц|ghz|дб|дба|db|dba|вт|w|мм|mm|см|cm|шт)"

_BUDGET_WITH_WORD = re.compile(
    rf"{_BUDGET_WORDS}\s*(?:это\s+)?{_NUMBER}\s*(тыс\w*|тысяч\w*|k|к)?\s*{_CURRENCY}?",
    re.IGNORECASE,
)
_BUDGET_WITH_CURRENCY = re.compile(
    rf"{_NUMBER}\s*(тыс\w*|тысяч\w*|k|к)?\s*{_CURRENCY}", re.IGNORECASE
)
_TRAILING_UNIT = re.compile(rf"^\s*{_UNIT_NOT_MONEY}", re.IGNORECASE)
# A genuinely approximate preference ("около 150 000", "around 150,000") is not
# a hard maximum. Explicit maximum wording always wins over these words.
_APPROX_MARKER = re.compile(
    r"(?:около|примерно|приблизительно|ориентировочно|порядка|~|≈|around|about|"
    r"approximately|roughly)",
    re.IGNORECASE,
)
_STRONG_HARD_MARKER = re.compile(
    r"(?:до|не\s+дороже|не\s+более|не\s+больше|не\s+выше|не\s+превышает|"
    r"максимум|макс\.?|в\s+пределах|ограничен\w*|up\s+to|no\s+more\s+than|"
    r"not\s+more\s+than|under|below|at\s+most|max(?:imum)?|within|limited\s+to|"
    r"бюджет\w*)\s*(?:это\s+)?$",
    re.IGNORECASE,
)
_CLAUSE_BREAK = re.compile(r"[.;!?\n]")

_CAPACITY = re.compile(
    r"(?:от|не\s+менее|минимум|at\s+least|min(?:imum)?)\s*"
    + _NUMBER
    + r"\s*(гб|gb|тб|tb)\b",
    re.IGNORECASE,
)
_NOISE_LIMIT = re.compile(
    r"(?:максимум|до|не\s+более|не\s+громче|тише|at\s+most|max(?:imum)?|under|below)"
    r"\s*(\d+(?:[.,]\d+)?)\s*(дба|дб|dba|db)\b",
    re.IGNORECASE,
)
_NOISE_ANY = re.compile(r"(\d+(?:[.,]\d+)?)\s*(дба|дб|dba|db)\b", re.IGNORECASE)

_QUIET = re.compile(
    r"(тих\w*|бесшум\w*|малошум\w*|quiet\w*|silent\w*|low[- ]noise)", re.IGNORECASE
)

_WORKLOADS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "video",
        re.compile(
            r"(видеомонтаж\w*|монтаж\w*\s+видео|video\s*edit\w*|рендер\w*\s+видео)",
            re.IGNORECASE,
        ),
    ),
    (
        "graphics",
        re.compile(r"(график\w*|3d|дизайн\w*|graphics|render(?:ing)?)", re.IGNORECASE),
    ),
    (
        "development",
        re.compile(
            r"(разработ\w*|программ\w*|development|programming|coding|dev)",
            re.IGNORECASE,
        ),
    ),
    (
        "gaming",
        re.compile(r"(игров\w*|для\s+игр|gaming|gamer|игр\b)", re.IGNORECASE),
    ),
    (
        "office",
        re.compile(r"(офис\w*|office|документ\w*|productivity|учеб\w*)", re.IGNORECASE),
    ),
    (
        "work",
        re.compile(r"(для\s+работы|работ\w*|work\b|workstation)", re.IGNORECASE),
    ),
)
_RESOLUTION: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("4k", re.compile(r"(4k|2160p|uhd)", re.IGNORECASE)),
    ("1440p", re.compile(r"(1440p|2k|qhd|wqhd)", re.IGNORECASE)),
    ("1080p", re.compile(r"(1080p|full\s*hd|fhd)", re.IGNORECASE)),
)
_CATEGORY: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("gpu", re.compile(r"(видеокарт\w*|gpu|графическ\w+\s+карт\w*)", re.IGNORECASE)),
    ("cpu", re.compile(r"(процессор\w*|\bcpu\b)", re.IGNORECASE)),
    (
        "mobo",
        re.compile(r"(материнск\w+\s+плат\w*|motherboard|\bmobo\b)", re.IGNORECASE),
    ),
    (
        "ram",
        re.compile(r"(оперативн\w+\s+памят\w*|\bозу\b|\bram\b|memory)", re.IGNORECASE),
    ),
    (
        "storage",
        re.compile(
            r"(накопител\w*|\bssd\b|\bnvme\b|\bhdd\b|ж[её]стк\w+\s+диск\w*)",
            re.IGNORECASE,
        ),
    ),
    ("psu", re.compile(r"(блок\w*\s+питани\w*|\bpsu\b|power\s+supply)", re.IGNORECASE)),
    ("cooling", re.compile(r"(охлажд\w*|кулер\w*|cooler|cooling)", re.IGNORECASE)),
    ("case", re.compile(r"(корпус\w*|\bcase\b)", re.IGNORECASE)),
)
_EXCLUDED = re.compile(
    r"(?:кроме|не\s+рассматрива\w*|исключ\w*|exclude\w*|except|без)\s+([a-zа-я0-9][a-zа-я0-9 .+-]{1,40})",
    re.IGNORECASE,
)


def _to_decimal(raw: str) -> Decimal | None:
    cleaned = _SPACE.sub("", raw).replace(",", ".")
    try:
        return Decimal(cleaned)
    except InvalidOperation, ValueError:
        return None


def _number(raw: str) -> Decimal | None:
    """Parse grouped numbers in RU and EN styles.

    ``50 000`` / ``150,000`` (thousands) and ``149 999,99`` / ``149999.99``
    (decimal) are distinguished explicitly instead of treating a comma as a
    decimal point when it groups thousands.
    """
    compact = _SPACE.sub("", raw)
    if not compact:
        return None
    # Comma-grouped thousands: 150,000 / 1,250,000
    if re.fullmatch(r"\d{1,3}(?:,\d{3})+", compact):
        compact = compact.replace(",", "")
    # Dot-grouped thousands: 150.000 (only when no decimal part follows)
    elif re.fullmatch(r"\d{1,3}(?:\.\d{3})+", compact):
        compact = compact.replace(".", "")
    elif re.fullmatch(r"\d+[.,]\d{1,2}", compact):
        compact = compact.replace(",", ".")
    else:
        compact = compact.replace(",", ".")
    try:
        return Decimal(compact)
    except InvalidOperation, ValueError:
        return None


def _clause_prefix(text: str, start: int) -> str:
    """Text of the same clause before a matched budget amount (max 24 chars)."""
    window = text[max(0, start - 24) : start]
    breaks = list(_CLAUSE_BREAK.finditer(window))
    if breaks:
        window = window[breaks[-1].end() :]
    return window


def _is_hard_budget(text: str, start: int) -> bool:
    """Hard maximum wording wins; an approximate preference is not enforced."""
    prefix = _clause_prefix(text, start)
    if _STRONG_HARD_MARKER.search(prefix):
        return True
    return not _APPROX_MARKER.search(prefix)


def _budget(text: str) -> tuple[Decimal | None, Decimal | None]:
    """Return (hard max budget, soft minimum budget) in RUB."""
    max_budget: Decimal | None = None
    min_budget: Decimal | None = None
    for match in _BUDGET_WITH_WORD.finditer(text):
        value = _number(match.group(1))
        if value is None:
            continue
        tail = text[match.end() : match.end() + 8]
        if _TRAILING_UNIT.match(tail) and not match.group(2):
            continue
        multiplier = (match.group(2) or "").lower()
        if multiplier:
            value *= Decimal(1000)
        if value <= 0:
            continue
        matched = text[match.start() : match.end()]
        prefix = _clause_prefix(text, match.start())
        # "бюджет около 150 000" stays an approximate preference unless an
        # explicit maximum wording is present next to the amount.
        if _APPROX_MARKER.search(matched) and not _STRONG_HARD_MARKER.search(prefix):
            continue
        if not _is_hard_budget(text, match.start()):
            continue
        max_budget = value if max_budget is None else min(max_budget, value)
    if max_budget is None:
        for match in _BUDGET_WITH_CURRENCY.finditer(text):
            value = _number(match.group(1))
            if value is None:
                continue
            multiplier = (match.group(2) or "").lower()
            if multiplier:
                value *= Decimal(1000)
            if value <= 0:
                continue
            if not _is_hard_budget(text, match.start()):
                continue
            max_budget = value if max_budget is None else min(max_budget, value)
    return max_budget, min_budget


def _capacity_gb(text: str) -> Decimal | None:
    match = _CAPACITY.search(text)
    if not match:
        return None
    value = _number(match.group(1))
    if value is None:
        return None
    unit = match.group(2).lower()
    return value * Decimal(1024) if unit in ("тб", "tb") else value


def _noise_dba(text: str) -> Decimal | None:
    match = _NOISE_LIMIT.search(text)
    if match:
        return _to_decimal(match.group(1))
    if _QUIET.search(text):
        match = _NOISE_ANY.search(text)
        if match:
            return _to_decimal(match.group(1))
    return None


def _first_match(
    text: str, table: tuple[tuple[str, re.Pattern[str]], ...]
) -> str | None:
    for name, pattern in table:
        if pattern.search(text):
            return name
    return None


@dataclass(frozen=True)
class ParsedRequirements:
    """Hard constraints and soft preferences extracted from customer text."""

    text: str
    max_budget_rub: Decimal | None = None
    min_budget_rub: Decimal | None = None
    min_capacity_gb: Decimal | None = None
    max_noise_dba: Decimal | None = None
    quiet: bool = False
    workload: str | None = None
    resolution: str | None = None
    category_slug: str | None = None
    excluded_manufacturers: tuple[str, ...] = ()

    @property
    def has_hard_constraints(self) -> bool:
        return any(
            (
                self.max_budget_rub is not None,
                self.min_capacity_gb is not None,
                self.max_noise_dba is not None,
            )
        )


def parse_requirements(text: str | None) -> ParsedRequirements:
    normalized = _SPACE.sub(" ", text or "").strip()
    if not normalized:
        return ParsedRequirements(text="")
    search_text = normalized.replace("ё", "е").replace("Ё", "Е")
    max_budget, min_budget = _budget(search_text)
    excluded: list[str] = []
    for match in _EXCLUDED.finditer(search_text):
        candidate = match.group(1).strip(" .,-").lower()
        if candidate and len(candidate) >= 2 and candidate not in excluded:
            excluded.append(candidate[:40])
    return ParsedRequirements(
        text=normalized,
        max_budget_rub=max_budget,
        min_budget_rub=min_budget,
        min_capacity_gb=_capacity_gb(search_text),
        max_noise_dba=_noise_dba(search_text),
        quiet=bool(_QUIET.search(search_text)),
        workload=_first_match(search_text, _WORKLOADS),
        resolution=_first_match(search_text, _RESOLUTION),
        category_slug=_first_match(search_text, _CATEGORY),
        excluded_manufacturers=tuple(excluded[:4]),
    )


def noise_dba_from_values(values: list[str] | tuple[str, ...]) -> Decimal | None:
    """Lowest stored noise level (dBA) found in product name/short specs.

    Only stored catalog text is inspected; ``None`` means the data is unknown and
    is never imputed from marketing copy.
    """
    levels: list[Decimal] = []
    for value in values:
        for match in _NOISE_ANY.finditer(value or ""):
            parsed = _to_decimal(match.group(1))
            if parsed is not None and Decimal(0) < parsed <= Decimal(80):
                levels.append(parsed)
    return min(levels) if levels else None


def capacity_gb_from_values(values: list[str] | tuple[str, ...]) -> Decimal | None:
    """Largest stored capacity (GB/TB normalized to GB) in product text."""
    capacities: list[Decimal] = []
    pattern = re.compile(r"(\d+(?:[.,]\d+)?)\s*(гб|gb|тб|tb)\b", re.IGNORECASE)
    for value in values:
        for match in pattern.finditer(value or ""):
            parsed = _to_decimal(match.group(1))
            if parsed is None:
                continue
            unit = match.group(2).lower()
            gb = parsed * Decimal(1024) if unit in ("тб", "tb") else parsed
            if Decimal(0) < gb <= Decimal(1024 * 256):
                capacities.append(gb)
    return max(capacities) if capacities else None


__all__ = [
    "ParsedRequirements",
    "capacity_gb_from_values",
    "noise_dba_from_values",
    "parse_requirements",
]
