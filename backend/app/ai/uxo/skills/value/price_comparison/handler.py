"""`price-comparison` — exact Decimal comparison of current catalog prices."""

from __future__ import annotations

from decimal import Decimal

from app.ai.uxo.schemas import PriceComparison, PriceEntry, ProductReference


def compare_verified_prices(products: list[ProductReference]) -> PriceComparison:
    """Compare confirmed prices; all arithmetic uses Decimal in RUB."""
    unique: dict[int, ProductReference] = {}
    for product in products:
        unique.setdefault(product.product_id, product)
    entries = [
        PriceEntry(
            product_id=p.product_id,
            name=p.name,
            price_rub=p.price_rub.quantize(Decimal("0.01")),
            availability=p.availability,
        )
        for p in unique.values()
    ]
    entries.sort(key=lambda e: (e.price_rub, e.product_id))
    notes: list[str] = []
    if not entries:
        return PriceComparison(notes=["Нет подтверждённых позиций для сравнения"])
    cheapest = entries[0]
    priciest = entries[-1]
    spread = (priciest.price_rub - cheapest.price_rub).quantize(Decimal("0.01"))
    percent: Decimal | None = None
    if cheapest.price_rub > 0:
        percent = (spread / cheapest.price_rub * Decimal(100)).quantize(Decimal("0.01"))
    unavailable = [e for e in entries if e.availability != "in_stock"]
    if unavailable:
        notes.append("Часть позиций недоступна или доступность неизвестна")
    return PriceComparison(
        entries=entries[:12],
        cheapest_product_id=cheapest.product_id,
        most_expensive_product_id=priciest.product_id,
        spread_rub=spread,
        spread_percent=percent,
        notes=notes[:4],
    )
