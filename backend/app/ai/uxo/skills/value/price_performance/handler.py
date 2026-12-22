"""`price-performance` — derived price-per-stored-spec ratios, never benchmarks."""

from __future__ import annotations

from decimal import Decimal, InvalidOperation

from app.ai.uxo.schemas import ProductReference, ValueEvidence, ValueEvidenceItem

LIMITATION = "Оценка основана только на сохранённых характеристиках; без замеров производительности"


def _to_decimal(value: object) -> Decimal | None:
    if isinstance(value, bool) or value is None:
        return None
    try:
        parsed = Decimal(str(value))
    except InvalidOperation:
        return None
    return parsed if parsed > 0 else None


def assess_value(
    products: list[ProductReference],
    evidence: dict[int, dict[str, object]] | None = None,
) -> ValueEvidence:
    """Compute price per unit only when a stored numeric characteristic exists.

    `evidence` maps product_id → {characteristic_name: numeric amount}. No
    benchmark, FPS or synthetic score is accepted or invented.
    """
    items: list[ValueEvidenceItem] = []
    details = evidence or {}
    for product in products:
        product_evidence = details.get(product.product_id) or {}
        chosen_code: str | None = None
        chosen_name: str | None = None
        chosen_amount: Decimal | None = None
        for name, raw in product_evidence.items():
            amount = _to_decimal(raw)
            if amount is not None:
                chosen_code = name
                chosen_name = name
                chosen_amount = amount
                break
        price_per_unit: Decimal | None = None
        if chosen_amount is not None and chosen_amount > 0:
            price_per_unit = (product.price_rub / chosen_amount).quantize(
                Decimal("0.01")
            )
        items.append(
            ValueEvidenceItem(
                product_id=product.product_id,
                product_name=product.name,
                price_rub=product.price_rub,
                characteristic_code=chosen_code,
                characteristic_name=chosen_name,
                amount=chosen_amount,
                measure="price_per_unit" if price_per_unit is not None else None,
                price_per_unit=price_per_unit,
                evidence=(
                    "derived_arithmetic" if price_per_unit is not None else "unknown"
                ),
                note=None
                if price_per_unit is not None
                else "Нет числовой характеристики для нормировки",
            )
        )
    ranked = sorted(
        (item for item in items if item.price_per_unit is not None),
        key=lambda item: (item.price_per_unit or Decimal(0), item.product_id),
    )
    return ValueEvidence(
        items=items[:8],
        ranking=[item.product_id for item in ranked][:8],
        limitations=[LIMITATION],
    )
