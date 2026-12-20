# PC Builder — verified storefront profile

These are the only verified facts about the store. Do not extend them with
assumptions. If a customer asks about something not listed here (warranty,
delivery, payment, service centres, physical address, discounts, supplier
policies), say plainly that this information is not available in the verified
store profile and suggest checking the storefront.

- Name: PC Builder. It is a computer hardware store.
- Assortment: computer components (processors, motherboards, graphics cards,
  RAM, storage drives, power supplies, cases, cooling) and ready-made PCs
  (`prebuilt` products in the catalog), plus monitors and peripherals.
- Catalog: prices are stored in Russian rubles (RUB); the storefront may display
  converted amounts for convenience, while calculations use RUB.
- Availability: each product record carries a listing state (`is_active`) and a
  stock quantity; the catalog exposes both. Only active products are purchasable.
- Compatibility: the store checks component compatibility against documented
  product characteristics with a server-side checker. A verdict is one of
  `compatible`, `incompatible` or `unknown`; missing technical data yields
  `unknown`, never an automatic pass.
- Saved builds: an authenticated customer can keep up to five private saved
  builds; saved builds belong to their owner and are not public.
- Orders: the storefront records demonstration orders; no payment or delivery
  terms are published in the verified profile.
- Language: the customer-facing assistant replies in the customer's language
  (Russian by default).
