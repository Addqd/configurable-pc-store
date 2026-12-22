"""`prepare_review_change`: customer content read-only, shop reply allowed, admin edit works."""

from __future__ import annotations

from app.ai.bao.proposals import bao_proposal_registry
from app.ai.bao.references import reference_registry
from app.ai.bao.schemas import ReviewDelta, ReviewSet, review_row_from_admin
from app.ai.bao.skills.editor.prepare_review_change.handler import prepare_review_change
from app.services import product_admin_service, review_admin_service
from tests.ai.bao.fakes import ctx, deps, detail, product_set, review_row


def _refs(deps_value, *, review: object | None = None):
    product = reference_registry.register(
        kind="product_set", owner=deps_value.owner_scope, payload=product_set([42])
    )
    review_ref = None
    if review is not None:
        review_ref = reference_registry.register(
            kind="review_set",
            owner=deps_value.owner_scope,
            payload=ReviewSet(items=[review_row_from_admin(review)]),
        ).ref
    return product.ref, review_ref


def _patch(monkeypatch, review: object):
    monkeypatch.setattr(
        product_admin_service,
        "get_product_detail",
        lambda db, product_id: detail(product_id),
    )
    monkeypatch.setattr(
        review_admin_service, "_load_review", lambda db, review_id: object()
    )
    monkeypatch.setattr(review_admin_service, "serialize", lambda row: review)


def test_customer_rating_cannot_be_changed(monkeypatch) -> None:
    review = review_row(17, source="user", rating=2)
    _patch(monkeypatch, review)
    deps_value = deps()
    product_ref, review_ref = _refs(deps_value, review=review)
    result = prepare_review_change(
        ctx(deps_value),
        "update",
        product_ref=product_ref,
        review_ref=review_ref,
        fields=ReviewDelta(rating=5),
    )
    assert result.status == "forbidden"
    assert result.warnings == ["customer_review_content_is_read_only"]
    assert result.data.proposal is None


def test_shop_reply_on_customer_review_is_allowed(monkeypatch) -> None:
    review = review_row(17, source="user", reply=None)
    _patch(monkeypatch, review)
    deps_value = deps()
    product_ref, review_ref = _refs(deps_value, review=review)
    result = prepare_review_change(
        ctx(deps_value),
        "update",
        product_ref=product_ref,
        review_ref=review_ref,
        fields=ReviewDelta(store_reply="Спасибо за отзыв, передали в разработку"),
    )
    assert result.status == "ok"
    changes = {change.field: change for change in result.data.proposal.changes}
    assert "store_reply" in changes
    assert "rating" not in changes
    record = bao_proposal_registry.get(
        result.data.proposal.proposal_id, deps_value.owner_scope
    )
    assert record is not None
    assert record.after["review:17"]["rating"] == 2


def test_administrative_review_can_be_edited(monkeypatch) -> None:
    review = review_row(18, source="admin", body="Обзор от магазина")
    _patch(monkeypatch, review)
    deps_value = deps()
    product_ref, review_ref = _refs(deps_value, review=review)
    result = prepare_review_change(
        ctx(deps_value),
        "update",
        product_ref=product_ref,
        review_ref=review_ref,
        fields=ReviewDelta(body="Обновлённый обзор от магазина"),
    )
    assert result.status == "ok"
    assert [change.field for change in result.data.proposal.changes] == ["body"]


def test_new_administrative_review_requires_author_rating_and_body(monkeypatch) -> None:
    review = review_row(19, source="admin")
    _patch(monkeypatch, review)
    deps_value = deps()
    product_ref, _ = _refs(deps_value)
    result = prepare_review_change(
        ctx(deps_value),
        "create",
        product_ref=product_ref,
        fields=ReviewDelta(author_name="Магазин"),
    )
    assert result.status == "needs_input"
    assert set(result.missing_fields) == {"rating", "body"}
