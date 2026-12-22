"""Conservative deterministic visual product identity guard regressions.

Visual resemblance never proves the same retail product. These tests cover the
previously reproduced false exact matches (manufacturer-only recognition,
RTX 4070 versus RTX 4070 Ti, Ti versus non-Ti catalog candidates, RTX 4070
SUPER, RX 7900 XT versus XTX, storage/memory capacities, edition identifiers
and unknown model markings), plus the customer-facing explanation rule.
"""

from __future__ import annotations

import asyncio
import io
from decimal import Decimal
from typing import Any

from PIL import Image

from app.ai.shared.image_input import validate_image_bytes
from app.ai.uxo.dependencies import UXODeps
from app.ai.uxo.guards import RunBudget
from app.ai.uxo.schemas import (
    ChatRequestContext,
    ProductPage,
    ProductReference,
    VisualCandidateVerdict,
    VisualComparisonResult,
    VisualRecognition,
)
from app.ai.uxo.skills.catalog.visual_product_search import handler as visual
from app.ai.uxo.skills.catalog.visual_product_search.handler import _identity_confirmed
from tests.ai.fakes import RecordingSessionFactory


def _ref(
    name: str,
    *,
    manufacturer: str = "ASUS",
    category: str = "gpu",
    product_id: int = 10,
) -> ProductReference:
    return ProductReference(
        product_id=product_id,
        slug=f"product-{product_id}",
        name=name,
        category_slug=category,
        category_name=category.upper(),
        product_type_name=category,
        manufacturer_name=manufacturer,
        image_url=f"/media/product-{product_id}.jpg",
        price_rub=Decimal(50000),
        short_specs=[],
        is_active=True,
        availability="in_stock",
        stock_quantity=5,
        product_url=f"/products/product-{product_id}",
    )


def _recognition(
    *,
    manufacturer: str | None,
    model: str | None,
    confidence: str = "high",
    category_slug: str | None = "gpu",
) -> VisualRecognition:
    return VisualRecognition(
        recognizable=True,
        component_category="Видеокарта",
        category_slug=category_slug,
        manufacturer=manufacturer,
        model=model,
        confidence=confidence,
    )


def test_manufacturer_only_recognition_cannot_confirm_exact() -> None:
    ref = _ref("ASUS TUF RTX 4060 OC Edition")
    for model in (None, "", "ASUS", "Unknown", "RTX"):
        recognition = _recognition(manufacturer="ASUS", model=model)
        assert _identity_confirmed(recognition, ref) is False


def test_rtx_4070_ti_versus_rtx_4070_is_never_exact() -> None:
    plain = _ref("ASUS TUF RTX 4070 OC 12GB")
    ti = _ref("ASUS TUF RTX 4070 Ti OC 12GB")
    recognized_ti = _recognition(
        manufacturer="ASUS", model="ASUS TUF RTX 4070 Ti OC 12GB"
    )
    recognized_plain = _recognition(
        manufacturer="ASUS", model="ASUS TUF RTX 4070 OC 12GB"
    )
    assert _identity_confirmed(recognized_ti, plain) is False
    assert _identity_confirmed(recognized_plain, ti) is False
    assert _identity_confirmed(recognized_ti, ti) is True
    assert _identity_confirmed(recognized_plain, plain) is True


def test_conflicting_generation_and_model_number_is_rejected() -> None:
    ref = _ref("ASUS TUF RTX 4060 OC 8GB")
    recognition = _recognition(manufacturer="ASUS", model="ASUS TUF RTX 4070 Ti OC 8GB")
    assert _identity_confirmed(recognition, ref) is False


def test_super_modifier_is_distinguished() -> None:
    plain = _ref("ASUS TUF RTX 4070 OC 12GB")
    super_card = _ref("ASUS TUF RTX 4070 SUPER OC 12GB")
    recognized_super = _recognition(
        manufacturer="ASUS", model="ASUS TUF RTX 4070 SUPER OC 12GB"
    )
    recognized_plain = _recognition(
        manufacturer="ASUS", model="ASUS TUF RTX 4070 OC 12GB"
    )
    assert _identity_confirmed(recognized_super, plain) is False
    assert _identity_confirmed(recognized_plain, super_card) is False
    assert _identity_confirmed(recognized_super, super_card) is True


def test_rx_7900_xt_versus_xtx_is_distinguished() -> None:
    xt = _ref("Sapphire PULSE RX 7900 XT 20GB", manufacturer="Sapphire")
    xtx = _ref("Sapphire PULSE RX 7900 XTX 24GB", manufacturer="Sapphire")
    recognized_xt = _recognition(
        manufacturer="Sapphire", model="Sapphire PULSE RX 7900 XT 20GB"
    )
    recognized_xtx = _recognition(
        manufacturer="Sapphire", model="Sapphire PULSE RX 7900 XTX 24GB"
    )
    assert _identity_confirmed(recognized_xt, xtx) is False
    assert _identity_confirmed(recognized_xtx, xt) is False
    assert _identity_confirmed(recognized_xt, xt) is True
    assert _identity_confirmed(recognized_xtx, xtx) is True


def test_memory_and_storage_capacities_are_distinguished() -> None:
    gpu_16 = _ref("ASUS TUF RTX 4070 OC 16GB")
    recognized_12 = _recognition(manufacturer="ASUS", model="ASUS TUF RTX 4070 OC 12GB")
    assert _identity_confirmed(recognized_12, gpu_16) is False

    ssd_1tb = _ref("Samsung 990 PRO 1TB", manufacturer="Samsung", category="storage")
    ssd_2tb = _ref("Samsung 990 PRO 2TB", manufacturer="Samsung", category="storage")
    recognized_1tb = _recognition(
        manufacturer="Samsung",
        model="Samsung 990 PRO 1TB",
        category_slug="storage",
    )
    recognized_2tb = _recognition(
        manufacturer="Samsung",
        model="Samsung 990 PRO 2TB",
        category_slug="storage",
    )
    assert _identity_confirmed(recognized_1tb, ssd_2tb) is False
    assert _identity_confirmed(recognized_1tb, ssd_1tb) is True
    assert _identity_confirmed(recognized_2tb, ssd_2tb) is True


def test_matching_edition_identifiers_are_required() -> None:
    ref = _ref("ASUS TUF Gaming RTX 4070 OC Edition 12GB")
    # Reading the same family and model without the edition is not exact identity.
    assert (
        _identity_confirmed(
            _recognition(manufacturer="ASUS", model="ASUS RTX 4070 OC 12GB"), ref
        )
        is False
    )
    assert (
        _identity_confirmed(
            _recognition(manufacturer="ASUS", model="ASUS TUF RTX 4070 OC 12GB"),
            ref,
        )
        is True
    )
    # A different edition is a different retail product.
    other = _ref("MSI VENTUS RTX 4070 OC 12GB", manufacturer="MSI")
    assert (
        _identity_confirmed(
            _recognition(manufacturer="MSI", model="MSI GAMING RTX 4070 OC 12GB"),
            other,
        )
        is False
    )


def test_unknown_category_and_low_confidence_are_rejected() -> None:
    ref = _ref("ASUS TUF RTX 4070 OC 12GB")
    recognition = _recognition(
        manufacturer="ASUS", model="ASUS TUF RTX 4070 OC 12GB", confidence="medium"
    )
    assert _identity_confirmed(recognition, ref) is False
    wrong_category = _recognition(
        manufacturer="ASUS",
        model="ASUS TUF RTX 4070 OC 12GB",
        category_slug="cpu",
    )
    assert _identity_confirmed(wrong_category, ref) is False


def test_manufacturer_mismatch_is_rejected() -> None:
    ref = _ref("ASUS TUF RTX 4070 OC 12GB")
    recognition = _recognition(manufacturer="MSI", model="ASUS TUF RTX 4070 OC 12GB")
    assert _identity_confirmed(recognition, ref) is False


def _png(size: tuple[int, int] = (48, 48)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, (120, 120, 120)).save(buffer, format="PNG")
    return buffer.getvalue()


def _visual_deps() -> UXODeps:
    return UXODeps(
        user=None,
        locale="ru",
        thread_id="t1",
        run_id="r1",
        request_context=ChatRequestContext(
            thread_id="t1",
            run_id="r1",
            message="Найди такую же видеокарту в магазине.",
            has_image_attachment=True,
        ),
        budget=RunBudget(
            max_delegations=3,
            timeout_seconds=60,
            max_total_requests=20,
            max_total_tool_calls=20,
        ),
        session_factory=RecordingSessionFactory(),
        image=validate_image_bytes(_png()),
    )


def test_downgraded_exact_never_keeps_a_model_exact_explanation(monkeypatch) -> None:
    ref = _ref("ASUS TUF RTX 4070 OC 12GB", product_id=10)

    async def fake_recognize(
        image: Any, *, locale: str = "ru", timeout: float | None = None
    ) -> VisualRecognition:
        # Manufacturer-only recognition: the model marking is unknown.
        return VisualRecognition(
            recognizable=True,
            category_slug="gpu",
            manufacturer="ASUS",
            model=None,
            confidence="high",
            search_terms=["asus rtx"],
        )

    async def fake_compare(
        original: Any, candidates: list[tuple[int, Any]], **kwargs: Any
    ) -> VisualComparisonResult:
        return VisualComparisonResult(
            verdicts=[
                VisualCandidateVerdict(
                    product_id=10,
                    match="exact",
                    similarity_notes=["identical model marking visible"],
                )
            ],
            explanation="Это точное совпадение модели ASUS.",
        )

    async def fake_fetch(url: str | None) -> bytes | None:
        return _png()

    monkeypatch.setattr(visual, "recognize_component", fake_recognize)
    monkeypatch.setattr(visual, "compare_candidates", fake_compare)
    monkeypatch.setattr(visual, "_fetch_cover_bytes", fake_fetch)
    monkeypatch.setattr(
        visual,
        "search_catalog",
        lambda filters, scoped: ProductPage(items=[ref], total=1),
    )
    monkeypatch.setattr(visual, "fetch_references", lambda db, ids: {10: ref})

    result = asyncio.run(visual.search_products_by_image(_visual_deps(), goal="найди"))
    assert [item.product_id for item in result.products] == [10]
    # Backend downgraded the unsupported exact verdict to a similar alternative.
    assert result.exact_matches == []
    assert result.similar_matches == [10]
    joined = " ".join(result.notes)
    # The model explanation claiming an exact match is not surfaced.
    assert "модели asus" not in joined.lower()
    assert "это точное совпадение" not in joined.lower()
    assert "не подтверждено" in joined.lower()
