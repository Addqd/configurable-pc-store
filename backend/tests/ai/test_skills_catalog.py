"""Focused tests for the five Catalog skills."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace

from app.ai.uxo.schemas import (
    CatalogSearchFilters,
    FilterCriteria,
    RecommendationRequirements,
)
from app.ai.uxo.skills.catalog.product_filtering.handler import filter_candidates
from app.ai.uxo.skills.catalog.product_identification.handler import (
    resolve_product_identity,
)
from app.ai.uxo.skills.catalog.product_recommendation.handler import rank_candidates
from app.ai.uxo.skills.catalog.product_search.handler import (
    search_catalog,
)
from app.ai.uxo.skills.catalog.specification_analysis.handler import (
    extract_verified_specs,
)
from app.services import catalog as catalog_service
from tests.ai.fakes import product


def _detail(pid: int, *, price: str = "10000", stock: int = 3, active: bool = True):
    row = SimpleNamespace(
        code="memory_gb",
        name="Объём памяти",
        data_type="number",
        unit="ГБ",
        value=8,
        display_value="8 ГБ",
        show_in_short=True,
    )
    return SimpleNamespace(
        id=pid,
        slug=f"item-{pid}",
        name=f"Карта {pid}",
        description="Маркетинговый текст не должен становиться спецификацией",
        price=Decimal(price),
        stock_quantity=stock,
        is_active=active,
        cover_image_url=f"/media/item-{pid}.jpg",
        images=[SimpleNamespace(url=f"/media/item-{pid}.jpg")],
        category=SimpleNamespace(slug="gpu", name="Видеокарты"),
        product_type=SimpleNamespace(name="Видеокарта"),
        manufacturer=SimpleNamespace(name="Brand"),
        characteristics=[row],
    )


def _page(ids: list[int]):
    items = [
        SimpleNamespace(
            id=pid,
            slug=f"item-{pid}",
            name=f"Карта {pid}",
            price=Decimal(10000),
            cover_image_url=f"/media/item-{pid}.jpg",
            is_active=True,
            short_characteristics=[],
            category=SimpleNamespace(slug="gpu", name="Видеокарты"),
            product_type=SimpleNamespace(name="Видеокарта"),
            manufacturer=SimpleNamespace(name="Brand"),
        )
        for pid in ids
    ]
    return SimpleNamespace(items=items, total=len(items))


def test_search_catalog_maps_real_products_and_applies_filters(monkeypatch) -> None:
    details = {
        1: _detail(1, price="5000"),
        2: _detail(2, price="20000"),
        3: _detail(3, price="15000", stock=0),
    }
    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {pid: details[pid] for pid in ids if pid in details},
    )
    deps = SimpleNamespace(
        db=object(), list_products=lambda db, **kwargs: _page([1, 2, 3])
    )
    page = search_catalog(
        CatalogSearchFilters(
            category_slug="gpu", max_price_rub=Decimal(10000), limit=5
        ),
        deps,
    )
    assert [item.product_id for item in page.items] == [1]
    assert page.items[0].image_url == "/media/item-1.jpg"
    assert page.items[0].price_rub == Decimal(5000)
    assert page.items[0].availability == "in_stock"
    assert page.items[0].product_url == "/products/item-1"


def test_search_catalog_in_stock_only_and_invalid_filters(monkeypatch) -> None:
    details = {1: _detail(1, stock=0), 2: _detail(2, stock=4)}
    monkeypatch.setattr(
        catalog_service,
        "get_active_products_by_ids",
        lambda db, ids: {pid: details[pid] for pid in ids if pid in details},
    )
    deps = SimpleNamespace(
        db=object(), list_products=lambda db, **kwargs: _page([1, 2])
    )
    page = search_catalog(
        CatalogSearchFilters(category_slug="gpu", in_stock_only=True, limit=5), deps
    )
    assert [item.product_id for item in page.items] == [2]
    bad = search_catalog(CatalogSearchFilters(category_slug="../etc"), deps)
    assert bad.items == [] and bad.notes
    reversed_range = search_catalog(
        CatalogSearchFilters(min_price_rub=Decimal(10), max_price_rub=Decimal(5)),
        deps,
    )
    assert reversed_range.items == []


def test_search_catalog_empty_result_is_honest(monkeypatch) -> None:
    monkeypatch.setattr(
        catalog_service, "get_active_products_by_ids", lambda db, ids: {}
    )
    deps = SimpleNamespace(db=object(), list_products=lambda db, **kwargs: _page([]))
    page = search_catalog(CatalogSearchFilters(query="nothing"), deps)
    assert page.items == []
    assert page.notes


def test_summary_mapping_never_claims_stock() -> None:
    summary = SimpleNamespace(
        id=7,
        slug="s",
        name="N",
        price=Decimal(100),
        cover_image_url="/x.jpg",
        is_active=True,
        short_characteristics=[],
        category=SimpleNamespace(slug="cpu", name="CPU"),
        product_type=SimpleNamespace(name="CPU"),
        manufacturer=SimpleNamespace(name="M"),
    )
    from app.ai.uxo.skills.catalog.product_search.handler import reference_from_summary

    ref = reference_from_summary(summary)
    assert ref.availability == "unknown"


def test_product_filtering() -> None:
    items = [
        product(1, category="gpu", price="10000", stock=5, specs=["8 GB"]),
        product(2, category="gpu", price="50000", stock=0, specs=["16 GB"]),
        product(3, category="cpu", price="20000", stock=5),
        product(4, category="gpu", price="30000", active=False),
    ]
    filtered = filter_candidates(
        items,
        FilterCriteria(
            category_slugs=["gpu"],
            max_price_rub=Decimal(20000),
            min_price_rub=Decimal(1000),
            in_stock_only=True,
            required_specs=["8 GB"],
        ),
    )
    assert [p.product_id for p in filtered] == [1]


def test_product_filtering_manufacturer_and_duplicates() -> None:
    p1 = product(1)
    p2 = product(1)
    filtered = filter_candidates(
        [p1, p2], FilterCriteria(manufacturer_contains="testbrand")
    )
    assert len(filtered) == 1
    assert filter_candidates([p1], FilterCriteria(manufacturer_contains="zzz")) == []


def test_specification_analysis_ignores_description() -> None:
    specs = extract_verified_specs(_detail(1))
    assert len(specs) == 1
    assert specs[0].code == "memory_gb"
    assert specs[0].display_value == "8 ГБ"
    assert all(s.verified for s in specs)
    assert extract_verified_specs(SimpleNamespace(characteristics=[])) == []


def test_specification_analysis_missing_value_is_none() -> None:
    detail = _detail(1)
    detail.characteristics[0].value = None
    detail.characteristics[0].display_value = " "
    specs = extract_verified_specs(detail)
    assert specs[0].value is None and specs[0].display_value is None


def test_rank_candidates_budget_and_stock() -> None:
    cheap_out = product(1, price="10000", stock=0)
    expensive = product(2, price="40000", stock=5)
    fitting = product(3, price="30000", stock=5)
    ranked = rank_candidates(
        [cheap_out, expensive, fitting],
        RecommendationRequirements(budget_rub=Decimal(35000), category_slug="gpu"),
    )
    assert ranked.items[0].product.product_id == 3
    assert "within_budget" in ranked.items[0].reasons
    assert all(item.product.product_id != 4 for item in ranked.items)


def test_rank_candidates_category_filter_and_determinism() -> None:
    a = product(1, category="cpu", price="10000")
    ranked = rank_candidates([a], RecommendationRequirements(category_slug="gpu"))
    assert ranked.items == []
    b = product(2, price="10000")
    c = product(3, price="10000")
    one = rank_candidates([b, c], RecommendationRequirements())
    two = rank_candidates([c, b], RecommendationRequirements())
    assert [i.product.product_id for i in one.items] == [
        i.product.product_id for i in two.items
    ]


def test_product_identification_strict(monkeypatch) -> None:
    detail = _detail(5)
    monkeypatch.setattr(
        catalog_service,
        "get_product_by_slug",
        lambda db, slug: detail if slug == "item-5" else None,
    )
    monkeypatch.setattr(
        catalog_service,
        "get_active_product_by_id",
        lambda db, pid: detail if pid == 5 else None,
    )
    assert (
        resolve_product_identity("item-5", SimpleNamespace(db=object())).product_id == 5
    )
    assert resolve_product_identity("5", SimpleNamespace(db=object())).product_id == 5
    assert resolve_product_identity("999", SimpleNamespace(db=object())) is None
    monkeypatch.setattr(
        catalog_service,
        "list_products",
        lambda db, **kwargs: _page_with_names(["Карта 5"]),
    )
    assert (
        resolve_product_identity("Карта 5", SimpleNamespace(db=object())).product_id
        == 5
    )
    monkeypatch.setattr(
        catalog_service,
        "list_products",
        lambda db, **kwargs: _page_with_names(["Карта 5", "Карта 5"]),
    )
    assert resolve_product_identity("Карта 5", SimpleNamespace(db=object())) is None
    assert resolve_product_identity("Карта", SimpleNamespace(db=object())) is None


def _page_with_names(names: list[str]):
    items = [
        SimpleNamespace(
            id=index + 5,
            slug=f"item-{index + 5}",
            name=name,
            price=Decimal(1),
            cover_image_url="/x.jpg",
            is_active=True,
            short_characteristics=[],
            category=SimpleNamespace(slug="gpu", name="GPU"),
            product_type=SimpleNamespace(name="GPU"),
            manufacturer=SimpleNamespace(name="M"),
        )
        for index, name in enumerate(names)
    ]
    return SimpleNamespace(items=items, total=len(items))
