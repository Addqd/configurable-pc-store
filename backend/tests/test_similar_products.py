"""Public «Похожие товары» endpoint: deterministic ranking and boundaries."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from secrets import token_hex

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Category, Manufacturer, Product, ProductType


class Catalog:
    """Minimal catalog builder for one isolated recommendation scenario."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.suffix = token_hex(5)

    def category(self, slug: str) -> Category:
        category = Category(
            slug=f"{slug}-{self.suffix}", name=f"{slug} {self.suffix}", sort_order=10
        )
        self.db.add(category)
        self.db.flush()
        return category

    def product_type(self, category: Category, name: str) -> ProductType:
        product_type = ProductType(
            category_id=category.id,
            slug=f"{name.lower().replace(' ', '-')}-{self.suffix}",
            name=f"{name} {self.suffix}",
        )
        self.db.add(product_type)
        self.db.flush()
        return product_type

    def manufacturer(self, name: str) -> Manufacturer:
        manufacturer = Manufacturer(
            slug=f"{name.lower()}-{self.suffix}", name=f"{name} {self.suffix}"
        )
        self.db.add(manufacturer)
        self.db.flush()
        return manufacturer

    def product(
        self,
        product_type: ProductType,
        manufacturer: Manufacturer,
        price: str,
        *,
        label: str,
        active: bool = True,
    ) -> Product:
        product = Product(
            product_type_id=product_type.id,
            manufacturer_id=manufacturer.id,
            slug=f"{label}-{self.suffix}",
            name=f"{label} {self.suffix}",
            description="similar-products fixture",
            price=Decimal(price),
            stock_quantity=5,
            is_active=active,
            listed_at=date(2026, 1, 1),
        )
        self.db.add(product)
        self.db.flush()
        return product


def ranking(api_client: TestClient, product_id: int) -> list[int]:
    response = api_client.get(f"/api/v1/products/{product_id}/similar")
    assert response.status_code == 200, response.text
    return [item["id"] for item in response.json()]


def test_ranking_prioritizes_type_manufacturer_and_price(
    api_client: TestClient, test_db_session: Session
):
    catalog = Catalog(test_db_session)
    gpu = catalog.category("gpu")
    gaming = catalog.product_type(gpu, "Gaming")
    workstation = catalog.product_type(gpu, "Workstation")
    msi = catalog.manufacturer("MSI")
    other = catalog.manufacturer("Other")

    anchor = catalog.product(gaming, msi, "64990.00", label="anchor")
    same_type_same_maker_far = catalog.product(
        gaming, msi, "90000.00", label="type-maker-far"
    )
    same_type_same_maker_close = catalog.product(
        gaming, msi, "64000.00", label="type-maker-close"
    )
    same_type_other_maker = catalog.product(
        gaming, other, "64990.00", label="type-other-maker"
    )
    other_type_same_maker = catalog.product(
        workstation, msi, "65000.00", label="category-maker"
    )
    other_type_other_maker = catalog.product(
        workstation, other, "1000.00", label="category-other"
    )

    ids = ranking(api_client, anchor.id)
    # Same product type first; manufacturer match inside that group; then the
    # smaller price difference. The category fallback is always last, even when
    # its price is far closer than a same-type candidate.
    assert ids == [
        same_type_same_maker_close.id,
        same_type_same_maker_far.id,
        same_type_other_maker.id,
        other_type_same_maker.id,
        other_type_other_maker.id,
    ]
    assert other_type_other_maker.id in ids


def test_price_proximity_and_id_tiebreak_decide_equal_groups(
    api_client: TestClient, test_db_session: Session
):
    catalog = Catalog(test_db_session)
    category = catalog.category("cpu")
    product_type = catalog.product_type(category, "Desktop")
    maker = catalog.manufacturer("Maker")

    anchor = catalog.product(product_type, maker, "10000.00", label="anchor")
    close = catalog.product(product_type, maker, "9500.00", label="close")
    # Two candidates at the same absolute distance from the anchor price; the
    # smaller product id decides, so the order never depends on row insertion luck.
    tie_low = catalog.product(product_type, maker, "9000.00", label="tie-low")
    tie_high = catalog.product(product_type, maker, "11000.00", label="tie-high")
    assert tie_low.id < tie_high.id

    assert ranking(api_client, anchor.id) == [close.id, tie_low.id, tie_high.id]


def test_self_inactive_and_duplicates_are_excluded(
    api_client: TestClient, test_db_session: Session
):
    catalog = Catalog(test_db_session)
    category = catalog.category("ram")
    product_type = catalog.product_type(category, "Kit")
    maker = catalog.manufacturer("Maker")

    anchor = catalog.product(product_type, maker, "5000.00", label="anchor")
    inactive = catalog.product(
        product_type, maker, "4900.00", label="inactive", active=False
    )
    live = catalog.product(product_type, maker, "5100.00", label="live")

    ids = ranking(api_client, anchor.id)
    assert anchor.id not in ids
    assert inactive.id not in ids
    assert ids == [live.id]
    assert len(ids) == len(set(ids))


def test_at_most_ten_products_are_returned(
    api_client: TestClient, test_db_session: Session
):
    catalog = Catalog(test_db_session)
    category = catalog.category("storage")
    product_type = catalog.product_type(category, "SSD")
    maker = catalog.manufacturer("Maker")

    anchor = catalog.product(product_type, maker, "8000.00", label="anchor")
    for index in range(14):
        catalog.product(
            product_type, maker, f"{8000 + index}.00", label=f"extra-{index}"
        )

    ids = ranking(api_client, anchor.id)
    assert len(ids) == 10
    assert len(set(ids)) == 10


def test_category_fallback_never_crosses_into_other_categories(
    api_client: TestClient, test_db_session: Session
):
    catalog = Catalog(test_db_session)
    gpu = catalog.category("gpu")
    monitor = catalog.category("monitor")
    gpu_type = catalog.product_type(gpu, "Gaming")
    gpu_other_type = catalog.product_type(gpu, "Workstation")
    monitor_type = catalog.product_type(monitor, "Display")
    maker = catalog.manufacturer("Maker")

    anchor = catalog.product(gpu_type, maker, "30000.00", label="anchor")
    same_category = catalog.product(
        gpu_other_type, maker, "31000.00", label="same-category"
    )
    unrelated = catalog.product(monitor_type, maker, "30000.00", label="unrelated")

    ids = ranking(api_client, anchor.id)
    assert ids == [same_category.id]
    assert unrelated.id not in ids


def test_lone_product_returns_an_empty_list(
    api_client: TestClient, test_db_session: Session
):
    catalog = Catalog(test_db_session)
    category = catalog.category("psu")
    product_type = catalog.product_type(category, "Unit")
    maker = catalog.manufacturer("Maker")
    anchor = catalog.product(product_type, maker, "7000.00", label="anchor")

    assert ranking(api_client, anchor.id) == []


def test_missing_or_inactive_product_is_404(
    api_client: TestClient, test_db_session: Session
):
    catalog = Catalog(test_db_session)
    category = catalog.category("case")
    product_type = catalog.product_type(category, "Tower")
    maker = catalog.manufacturer("Maker")
    inactive = catalog.product(
        product_type, maker, "4000.00", label="gone", active=False
    )

    assert api_client.get("/api/v1/products/999999999/similar").status_code == 404
    assert api_client.get(f"/api/v1/products/{inactive.id}/similar").status_code == 404


def test_recommendations_are_public_and_reuse_the_catalog_summary(
    api_client: TestClient, test_db_session: Session
):
    catalog = Catalog(test_db_session)
    category = catalog.category("cooling")
    product_type = catalog.product_type(category, "Air")
    maker = catalog.manufacturer("Maker")
    anchor = catalog.product(product_type, maker, "3500.00", label="anchor")
    candidate = catalog.product(product_type, maker, "3600.00", label="candidate")

    # No Authorization header: the endpoint must stay anonymous.
    response = api_client.get(f"/api/v1/products/{anchor.id}/similar")
    assert response.status_code == 200, response.text
    items = response.json()
    assert [item["id"] for item in items] == [candidate.id]
    item = items[0]
    # The same summary contract as the catalog list.
    for key in (
        "id",
        "slug",
        "name",
        "price",
        "cover_image_url",
        "average_rating",
        "review_count",
        "category",
        "product_type",
        "manufacturer",
        "short_characteristics",
    ):
        assert key in item
