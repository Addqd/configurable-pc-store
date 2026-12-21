"""Customer build cover selection: case photograph or constructor.png fallback."""

from types import SimpleNamespace

from app.services.build_service import (
    case_cover_url,
    resolve_build_cover_url,
    usable_cover_url,
)
from app.services.catalog import PLACEHOLDER_URL


def _product(pid: int, image_url: str | None) -> SimpleNamespace:
    images = (
        [SimpleNamespace(image_url=image_url, alt_text=None, sort_order=0, id=pid)]
        if image_url
        else []
    )
    return SimpleNamespace(id=pid, images=images)


def _build(image_url: str | None, items: list[SimpleNamespace]) -> SimpleNamespace:
    return SimpleNamespace(image_url=image_url, items=items)


def test_saved_build_uses_case_photograph_when_no_stored_cover() -> None:
    case_item = SimpleNamespace(slot="case", product=_product(7, "/media/case.png"))
    cpu_item = SimpleNamespace(slot="cpu", product=_product(1, "/media/cpu.png"))
    assert (
        resolve_build_cover_url(_build(None, [cpu_item, case_item]))
        == "/media/case.png"
    )


def test_saved_build_without_case_or_with_placeholder_returns_none() -> None:
    cpu_item = SimpleNamespace(slot="cpu", product=_product(1, "/media/cpu.png"))
    assert resolve_build_cover_url(_build(None, [cpu_item])) is None
    # A case without a usable photograph (placeholder) is not a cover.
    case_item = SimpleNamespace(slot="case", product=_product(7, None))
    assert resolve_build_cover_url(_build(None, [case_item])) is None
    # Stored placeholder never leaks as a customer build cover.
    assert resolve_build_cover_url(_build(PLACEHOLDER_URL, [case_item])) is None


def test_obsolete_stored_cover_never_overrides_the_selected_case() -> None:
    # The saved configuration now holds a different case: the old stored image
    # no longer describes the build and must not override the selected case.
    case_item = SimpleNamespace(slot="case", product=_product(7, "/media/case.png"))
    assert (
        resolve_build_cover_url(_build("/media/old-case-cover.png", [case_item]))
        == "/media/case.png"
    )
    # Without a case (or with an unusable case photo) the answer is None so the
    # client shows constructor.png; an obsolete stored image is not a cover.
    cpu_item = SimpleNamespace(slot="cpu", product=_product(1, "/media/cpu.png"))
    assert (
        resolve_build_cover_url(_build("/media/old-case-cover.png", [cpu_item])) is None
    )
    assert (
        resolve_build_cover_url(
            _build(
                "/media/old-case-cover.png",
                [SimpleNamespace(slot="case", product=_product(7, None))],
            )
        )
        is None
    )


def test_cart_snapshot_case_cover_rule() -> None:
    assert (
        case_cover_url([("case", _product(7, "/media/case.png"))]) == "/media/case.png"
    )
    assert case_cover_url([("cpu", _product(1, "/media/cpu.png"))]) is None
    assert case_cover_url([("case", _product(7, None))]) is None
    assert usable_cover_url(PLACEHOLDER_URL) is None


def test_checkout_captures_case_photo_into_immutable_order_snapshot() -> None:
    from app.services.cart_service import _checkout_build_cover

    item = SimpleNamespace(
        build_snapshot={
            "components": [
                {"slot": "case", "product_id": 7, "product_name": "Case", "price": "1"}
            ]
        }
    )
    locked = {7: _product(7, "/media/case.png")}
    captured = _checkout_build_cover(item, locked)
    assert captured == "/media/case.png"

    # A later saved-build edit cannot rewrite the historical order image: the
    # checkout snapshot stores the value captured at purchase time.
    locked_later = {7: _product(7, "/media/other-case.png")}
    assert captured == "/media/case.png"
    assert _checkout_build_cover(item, locked_later) == "/media/other-case.png"

    # No usable case photograph -> None (client shows constructor.png fallback).
    assert _checkout_build_cover(item, {7: _product(7, None)}) is None
