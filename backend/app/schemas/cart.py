"""Pydantic schemas for cart and orders API."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.build import BuildItemCreate

UnavailableReason = Literal[
    "inactive", "insufficient_stock", "missing", "invalid_build"
]


class CartProductInfo(BaseModel):
    """Minimal, typed product view of a cart line (#15).

    `is_active` and `stock_quantity` are part of the contract so the client can
    explain why a line cannot be bought instead of guessing from a zero price.
    This is a response DTO; no database column is added.
    """

    id: int
    slug: str
    name: str
    category: str
    specs: list[str] = []
    short_characteristics: list[dict[str, Any]] = []
    price: Decimal
    cover_image_url: str
    is_active: bool
    stock_quantity: int


class CartItemOut(BaseModel):
    id: int
    kind: str  # "product" or "custom_build"
    product_id: int | None = None
    saved_build_id: int | None = None
    product: CartProductInfo | None = None  # minimal product info
    build_snapshot: dict[str, Any] | None = None
    quantity: int
    unit_price: Decimal
    line_total: Decimal
    # Whether this line may be bought right now (#15). The line stays in the cart
    # and stays removable either way.
    is_available: bool = True
    unavailable_reason: UnavailableReason | None = None
    created_at: datetime
    updated_at: datetime


class CartOut(BaseModel):
    id: int
    items: list[CartItemOut] = []
    subtotal: Decimal
    item_count: int
    created_at: datetime
    updated_at: datetime


class CartAddProductRequest(BaseModel):
    product_id: int = Field(gt=0)
    quantity: int = Field(gt=0, default=1)


class BuyNowRequest(CartAddProductRequest):
    idempotency_key: UUID


class CartAddBuildRequest(BaseModel):
    """Add a saved build or a directly configured, never-saved build.

    Exactly one source is required: `saved_build_id` for an existing private
    saved build, or `items` for a configuration submitted from the configurator.

    `expected_items` optionally accompanies `saved_build_id`: it is the exact
    configuration the user verified in the configurator. The service compares it
    with the stored selections and refuses a stale one, so an outdated saved
    build is never silently added instead of what the user checked.
    """

    saved_build_id: int | None = Field(default=None, gt=0)
    expected_items: list[BuildItemCreate] | None = Field(default=None, max_length=8)
    items: list[BuildItemCreate] | None = Field(default=None, max_length=8)
    quantity: int = Field(gt=0, default=1)

    @model_validator(mode="after")
    def _exactly_one_source(self) -> CartAddBuildRequest:
        if (self.saved_build_id is None) == (self.items is None):
            raise ValueError(
                "Provide either saved_build_id or the selected component items"
            )
        if self.expected_items is not None and self.saved_build_id is None:
            raise ValueError("expected_items requires saved_build_id")
        return self


class CartUpdateQuantityRequest(BaseModel):
    quantity: int = Field(gt=0)


class CartItemSnapshot(BaseModel):
    kind: str
    product_id: int | None = None
    saved_build_id: int | None = None
    sku_snapshot: str | None = None
    name_snapshot: str
    image_url_snapshot: str | None = None
    unit_price: Decimal
    quantity: int
    specs_snapshot: list[Any] = []
    components_snapshot: list[dict[str, Any]] | None = None


class OrderItemOut(BaseModel):
    id: int
    kind: str
    product_id: int | None = None
    saved_build_id: int | None = None
    sku_snapshot: str | None = None
    name_snapshot: str
    image_url_snapshot: str | None = None
    unit_price: Decimal
    quantity: int
    line_total: Decimal | None = None
    specs_snapshot: list[Any] = []
    components_snapshot: list[dict[str, Any]] | None = None


class OrderOut(BaseModel):
    id: int
    user_id: int
    status: str
    total_amount: Decimal
    item_count: int
    items: list[OrderItemOut] = []
    created_at: datetime


class ExpectedCartLine(BaseModel):
    """One line of the cart the client confirmed, as it was displayed (#16).

    Comparing the total alone would accept a cart whose two lines changed in
    compensating directions or whose composition was replaced by an equal sum.
    """

    model_config = ConfigDict(extra="forbid")

    cart_item_id: int = Field(gt=0)
    quantity: int = Field(gt=0)
    unit_price: Decimal = Field(ge=0, max_digits=12, decimal_places=2)


class CheckoutRequest(BaseModel):
    """The displayed quote the user is confirming (#16).

    `expected_total` and `expected_lines` come straight from the last successful
    `GET /api/v1/cart`; the server re-prices the cart under row locks and refuses
    the checkout when anything the user saw has moved.
    """

    model_config = ConfigDict(extra="forbid")

    expected_total: Decimal = Field(ge=0, max_digits=12, decimal_places=2)
    expected_lines: list[ExpectedCartLine] = Field(default_factory=list, max_length=200)

    @field_validator("expected_total")
    @classmethod
    def _finite_total(cls, value: Decimal) -> Decimal:
        if not value.is_finite():
            raise ValueError("expected_total must be a finite amount")
        return value


class CheckoutResponse(BaseModel):
    order: OrderOut
