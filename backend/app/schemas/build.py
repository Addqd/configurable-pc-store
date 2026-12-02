"""Validated saved-build input/output models."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.schemas.catalog import ProductDetailOut

VALID_SLOTS = ("cpu", "mobo", "gpu", "ram", "storage", "psu", "case", "cooling")
Slot = Literal["cpu", "mobo", "gpu", "ram", "storage", "psu", "case", "cooling"]
Status = Literal["compatible", "incompatible", "unknown"]


class BuildItemOut(BaseModel):
    slot: str
    product_id: int
    product_name: str
    product_slug: str
    price: Decimal


class BuildItemCreate(BaseModel):
    slot: Slot
    product_id: int = Field(gt=0)


class BuildItemUpdate(BaseModel):
    product_id: int = Field(gt=0)


class SavedBuildOut(BaseModel):
    id: int
    user_id: int
    name: str
    description: str
    image_url: str | None = None
    version: int
    created_at: datetime
    updated_at: datetime
    items: list[BuildItemOut] = Field(default_factory=list)


class SavedBuildCreate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=300)
    items: list[BuildItemCreate] = Field(default_factory=list, max_length=8)


class SavedBuildUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=300)
    items: list[BuildItemCreate] | None = Field(default=None, max_length=8)


class CompatibilityEvidence(BaseModel):
    """One characteristic that took part in a compatibility check.

    `value` is the stored native JSON value (``None`` when the product has no
    value for that code); `display_value` is the server rendering in the stored
    language. Clients localize from the structured fields, never by parsing
    `message`.
    """

    slot: str
    product_id: int
    product_name: str
    code: str
    name: str
    data_type: str
    unit: str | None = None
    value: Any = None
    display_value: str | None = None


class CompatibilityStatus(BaseModel):
    product_id: int
    product_name: str
    slot: str
    status: Status
    message: str | None = None
    details: list[CompatibilityEvidence] = Field(default_factory=list)


class BuildCompatibilityOut(BaseModel):
    build_id: int
    overall_status: Status
    items: list[CompatibilityStatus]


class BuildTotalOut(BaseModel):
    build_id: int
    total_price: Decimal
    item_count: int


class BuildUpdateItemsRequest(BaseModel):
    items: list[BuildItemCreate] = Field(max_length=8)


class BuildEditorItemOut(BaseModel):
    """One slot of a saved build as the configurator needs to reopen it.

    `product` is the regular `ProductDetailOut`, so the client reuses the same
    mapping as the catalog. It may carry `is_active=false` **only** through the
    owner-scoped editor endpoint (#14): a deactivated component stays visible and
    replaceable, but never becomes purchasable.
    """

    slot: Slot
    product: ProductDetailOut


class BuildEditorOut(BaseModel):
    """`GET /api/v1/builds/{build_id}/editor` response."""

    build_id: int
    items: list[BuildEditorItemOut] = Field(default_factory=list)
