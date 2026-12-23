"""`specification-analysis` — extracts only stored, structured characteristics."""

from __future__ import annotations

from typing import Any

from app.ai.uxo.schemas import SpecEvidence
from app.schemas.catalog import ProductDetailOut


def extract_verified_specs(product: ProductDetailOut | Any) -> list[SpecEvidence]:
    """Return stored characteristic rows; never parse marketing text or names.

    Accepts a `ProductDetailOut` (or any object exposing `characteristics` rows) and
    marks each extracted row with `verified=True`. A characteristic with an empty
    rendered value keeps `value=None` instead of an imputed guess.
    """
    rows = getattr(product, "characteristics", None) or []
    result: list[SpecEvidence] = []
    seen: set[str] = set()
    for row in rows:
        code = getattr(row, "code", None)
        name = getattr(row, "name", None)
        if not code or not name or code in seen:
            continue
        display = (getattr(row, "display_value", None) or "").strip() or None
        raw_value = getattr(row, "value", None)
        result.append(
            SpecEvidence(
                code=str(code),
                name=str(name),
                value=None if raw_value is None else str(raw_value),
                display_value=display,
                unit=getattr(row, "unit", None),
                data_type=getattr(row, "data_type", "string") or "string",
            )
        )
        seen.add(str(code))
    return result
