"""Reusable fakes for isolated BAO tests (no database, no paid model calls)."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from typing import Any

from app.ai.bao.authorization import AdminIdentity
from app.ai.bao.dependencies import BAOBudget, BAODeps
from app.ai.bao.schemas import AdminProductCard, BaoChatContext, ProductSet


class FakeSession:
    """Tracked stand-in for one short-lived SQLAlchemy session."""

    def __init__(self, session_id: int = 1) -> None:
        self.session_id = session_id
        self.closed = False
        self.rolled_back = False

    def rollback(self) -> None:
        self.rolled_back = True

    def commit(self) -> None:  # pragma: no cover - only for symmetric fakes
        return None

    def close(self) -> None:
        self.closed = True

    def __getattr__(self, name: str) -> Any:
        if self.closed:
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


def admin(admin_id: int = 7, role: str = "admin") -> AdminIdentity:
    return AdminIdentity(id=admin_id, role=role, display_name="Admin Test")


def deps(
    *,
    session_factory: Any = None,
    identity: AdminIdentity | None = None,
    context: BaoChatContext | None = None,
) -> BAODeps:
    return BAODeps(
        admin=identity or admin(),
        locale="ru",
        run_id="run_bao_test",
        thread_id="thread_bao_test",
        context=context or BaoChatContext(),
        budget=BAOBudget(),
        session_factory=session_factory or RecordingSessionFactory(),
    )


def ctx(deps_value: BAODeps) -> Any:
    return SimpleNamespace(deps=deps_value)


def category(category_id: int = 1, slug: str = "storage", name: str = "Накопители"):
    return SimpleNamespace(id=category_id, slug=slug, name=name)


def product_type(type_id: int = 5, name: str = "SSD", slug: str = "ssd"):
    return SimpleNamespace(id=type_id, name=name, slug=slug)


def manufacturer(
    manufacturer_id: int = 3, name: str = "Samsung", slug: str = "samsung"
):
    return SimpleNamespace(id=manufacturer_id, name=name, slug=slug)


def summary(
    product_id: int = 42,
    *,
    name: str = "SSD Samsung 990 PRO 1 ТБ",
    sku: str | None = "SSD-990-PRO-1TB",
    price: str = "12990.00",
    stock: int = 10,
    active: bool = True,
    category_value: Any = None,
    product_type_value: Any = None,
    manufacturer_value: Any = None,
) -> Any:
    return SimpleNamespace(
        id=product_id,
        slug=f"product-{product_id}",
        sku=sku,
        name=name,
        price=Decimal(price),
        stock_quantity=stock,
        is_active=active,
        on_sale=False,
        category=category_value or category(),
        product_type=product_type_value or product_type(),
        manufacturer=manufacturer_value or manufacturer(),
        cover_image_url=f"/media/product-{product_id}.jpg",
        image_count=1,
        listed_at=datetime(2026, 1, 1, tzinfo=UTC).date(),
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
        updated_at=datetime(2026, 1, 2, tzinfo=UTC),
    )


def card(
    product_id: int = 42,
    *,
    name: str = "SSD Samsung 990 PRO 1 ТБ",
    sku: str | None = "SSD-990-PRO-1TB",
    price: str = "12990.00",
    stock: int = 10,
    active: bool = True,
) -> AdminProductCard:
    return AdminProductCard(
        product_id=product_id,
        slug=f"product-{product_id}",
        name=name,
        sku=sku,
        category_slug="storage",
        category_name="Накопители",
        product_type_name="SSD",
        manufacturer_name="Samsung",
        image_url=f"/media/product-{product_id}.jpg",
        price_rub=Decimal(price),
        stock_quantity=stock,
        is_active=active,
        on_sale=False,
        availability="in_stock" if active and stock > 0 else "out_of_stock",
    )


def product_set(ids: list[int]) -> ProductSet:
    return ProductSet(items=[card(pid) for pid in ids])


def detail(
    product_id: int = 42,
    *,
    name: str = "SSD Samsung 990 PRO 1 ТБ",
    price: str = "12990.00",
    stock: int = 10,
    active: bool = True,
    images: list[Any] | None = None,
    characteristics: list[Any] | None = None,
    updated_at: datetime | None = None,
) -> Any:
    base = summary(product_id, name=name, price=price, stock=stock, active=active)
    return SimpleNamespace(
        id=base.id,
        slug=base.slug,
        sku=base.sku,
        name=base.name,
        description="Описание",
        price=Decimal(price),
        stock_quantity=stock,
        color="Чёрный",
        graphics_chip_brand=None,
        characteristics=characteristics or [],
        on_sale=False,
        is_active=active,
        listed_at=base.listed_at,
        created_at=base.created_at,
        updated_at=updated_at or datetime(2026, 1, 2, 12, 0, tzinfo=UTC),
        category=base.category,
        product_type=base.product_type,
        manufacturer=base.manufacturer,
        images=images or [],
        cover_image_url=base.cover_image_url,
        average_rating=4.5,
        review_count=2,
    )


def review_row(
    review_id: int = 17,
    *,
    product_id: int = 42,
    source: str = "user",
    rating: int = 2,
    body: str = "Шумит под нагрузкой",
    published: bool = True,
    reply: str | None = None,
) -> Any:
    return SimpleNamespace(
        id=review_id,
        product_id=product_id,
        product_slug=f"product-{product_id}",
        product_name="SSD Samsung 990 PRO 1 ТБ",
        user_id=86 if source == "user" else None,
        source=source,
        author_name=None if source == "user" else "Магазин",
        reviewer_name="Покупатель" if source == "user" else "Магазин",
        rating=rating,
        body=body,
        is_published=published,
        store_reply=reply,
        displayed_at=datetime(2026, 11, 5, tzinfo=UTC),
        created_at=datetime(2026, 11, 5, tzinfo=UTC),
        updated_at=datetime(2026, 11, 6, tzinfo=UTC),
    )
