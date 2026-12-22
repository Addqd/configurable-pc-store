"""`get_admin_product`: verified detail, first photo is the cover, refs are owner-scoped."""

from __future__ import annotations

from types import SimpleNamespace

from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import ProductDetail
from app.ai.bao.skills.search.get_admin_product.handler import get_admin_product
from app.services import product_admin_service
from app.services.errors import NotFoundError
from tests.ai.bao.fakes import ctx, deps, detail, product_set


def _image(image_id: int, order: int) -> SimpleNamespace:
    return SimpleNamespace(
        id=image_id,
        url=f"/media/{image_id}.jpg",
        alt_text=None,
        sort_order=order,
        is_cover=order == 0,
    )


def test_first_photo_is_the_cover_and_dangling_ref_is_unavailable(monkeypatch) -> None:
    product_detail = detail(42, images=[_image(2, 1), _image(7, 0)])
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: product_detail,
    )
    deps_value = deps()
    record = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    )
    result = get_admin_product(
        ctx(deps_value), record.ref, include=["identity", "gallery"]
    )
    assert result.status == "ok"
    data = result.data
    assert isinstance(data, ProductDetail)
    assert data.product.product_id == 42
    assert [image.image_id for image in data.images] == [7, 2]
    assert data.images[0].is_cover is True

    expiry_ref = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([1])
    )
    reference_registry.drop(expiry_ref.ref, deps_value.owner_scope)
    expired = get_admin_product(ctx(deps_value), expiry_ref.ref)
    assert expired.status == "unavailable"
    assert expired.warnings == ["reference_unavailable"]


def test_deleted_product_is_reported_unavailable(monkeypatch) -> None:
    def missing(db, product_id):
        raise NotFoundError("Product not found")

    monkeypatch.setattr(product_admin_service, "get_product_detail", missing)
    deps_value = deps()
    record = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    )
    result = get_admin_product(ctx(deps_value), record.ref)
    assert result.status == "unavailable"
    assert result.data is None
