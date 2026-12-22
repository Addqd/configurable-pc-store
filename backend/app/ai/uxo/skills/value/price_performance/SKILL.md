---
name: price-performance
owner: value
script: handler.py
entrypoint: assess_value
visibility: model_tool
---

# price-performance

**Purpose.** Compute price-per-unit ratios from stored numeric characteristics while
refusing to invent benchmarks or FPS.

**When to use.** Comparing value between products that share a stored numeric
specification (capacity, wattage, etc.).

**When not to use.** To claim gaming FPS, benchmark scores, noise or sustained
performance; absent evidence stays `unknown`.

**Inputs.** `products: list[ProductReference]` and `evidence: dict[product_id,
{characteristic_name: numeric}]` extracted from stored specs.

**Outputs.** `ValueEvidence` — per-product price, characteristic, amount,
`price_per_unit`, evidence type (`derived_arithmetic` or `unknown`), ranking and
limitations.

**Algorithm.** Pick the first positive numeric evidence value per product; divide
price by amount with Decimal quantize 0.01; rank ascending by ratio; products without
numeric evidence are listed with `unknown` and excluded from ranking.

**Failure/unknown handling.** Non-numeric, boolean, zero or negative inputs are
treated as missing; limitations note the absence of measurements.

**Data provenance.** Stored specifications + arithmetic only.

**Security/ownership.** Pure computation.

**Tests.** `test_skills_value.py` — ratio computation, unknown without evidence,
ranking order, limitation present.
