"""Reusable fakes for isolated UXO tests (no database, no paid model calls)."""

from __future__ import annotations

from decimal import Decimal
from types import SimpleNamespace
from typing import Any

from app.ai.uxo.schemas import (
    BuildSlots,
    BuildSnapshot,
    ProductReference,
    slots_signature,
)


def product(
    product_id: int,
    *,
    name: str | None = None,
    category: str = "gpu",
    price: str = "50000",
    stock: int = 5,
    active: bool = True,
    specs: list[str] | None = None,
) -> ProductReference:
    slug = f"product-{product_id}"
    return ProductReference(
        product_id=product_id,
        slug=slug,
        name=name or f"Product {product_id}",
        category_slug=category,
        category_name=category.upper(),
        product_type_name=category,
        manufacturer_name="TestBrand",
        image_url=f"/media/{slug}.jpg",
        price_rub=Decimal(price),
        short_specs=specs or ["8 GB", "Test spec"],
        is_active=active,
        availability=(
            "in_stock"
            if active and stock > 0
            else "out_of_stock"
            if active
            else "unknown"
        ),
        stock_quantity=stock,
        product_url=f"/products/{slug}",
    )


def snapshot(
    slots: dict[str, int | None] | None = None, *, owner: str = "guest"
) -> BuildSnapshot:
    base: dict[str, int | None] = {
        "cpu": None,
        "mobo": None,
        "gpu": None,
        "ram": None,
        "storage": None,
        "psu": None,
        "case": None,
        "cooling": None,
    }
    if slots:
        base.update(slots)
    return BuildSnapshot(
        slots=BuildSlots(**base),
        baseline_signature=slots_signature(base),
        owner_scope=owner,
    )


def deps(
    db: Any = None, *, user: Any = None, draft: BuildSnapshot | None = None
) -> Any:
    return SimpleNamespace(
        db=db,
        user=user,
        draft_snapshot=draft,
        locale="ru",
        run_id="run-test",
        owner_scope=f"user:{user.id}" if user else "guest",
    )


class FakeDb:
    """Minimal marker object accepted by monkeypatched service functions."""

    def __init__(self) -> None:
        self.scalars_called = False

    def scalars(self, *args: Any, **kwargs: Any):  # pragma: no cover - defensive
        raise AssertionError("Unexpected ORM query in isolated test")


def user(user_id: int) -> Any:
    return SimpleNamespace(id=user_id)


class FakeSession:
    """Tracked stand-in for one short-lived SQLAlchemy session."""

    def __init__(self, session_id: int = 1) -> None:
        self.session_id = session_id
        self.closed = False
        self.rolled_back = False
        self.used_after_close = False

    def rollback(self) -> None:
        self.rolled_back = True

    def close(self) -> None:
        self.closed = True

    def __getattr__(self, name: str) -> Any:
        if self.closed:
            self.used_after_close = True
            raise RuntimeError("session used after close")
        raise AttributeError(name)


class RecordingSessionFactory:
    """Session factory that returns a fresh tracked session for every call."""

    def __init__(self) -> None:
        self.sessions: list[FakeSession] = []

    def __call__(self) -> FakeSession:
        session = FakeSession(len(self.sessions) + 1)
        self.sessions.append(session)
        return session
