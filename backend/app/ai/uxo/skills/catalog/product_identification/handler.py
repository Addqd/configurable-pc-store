"""`product-identification` — strict identity resolution without guessing."""

from __future__ import annotations

import re
from typing import Any

from app.ai.uxo.schemas import ProductReference
from app.ai.uxo.skills.catalog.product_search.handler import (
    reference_from_summary,
    to_product_reference,
)
from app.services import catalog as catalog_service

_NUMERIC_ID = re.compile(r"^(?:id\s*)?#?(\d{1,12})$", re.IGNORECASE)
_SLUG = re.compile(r"^[a-z0-9][a-z0-9._-]{0,120}$")


def _normalize(name: str) -> str:
    return " ".join(name.lower().replace("ё", "е").split())


def resolve_product_identity(query: str, deps: Any) -> ProductReference | None:
    """Resolve an exact slug, an explicit numeric id or an exact unique name.

    Fuzzy or ambiguous matches return `None`: the agent must not guess an
    identity. Only active catalog products are resolvable.
    """
    text = (query or "").strip()
    if not text:
        return None

    if _SLUG.match(text.lower()):
        detail = catalog_service.get_product_by_slug(deps.db, text.lower())
        if detail is not None and detail.is_active:
            return to_product_reference(detail)

    id_match = _NUMERIC_ID.match(text)
    if id_match:
        product_id = int(id_match.group(1))
        found = catalog_service.get_active_product_by_id(deps.db, product_id)
        if found is not None:
            return to_product_reference(found)
        return None

    page = catalog_service.list_products(
        deps.db, page=1, page_size=8, q=text, sort="newest"
    )
    wanted = _normalize(text)
    exact = [item for item in page.items if _normalize(item.name) == wanted]
    if len(exact) != 1:
        return None
    detail = catalog_service.get_active_product_by_id(deps.db, exact[0].id)
    if detail is not None:
        return to_product_reference(detail)
    return reference_from_summary(exact[0])
