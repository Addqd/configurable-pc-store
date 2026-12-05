"""A deactivated product must stop serving its cached gallery (P2 defect B).

`GET /api/v1/products/{id}/images` caches through `cache.cached()`, and the
existence/activity check lives inside its loader `_product_images()`. A cache HIT
therefore skips the check, so the gallery of a deactivated product kept returning
HTTP 200 until the 180 s TTL expired: nothing advanced `PRODUCT_IMAGES` when the
activity flag changed.

These tests use database-free doubles: the gallery loader is a controlled stand-in
that raises the real `HTTPException` when the product is inactive, and the
product-admin call sites are exercised with their collaborators patched so only the
registered invalidation is observed.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi import HTTPException

from app.core import cache
from app.schemas.catalog import ProductImagesOut
from app.services import (
    cache_invalidation,
    cache_policy,
    event_service,
    product_admin_service,
)
from tests.cache_fakes import FakeRedis, FakeSession


class Product:
    """Only the attributes the admin paths read."""

    def __init__(self, *, is_active: bool = True, product_id: int = 4) -> None:
        self.id = product_id
        self.slug = "gpu-x"
        self.name = "GPU X"
        self.sku = "GPU-X"
        self.is_active = is_active
        self.images: list[Any] = []
        # `_apply_product_fields()` reads the current category to scope the
        # characteristic definitions; the double only needs the identifier.
        self.product_type = _ProductType()


class _Category:
    def __init__(self, category_id: int = 1) -> None:
        self.id = category_id


class _ProductType:
    def __init__(self) -> None:
        self.id = 2
        self.category = _Category()


class GalleryLoader:
    """Stand-in for `_product_images`: 404 while the product is inactive."""

    def __init__(self, product: Product) -> None:
        self.product = product
        self.calls = 0

    def __call__(self, db: Any, product_id: int) -> ProductImagesOut:
        self.calls += 1
        if not self.product.is_active:
            raise HTTPException(status_code=404, detail="Product not found")
        return ProductImagesOut(
            product_id=product_id,
            cover_image_url="/api/v1/media/products/cover.jpg",
            images=[],
        )


def _generation(fake_redis: FakeRedis) -> str | None:
    return fake_redis.store.get(cache.generation_key(cache_policy.PRODUCT_IMAGES.scope))


def _gallery(monkeypatch: pytest.MonkeyPatch, loader: GalleryLoader):
    from app.api import catalog as catalog_routes

    monkeypatch.setattr(catalog_routes, "_product_images", loader)
    return catalog_routes.get_product_images


def _commit_images_change(session: FakeSession) -> None:
    session.commit_outer()


# ── End-to-end behaviour of the gallery endpoint ───────────────────────────


def test_an_active_product_gallery_is_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    product = Product()
    loader = GalleryLoader(product)
    route = _gallery(monkeypatch, loader)

    first = route(4, None)  # type: ignore[arg-type]
    second = route(4, None)  # type: ignore[arg-type]

    assert loader.calls == 1, "the second request must be a cache HIT"
    assert first == second
    assert first["product_id"] == 4


def test_a_deactivated_product_returns_404_after_its_gallery_was_cached(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    product = Product()
    loader = GalleryLoader(product)
    route = _gallery(monkeypatch, loader)
    assert route(4, None)["product_id"] == 4  # type: ignore[arg-type]
    assert route(4, None)["product_id"] == 4  # type: ignore[arg-type]
    assert loader.calls == 1

    # The administrator deactivates the product and the transaction commits.
    product.is_active = False
    session = FakeSession()
    cache_invalidation.catalog_changed(session, product_images=True)  # type: ignore[arg-type]
    _commit_images_change(session)

    with pytest.raises(HTTPException) as raised:
        route(4, None)  # type: ignore[arg-type]
    assert raised.value.status_code == 404
    assert raised.value.detail == "Product not found"
    assert loader.calls == 2, "the loader must run again instead of a stale HIT"


def test_reactivation_serves_a_fresh_gallery(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    product = Product(is_active=False)
    loader = GalleryLoader(product)
    route = _gallery(monkeypatch, loader)

    with pytest.raises(HTTPException):
        route(4, None)  # type: ignore[arg-type]
    assert loader.calls == 1

    product.is_active = True
    session = FakeSession()
    cache_invalidation.catalog_changed(session, product_images=True)  # type: ignore[arg-type]
    _commit_images_change(session)

    assert route(4, None)["product_id"] == 4  # type: ignore[arg-type]
    assert loader.calls == 2


def test_a_rolled_back_deactivation_keeps_the_cached_gallery(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    product = Product()
    loader = GalleryLoader(product)
    route = _gallery(monkeypatch, loader)
    route(4, None)  # type: ignore[arg-type]
    before = _generation(fake_redis)

    session = FakeSession()
    cache_invalidation.catalog_changed(session, product_images=True)  # type: ignore[arg-type]
    session.rollback_outer()  # type: ignore[arg-type]

    assert _generation(fake_redis) == before
    assert route(4, None)["product_id"] == 4  # type: ignore[arg-type]
    assert loader.calls == 1


def test_a_gallery_change_still_invalidates_through_its_own_helper(
    fake_redis: FakeRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Uploads/deletes/reordering keep using `product_images_changed()`."""
    product = Product()
    loader = GalleryLoader(product)
    route = _gallery(monkeypatch, loader)
    route(4, None)  # type: ignore[arg-type]

    session = FakeSession()
    cache_invalidation.product_images_changed(session)  # type: ignore[arg-type]
    session.commit_outer()  # type: ignore[arg-type]

    route(4, None)  # type: ignore[arg-type]
    assert loader.calls == 2


# ── Every supported `is_active` mutation path ──────────────────────────────


class Recorder:
    def __init__(self) -> None:
        self.calls: list[bool] = []

    def __call__(self, db: Any, *, product_images: bool = False) -> None:
        self.calls.append(product_images)


@pytest.fixture()
def admin_paths(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Recorder, Product, FakeSession]:
    """Patch the collaborators that would need a real database."""
    recorder = Recorder()
    product = Product()
    db = FakeSession()
    monkeypatch.setattr(
        product_admin_service, "lock_product_for_gallery", lambda _db, _pid: product
    )
    monkeypatch.setattr(product_admin_service, "touch_product", lambda _db, _p: None)
    monkeypatch.setattr(
        product_admin_service, "load_product", lambda _db, _pid: product
    )
    monkeypatch.setattr(product_admin_service, "_detail", lambda _db, _p: product)
    monkeypatch.setattr(event_service, "record_event", lambda *a, **k: True)
    monkeypatch.setattr(cache_invalidation, "catalog_changed", recorder)
    return recorder, product, db


def test_deactivation_requests_gallery_invalidation(
    admin_paths: tuple[Recorder, Product, FakeSession],
) -> None:
    recorder, product, db = admin_paths

    product_admin_service.deactivate_product(db, object(), 4)  # type: ignore[arg-type]

    assert product.is_active is False
    assert recorder.calls == [True], "deactivation must invalidate the gallery group"


def test_a_partial_update_that_changes_activity_requests_gallery_invalidation(
    admin_paths: tuple[Recorder, Product, FakeSession],
) -> None:
    recorder, product, db = admin_paths

    product_admin_service._commit_product_update(  # type: ignore[arg-type]
        db, object(), product, ["is_active"]
    )

    assert recorder.calls == [True]


def test_a_partial_update_without_activity_change_does_not_touch_the_gallery(
    admin_paths: tuple[Recorder, Product, FakeSession],
) -> None:
    recorder, product, db = admin_paths

    product_admin_service._commit_product_update(  # type: ignore[arg-type]
        db, object(), product, ["name", "price"]
    )

    assert recorder.calls == [False], "unrelated edits must not evict gallery entries"


def test_a_full_edit_that_changes_activity_requests_gallery_invalidation(
    admin_paths: tuple[Recorder, Product, FakeSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`update_product_full()` funnels into `_commit_product_update()`."""
    from app.schemas.admin_products import FullProductUpdateMetadata

    recorder, product, db = admin_paths
    payload = FullProductUpdateMetadata.model_construct(
        product=object(), gallery=[], expected_updated_at=None
    )

    def fake_apply(_db: Any, target: Product, _data: Any) -> list[str]:
        target.is_active = False
        return ["is_active"]

    monkeypatch.setattr(product_admin_service, "_apply_product_fields", fake_apply)

    product_admin_service.update_product_full(  # type: ignore[arg-type]
        db, object(), 4, payload, []
    )

    assert recorder.calls == [True]
    assert product.is_active is False


def test_a_no_op_update_registers_no_catalog_invalidation(
    admin_paths: tuple[Recorder, Product, FakeSession],
) -> None:
    from app.schemas.admin_products import AdminProductUpdate

    recorder, _product, db = admin_paths

    product_admin_service.update_product(  # type: ignore[arg-type]
        db, object(), 4, AdminProductUpdate()
    )

    assert recorder.calls == [], "a no-op PATCH must not churn any cache group"


def test_deactivating_an_already_inactive_product_registers_nothing(
    admin_paths: tuple[Recorder, Product, FakeSession],
) -> None:
    recorder, product, db = admin_paths
    product.is_active = False

    product_admin_service.deactivate_product(db, object(), 4)  # type: ignore[arg-type]

    assert recorder.calls == []


# ── Preserved behaviour ────────────────────────────────────────────────────


def test_gallery_invalidation_also_covers_the_other_public_groups() -> None:
    session = FakeSession()
    cache_invalidation.catalog_changed(session, product_images=True)  # type: ignore[arg-type]
    scopes = {item.scope for item in cache_invalidation.pending_targets(session)}  # type: ignore[arg-type]
    assert {
        cache_policy.PRODUCT_IMAGES.scope,
        cache_policy.PRODUCT_DETAIL.scope,
        cache_policy.CATALOG_PRODUCTS.scope,
        cache_policy.CATALOG_FILTERS.scope,
        cache_policy.CATALOG_SUGGESTIONS.scope,
        cache_policy.CATALOG_SIMILAR.scope,
        cache_policy.ADMIN_STATS.scope,
    } <= scopes


def test_product_images_changed_does_not_widen_into_private_groups() -> None:
    session = FakeSession()
    cache_invalidation.product_images_changed(session)  # type: ignore[arg-type]
    scopes = {item.scope for item in cache_invalidation.pending_targets(session)}  # type: ignore[arg-type]
    assert not any(scope.startswith("user.") for scope in scopes)
