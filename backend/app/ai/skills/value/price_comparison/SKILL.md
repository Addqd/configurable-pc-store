---
name: price-comparison
owner: value
script: handler.py
entrypoint: compare_verified_prices
visibility: model_tool
---

# price-comparison

**Purpose.** Compare confirmed current prices of real products with exact Decimal
arithmetic for the Value agent.

**When to use.** Price comparison requests, alternatives and budget assessment.

**When not to use.** To invent prices, discounts or benchmark value scores.

**Inputs.** `products: list[ProductReference]` (deduplicated by product id).

**Outputs.** `PriceComparison` — entries sorted by price, cheapest/priciest ids,
Decimal spread and spread percent (2-dp quantize), notes.

**Algorithm.** Quantize each stored RUB price to 2 decimals, sort ascending, compute
spread = max − min and percent = spread / min × 100 when min > 0; note unavailable
or unknown-stock entries.

**Failure/unknown handling.** Empty input returns a note with no ids; a zero minimum
leaves `spread_percent=None`.

**Data provenance.** Current catalog `price_rub` values only; currency conversion is
never performed here.

**Security/ownership.** Pure read-only arithmetic.

**Tests.** `test_skills_value.py` — exact Decimal results, dedup, empty input,
zero-price guard, unavailable note.
