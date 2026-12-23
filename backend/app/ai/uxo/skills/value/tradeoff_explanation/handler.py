"""`tradeoff-explanation` — separates stored facts, derived arithmetic and unknowns."""

from __future__ import annotations

from app.ai.uxo.schemas import TradeoffSummary, ValueEvidence


def summarize_tradeoffs(
    evidence: ValueEvidence,
    priorities: list[str] | None = None,
) -> TradeoffSummary:
    """Build a deterministic fact/unknown summary; priorities only reorder facts."""
    facts: list[str] = []
    unknowns: list[str] = []
    recommendations: list[str] = []

    for item in evidence.items:
        if item.price_per_unit is not None and item.characteristic_name:
            facts.append(
                f"{item.product_name}: {item.price_per_unit} ₽ за единицу "
                f"({item.characteristic_name})"
            )
        elif item.evidence == "unknown":
            unknowns.append(
                f"{item.product_name}: нет числовой характеристики для нормировки цены"
            )
    unknowns.extend(evidence.limitations)

    priority_text = " ".join(priorities or []).lower()
    if evidence.ranking:
        best_id = evidence.ranking[0]
        best = next((i for i in evidence.items if i.product_id == best_id), None)
        if best is not None:
            if (
                "price" in priority_text
                or "цен" in priority_text
                or "дешев" in priority_text
            ):
                recommendations.append(
                    f"По цене за единицу характеристики лидирует {best.product_name}"
                )
            else:
                recommendations.append(
                    f"Наиболее сбалансированная по сохранённым характеристикам позиция: {best.product_name}"
                )
    if not facts:
        unknowns.append(
            "Недостаточно сохранённых числовых характеристик для количественного сравнения"
        )

    return TradeoffSummary(
        facts=facts[:8],
        unknowns=list(dict.fromkeys(unknowns))[:8],
        recommendations=recommendations[:6],
    )
