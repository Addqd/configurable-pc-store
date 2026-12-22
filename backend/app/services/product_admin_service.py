"""Product administration: validated CRUD, automatic SKU/slug, characteristics."""

from __future__ import annotations

import re
import secrets
from datetime import UTC, date, datetime, timedelta
from typing import Any, cast

from fastapi import UploadFile
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.models import Category, Manufacturer, Product, ProductType, Review, User
from app.schemas.admin_products import (
    AdminPaginatedProductsOut,
    AdminProductCreate,
    AdminProductDetailOut,
    AdminProductImageOut,
    AdminProductSummaryOut,
    AdminProductUpdate,
    CharacteristicDataType,
    CharacteristicDefinitionOut,
    CharacteristicDefinitionsOut,
    CharacteristicDimensionsIn,
    CharacteristicEditor,
    CharacteristicEditorLimitsOut,
    CharacteristicNumericIn,
    CharacteristicOptionOut,
    DesiredGalleryItem,
    FullProductCreateMetadata,
    FullProductUpdateMetadata,
    ProductFormOptionsOut,
    ProductTypeWithCategoryOut,
)
from app.schemas.catalog import (
    CategoryOut,
    CharacteristicValueOut,
    ManufacturerOut,
    ProductTypeOut,
)
from app.services import (
    cache_invalidation,
    event_service,
    product_image_service,
    spec_service,
)
from app.services import catalog as catalog_service
from app.services.errors import ConflictError, InvalidInputError, NotFoundError
from app.services.product_image_service import normalize_media_url
from app.services.sql_utils import like_pattern

_NON_ALNUM = re.compile(r"[^A-Za-z0-9]+")

_TRANSLIT = {
    "а": "a",
    "б": "b",
    "в": "v",
    "г": "g",
    "д": "d",
    "е": "e",
    "ё": "e",
    "ж": "zh",
    "з": "z",
    "и": "i",
    "й": "y",
    "к": "k",
    "л": "l",
    "м": "m",
    "н": "n",
    "о": "o",
    "п": "p",
    "р": "r",
    "с": "s",
    "т": "t",
    "у": "u",
    "ф": "f",
    "х": "h",
    "ц": "ts",
    "ч": "ch",
    "ш": "sh",
    "щ": "sch",
    "ъ": "",
    "ы": "y",
    "ь": "",
    "э": "e",
    "ю": "yu",
    "я": "ya",
}

ORDER_BY: dict[str, tuple[Any, ...]] = {
    "created_desc": (Product.created_at.desc(), Product.id.desc()),
    "created_asc": (Product.created_at.asc(), Product.id.asc()),
    "updated_desc": (Product.updated_at.desc(), Product.id.desc()),
    "updated_asc": (Product.updated_at.asc(), Product.id.asc()),
    "name_asc": (func.lower(Product.name).asc(), Product.id.asc()),
    "name_desc": (func.lower(Product.name).desc(), Product.id.desc()),
    "price_asc": (Product.price.asc(), Product.id.asc()),
    "price_desc": (Product.price.desc(), Product.id.desc()),
    "stock_asc": (Product.stock_quantity.asc(), Product.id.asc()),
    "stock_desc": (Product.stock_quantity.desc(), Product.id.desc()),
    "id_asc": (Product.id.asc(),),
    "id_desc": (Product.id.desc(),),
}
DEFAULT_SORT = "created_desc"


def touch_product(db: Session, product: Product) -> None:
    """Advance `Product.updated_at` on a real change, monotonically.

    `updated_at` is the optimistic-concurrency version exposed by
    `AdminProductDetailOut` (#4), so it must strictly increase on every real
    write and must never move on a no-op. Callers own the `Product` row lock and
    call this exactly once at the end of the mutating operation (#5).

    `max(now, old + 1µs)` keeps the version monotonic even when two writes land
    inside the same clock tick or the database clock lags behind Python's.
    """
    previous = product.updated_at
    now = datetime.now(UTC)
    if previous is None:
        # Only reachable for an unflushed instance; the column is NOT NULL.
        product.updated_at = now
    else:
        product.updated_at = max(
            now, previous.astimezone(UTC) + timedelta(microseconds=1)
        )
    db.flush()


def _category_out(category: Category) -> CategoryOut:
    return CategoryOut(
        id=category.id,
        slug=category.slug,
        name=category.name,
        sort_order=category.sort_order,
    )


def _type_out(product_type: ProductType) -> ProductTypeOut:
    return ProductTypeOut(
        id=product_type.id,
        category_id=product_type.category_id,
        slug=product_type.slug,
        name=product_type.name,
    )


def _manufacturer_out(manufacturer: Manufacturer) -> ManufacturerOut:
    return ManufacturerOut(
        id=manufacturer.id, slug=manufacturer.slug, name=manufacturer.name
    )


def _sorted_images(product: Product) -> list[AdminProductImageOut]:
    rows = sorted(product.images, key=lambda image: (image.sort_order, image.id))
    return [
        AdminProductImageOut(
            id=row.id,
            url=normalize_media_url(row.image_url),
            alt_text=row.alt_text,
            sort_order=row.sort_order,
            is_cover=index == 0,
        )
        for index, row in enumerate(rows)
    ]


def _cover_url(product: Product) -> str:
    return catalog_service._images(product)[1]


def _summary(product: Product) -> AdminProductSummaryOut:
    return AdminProductSummaryOut(
        id=product.id,
        slug=product.slug,
        sku=product.sku,
        name=product.name,
        price=product.price,
        stock_quantity=product.stock_quantity,
        is_active=product.is_active,
        on_sale=product.on_sale,
        category=_category_out(product.product_type.category),
        product_type=_type_out(product.product_type),
        manufacturer=_manufacturer_out(product.manufacturer),
        cover_image_url=_cover_url(product),
        image_count=len(product.images),
        listed_at=product.listed_at,
        created_at=product.created_at,
        updated_at=product.updated_at,
    )


def _detail(db: Session, product: Product) -> AdminProductDetailOut:
    average, count = db.execute(
        select(func.avg(Review.rating), func.count(Review.id)).where(
            Review.product_id == product.id, Review.is_published.is_(True)
        )
    ).one()
    category_id = product.product_type.category.id
    definitions = spec_service.definitions_for_category(db, category_id)
    values = spec_service.values_for_product(db, product.id)
    return AdminProductDetailOut(
        id=product.id,
        slug=product.slug,
        sku=product.sku,
        name=product.name,
        description=product.description,
        price=product.price,
        stock_quantity=product.stock_quantity,
        color=product.color,
        graphics_chip_brand=product.graphics_chip_brand,
        characteristics=[
            CharacteristicValueOut(**row)
            for row in spec_service.serialize_definitions(definitions, values)
        ],
        on_sale=product.on_sale,
        is_active=product.is_active,
        listed_at=product.listed_at,
        created_at=product.created_at,
        updated_at=product.updated_at,
        category=_category_out(product.product_type.category),
        product_type=_type_out(product.product_type),
        manufacturer=_manufacturer_out(product.manufacturer),
        images=_sorted_images(product),
        cover_image_url=_cover_url(product),
        average_rating=round(float(average), 2) if average is not None else 0.0,
        review_count=int(count or 0),
    )


def load_product(db: Session, product_id: int) -> Product:
    product = db.scalar(
        select(Product)
        .where(Product.id == product_id)
        .options(
            selectinload(Product.images),
            selectinload(Product.product_type).selectinload(ProductType.category),
            selectinload(Product.manufacturer),
        )
    )
    if product is None:
        raise NotFoundError("Product not found")
    return product


def lock_product_for_gallery(db: Session, product_id: int) -> Product:
    """Lock the parent `Product` row and reload its gallery for a write (#23).

    Gallery writes are serialized on the parent row instead of on the existing
    `ProductImage` rows: an empty gallery has no child rows to lock, yet two
    concurrent first uploads would still read the same `_next_sort_order()` and
    collide on `uq_product_images_order`. The lock is held until the outermost
    commit, because `get_db_session()` owns that transaction.

    `refresh(..., ["images"])` runs *after* the lock: a relation already loaded
    earlier in the request would otherwise stay cached and stale.
    """
    product = db.scalar(
        select(Product)
        .where(Product.id == product_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if product is None:
        raise NotFoundError("Product not found")
    db.refresh(product, ["images"])
    return product


def _resolve_type(db: Session, product_type_id: int) -> ProductType:
    product_type = db.get(ProductType, product_type_id)
    if product_type is None:
        raise InvalidInputError("Unknown product type")
    return product_type


def _resolve_manufacturer(db: Session, manufacturer_id: int) -> Manufacturer:
    manufacturer = db.get(Manufacturer, manufacturer_id)
    if manufacturer is None:
        raise InvalidInputError("Unknown manufacturer")
    return manufacturer


def slugify(value: str) -> str:
    """Transliterate a display name into a stable, URL-safe slug."""
    lowered = value.strip().lower()
    transliterated = "".join(_TRANSLIT.get(char, char) for char in lowered)
    slug = _NON_ALNUM.sub("-", transliterated).strip("-")
    return slug[:170].strip("-") or "product"


def unique_slug(db: Session, base: str, exclude_id: int | None = None) -> str:
    root = slugify(base)[:160]
    candidate = root
    counter = 2
    while True:
        statement = select(Product.id).where(Product.slug == candidate)
        if exclude_id is not None:
            statement = statement.where(Product.id != exclude_id)
        if db.scalar(statement) is None:
            return candidate
        candidate = f"{root}-{counter}"
        counter += 1


def _type_prefix(value: str, length: int) -> str:
    cleaned = _NON_ALNUM.sub("", value.upper())
    return cleaned[:length] or "PC"


def generate_sku(db: Session, category_slug: str, manufacturer_slug: str) -> str:
    """Category and manufacturer prefix plus a random hexadecimal suffix.

    The category carries the readable prefix; product type slugs are generated as
    `type-<hash>` by the seeder, so using one would make every SKU start with
    `TYPE`.
    """
    base = f"{_type_prefix(category_slug, 4)}-{_type_prefix(manufacturer_slug, 3)}"
    for _ in range(12):
        candidate = f"{base}-{secrets.token_hex(3).upper()}"
        if db.scalar(select(Product.id).where(Product.sku == candidate)) is None:
            return candidate
    raise ConflictError("Could not generate a unique SKU")


def _assert_sku_free(db: Session, sku: str, exclude_id: int | None = None) -> None:
    statement = select(Product.id).where(Product.sku == sku)
    if exclude_id is not None:
        statement = statement.where(Product.id != exclude_id)
    if db.scalar(statement) is not None:
        raise ConflictError("SKU already exists")


def _assert_slug_free(db: Session, slug: str, exclude_id: int | None = None) -> None:
    statement = select(Product.id).where(Product.slug == slug)
    if exclude_id is not None:
        statement = statement.where(Product.id != exclude_id)
    if db.scalar(statement) is not None:
        raise ConflictError("Slug already exists")


def _submitted_characteristics(
    data: AdminProductCreate | AdminProductUpdate,
) -> list[spec_service.CharacteristicSubmission]:
    """Translate the validated payload into service submissions.

    Dictionary picks keep their explicit option ids and quantities; a dimensions
    entry keeps its three measurements; an editable numeric field keeps its plain
    decimal string, which the service validates against the field policy. Nothing
    is coerced by guessing.
    """
    items = getattr(data, "characteristics", None)
    if items is None:
        return []
    submissions: list[spec_service.CharacteristicSubmission] = []
    for item in items:
        if isinstance(item, CharacteristicDimensionsIn):
            submissions.append(
                spec_service.CharacteristicSubmission(
                    code=item.code, dimensions=item.dimensions
                )
            )
        elif isinstance(item, CharacteristicNumericIn):
            submissions.append(
                spec_service.CharacteristicSubmission(
                    code=item.code, numeric_value=item.numeric_value
                )
            )
        else:
            submissions.append(
                spec_service.CharacteristicSubmission(
                    code=item.code,
                    options=tuple(
                        spec_service.OptionSelection(
                            option_id=option.option_id, quantity=option.quantity
                        )
                        for option in item.options
                    ),
                )
            )
    return submissions


def list_products(
    db: Session,
    *,
    page: int = 1,
    page_size: int = 20,
    q: str | None = None,
    product_id: int | None = None,
    category: str | None = None,
    product_type: str | None = None,
    manufacturer: str | None = None,
    status: str = "all",
    sort: str = DEFAULT_SORT,
) -> AdminPaginatedProductsOut:
    statement = select(Product.id)
    if product_id is not None:
        statement = statement.where(Product.id == product_id)
    if q and q.strip():
        pattern = like_pattern(q)
        statement = statement.where(
            or_(
                Product.name.ilike(pattern, escape="\\"),
                Product.sku.ilike(pattern, escape="\\"),
                Product.slug.ilike(pattern, escape="\\"),
            )
        )
    if category or product_type or manufacturer:
        statement = statement.join(Product.product_type).join(ProductType.category)
        if category:
            statement = statement.where(Category.slug == category)
        if product_type:
            statement = statement.where(ProductType.slug == product_type)
        if manufacturer:
            statement = statement.join(Product.manufacturer)
            statement = statement.where(Manufacturer.slug == manufacturer)
    if status == "active":
        statement = statement.where(Product.is_active.is_(True))
    elif status == "inactive":
        statement = statement.where(Product.is_active.is_(False))

    total = int(db.scalar(select(func.count()).select_from(statement.subquery())) or 0)
    order_by = ORDER_BY.get(sort, ORDER_BY[DEFAULT_SORT])
    ids = list(
        db.scalars(
            statement.order_by(*order_by)
            .limit(page_size)
            .offset((page - 1) * page_size)
        ).all()
    )
    products: dict[int, Product] = {}
    if ids:
        rows = db.scalars(
            select(Product)
            .where(Product.id.in_(ids))
            .options(
                selectinload(Product.images),
                selectinload(Product.product_type).selectinload(ProductType.category),
                selectinload(Product.manufacturer),
            )
        ).all()
        products = {product.id: product for product in rows}
    return AdminPaginatedProductsOut(
        items=[_summary(products[pid]) for pid in ids if pid in products],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=max(1, (total + page_size - 1) // page_size),
    )


def get_product_detail(db: Session, product_id: int) -> AdminProductDetailOut:
    return _detail(db, load_product(db, product_id))


def get_products_by_ids(
    db: Session, product_ids: list[int]
) -> tuple[list[AdminProductSummaryOut], list[int]]:
    """Bounded batch lookup of known ids that preserves the requested order.

    One query for any number of ids; ids that no longer exist are reported back
    instead of being silently replaced by a neighbour.
    """
    wanted = list(dict.fromkeys(int(pid) for pid in product_ids if int(pid) > 0))[:50]
    if not wanted:
        return [], []
    rows = db.scalars(
        select(Product)
        .where(Product.id.in_(wanted))
        .options(
            selectinload(Product.images),
            selectinload(Product.product_type).selectinload(ProductType.category),
            selectinload(Product.manufacturer),
        )
    ).all()
    found = {product.id: product for product in rows}
    ordered = [_summary(found[pid]) for pid in wanted if pid in found]
    missing = [pid for pid in wanted if pid not in found]
    return ordered, missing


def create_product(
    db: Session, actor: User, data: AdminProductCreate
) -> AdminProductDetailOut:
    product_type = _resolve_type(db, data.product_type_id)
    manufacturer = _resolve_manufacturer(db, data.manufacturer_id)
    definitions, values = spec_service.validate_values(
        db,
        product_type.category_id,
        _submitted_characteristics(data),
    )
    sku = data.sku or generate_sku(db, product_type.category.slug, manufacturer.slug)
    if data.sku:
        _assert_sku_free(db, sku)
    slug = data.slug or unique_slug(db, data.name)
    if data.slug:
        _assert_slug_free(db, slug)

    product = Product(
        product_type_id=product_type.id,
        manufacturer_id=manufacturer.id,
        slug=slug,
        sku=sku,
        name=data.name,
        description=data.description,
        price=data.price,
        stock_quantity=data.stock_quantity,
        color=data.color,
        graphics_chip_brand=data.graphics_chip_brand,
        on_sale=data.on_sale,
        is_active=data.is_active,
        listed_at=data.listed_at or date.today(),
    )
    db.add(product)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        event_service.record_failure(
            db,
            category=event_service.CATEGORY_CATALOG,
            event_type="catalog.product_created",
            actor=actor,
            reason="SKU or slug conflict",
            details={"name": data.name},
        )
        raise ConflictError("SKU or slug already exists") from None
    spec_service.replace_values(db, product.id, definitions, values)
    # Post-commit invalidation: catalog pages, filters, suggestions,
    # recommendations, this product's detail and the characteristic dictionary
    # rows the write may have inserted.
    cache_invalidation.catalog_changed(db)
    cache_invalidation.product_options_changed(db)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_CATALOG,
        event_type="catalog.product_created",
        actor=actor,
        target_type="product",
        target_id=product.id,
        details={"name": product.name, "sku": product.sku, "slug": product.slug},
    )
    db.refresh(product)
    return _detail(db, load_product(db, product.id))


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def check_version(product: Product, expected_updated_at: datetime | None) -> None:
    """Refuse an edit that was prepared against an older version (#4).

    Called *after* the row lock, so the value compared is the committed one and
    the loser of a race cannot overwrite the winner.
    """
    if expected_updated_at is None:
        return
    if _utc(product.updated_at) != _utc(expected_updated_at):
        raise ConflictError(
            "The product was changed by someone else; reload it and try again"
        )


def _apply_product_fields(
    db: Session, product: Product, data: AdminProductUpdate
) -> list[str]:
    """Apply the validated field and characteristic changes in place.

    Returns the names of the values that actually changed. Reporting the diff lets
    the caller decide whether the version must advance, so the unified save (#2)
    can advance it exactly once after the gallery is written too.
    """
    provided = data.model_fields_set
    changed: list[str] = []

    target_type: ProductType | None = None
    original_category_id = product.product_type.category.id
    if "product_type_id" in provided and data.product_type_id is not None:
        target_type = _resolve_type(db, data.product_type_id)
        if target_type.id != product.product_type_id:
            product.product_type_id = target_type.id
            changed.append("product_type_id")
    if "manufacturer_id" in provided and data.manufacturer_id is not None:
        manufacturer = _resolve_manufacturer(db, data.manufacturer_id)
        if manufacturer.id != product.manufacturer_id:
            product.manufacturer_id = manufacturer.id
            changed.append("manufacturer_id")
    if "name" in provided and data.name is not None and data.name != product.name:
        product.name = data.name
        changed.append("name")
    if (
        "description" in provided
        and data.description is not None
        and data.description != product.description
    ):
        product.description = data.description
        changed.append("description")
    if "price" in provided and data.price is not None and data.price != product.price:
        product.price = data.price
        changed.append("price")
    if (
        "stock_quantity" in provided
        and data.stock_quantity is not None
        and data.stock_quantity != product.stock_quantity
    ):
        product.stock_quantity = data.stock_quantity
        changed.append("stock_quantity")
    for field in ("color", "graphics_chip_brand"):
        if field in provided and getattr(data, field) != getattr(product, field):
            setattr(product, field, getattr(data, field))
            changed.append(field)
    for field in ("on_sale", "is_active", "listed_at"):
        if field not in provided:
            continue
        value = getattr(data, field)
        if value is None:
            continue
        if value != getattr(product, field):
            setattr(product, field, value)
            changed.append(field)
    if "sku" in provided:
        sku = data.sku
        if sku != product.sku:
            if sku is not None:
                _assert_sku_free(db, sku, exclude_id=product.id)
            product.sku = sku
            changed.append("sku")
    if "slug" in provided and data.slug is not None and data.slug != product.slug:
        _assert_slug_free(db, data.slug, exclude_id=product.id)
        product.slug = data.slug
        changed.append("slug")

    # Characteristics are category-scoped: a product-type change may move the
    # product into another category, so the definitions of the *target* category
    # are authoritative here, not the relation still cached on the instance.
    category_id = (
        target_type.category_id if target_type is not None else original_category_id
    )
    category_changed = category_id != original_category_id
    # Option identifiers belong to one definition, so a stored selection can only
    # be carried over while the product stays inside its category. After a change
    # every stored code needs an explicit replacement or removal.
    if (
        category_changed
        or "characteristics" in provided
        or "remove_characteristics" in provided
    ):
        definitions, values = spec_service.validate_values(
            db,
            category_id,
            _submitted_characteristics(data),
            spec_service.values_for_product(db, product.id),
            data.remove_characteristics or [],
            carry_over=not category_changed,
        )
        spec_service.replace_values(db, product.id, definitions, values)
        changed.append("characteristics")

    return changed


def update_product(
    db: Session,
    actor: User,
    product_id: int,
    data: AdminProductUpdate,
    expected_updated_at: datetime | None = None,
) -> AdminProductDetailOut:
    """Legacy partial update, still protected by the optimistic precondition (#4).

    The row is locked before anything is read for comparison, so a stale edit is
    rejected with 409 instead of silently overwriting a concurrent change.
    """
    product = lock_product_for_gallery(db, product_id)
    check_version(product, expected_updated_at)
    changed = _apply_product_fields(db, product, data)
    if not changed:
        # A no-op PATCH is not a change: the version must stay put (#5).
        return _detail(db, product)
    return _commit_product_update(db, actor, product, changed)


def _commit_product_update(
    db: Session, actor: User, product: Product, changed: list[str]
) -> AdminProductDetailOut:
    """Bump the version, journal the change and return the fresh detail."""
    try:
        touch_product(db, product)
    except IntegrityError:
        db.rollback()
        event_service.record_failure(
            db,
            category=event_service.CATEGORY_CATALOG,
            event_type="catalog.product_updated",
            actor=actor,
            target_type="product",
            target_id=product.id,
            reason="SKU or slug conflict",
        )
        raise ConflictError("SKU or slug already exists") from None
    # A product edit can change `is_active` (see `_apply_product_fields`), and the
    # gallery endpoint caches its 404 decision inside the loader, so the gallery
    # generation moves whenever activity changes. Ordinary edits leave it alone.
    cache_invalidation.catalog_changed(db, product_images="is_active" in changed)
    cache_invalidation.product_options_changed(db)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_CATALOG,
        event_type="catalog.product_updated",
        actor=actor,
        target_type="product",
        target_id=product.id,
        details={"name": product.name, "changed_fields": changed},
    )
    db.refresh(product)
    return _detail(db, load_product(db, product.id))


def deactivate_product(
    db: Session,
    actor: User,
    product_id: int,
    expected_updated_at: datetime | None = None,
) -> None:
    # The lock makes deactivation serialize with an open edit form and with the
    # gallery writes, and the version moves so a stale editor detects it (#4, #5).
    product = lock_product_for_gallery(db, product_id)
    check_version(product, expected_updated_at)
    if not product.is_active:
        # Idempotent soft delete: no business change, therefore no duplicate event.
        return
    product.is_active = False
    # Deactivation is a real Product change, so the optimistic version moves. The
    # gallery generation moves with it: the activity check lives inside the gallery
    # loader, which a cache HIT would otherwise skip, so an inactive product would
    # keep answering 200 instead of 404.
    touch_product(db, product)
    cache_invalidation.catalog_changed(db, product_images=True)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_CATALOG,
        event_type="catalog.product_deactivated",
        actor=actor,
        target_type="product",
        target_id=product.id,
        details={"name": product.name, "sku": product.sku},
    )


def _validate_desired_gallery(
    gallery: list[DesiredGalleryItem], uploads: list[UploadFile]
) -> None:
    """Reject malformed gallery/upload pairings before anything is written (#2).

    The `upload_index` values must cover exactly `0..len(uploads)-1` with no gaps
    and no repeats: an unreferenced file or a dangling reference is a client bug
    that must not leave a half-applied gallery behind.
    """
    indices = sorted(
        item.require_upload_index() for item in gallery if item.kind == "new"
    )
    if indices != list(range(len(uploads))):
        raise InvalidInputError(
            "Every uploaded file must be referenced exactly once by upload_index"
        )
    existing = [item.require_image_id() for item in gallery if item.kind == "existing"]
    if len(set(existing)) != len(existing):
        raise InvalidInputError("Duplicate image_id in gallery")


def create_product_full(
    db: Session,
    actor: User,
    payload: FullProductCreateMetadata,
    uploads: list[UploadFile],
) -> AdminProductDetailOut:
    """Create product, characteristics and gallery in one transaction (#2).

    The endpoint does not answer 201 before every stage succeeded: the product row,
    every upload and the final order all belong to the request transaction, and
    `get_db_session()` rolls the whole unit back on any error.
    """
    _validate_desired_gallery(payload.gallery, uploads)
    detail = create_product(db, actor, payload.product)
    product = load_product(db, detail.id)
    ordered: list[int] = []
    for item in payload.gallery:
        stored = product_image_service.save_upload(
            db,
            actor,
            product,
            uploads[item.require_upload_index()],
            item.alt_text,
            touch=False,
        )
        ordered.append(stored.id)
    if ordered:
        product_image_service.reorder_images(db, actor, product, ordered)
    return _detail(db, load_product(db, product.id))


def update_product_full(
    db: Session,
    actor: User,
    product_id: int,
    payload: FullProductUpdateMetadata,
    uploads: list[UploadFile],
) -> AdminProductDetailOut:
    """Save fields, characteristics and gallery as one atomic edit (#2, #4, #23).

    Order matters for the existing unique `(product_id, sort_order)` index: obsolete
    rows are deleted and flushed first, new files are appended with the ordinary
    next order, and only then does the two-phase `reorder_images` apply the target
    order. The version advances exactly once, at the end.
    """
    _validate_desired_gallery(payload.gallery, uploads)
    # Same lock as every other gallery write, taken once and held to the commit.
    product = lock_product_for_gallery(db, product_id)
    check_version(product, payload.expected_updated_at)

    current = {row.id for row in product.images}
    requested = [
        item.require_image_id() for item in payload.gallery if item.kind == "existing"
    ]
    if set(requested) - current:
        # An id that belongs to another product is rejected before any mutation.
        raise InvalidInputError("Gallery references an image of another product")

    changed = _apply_product_fields(db, product, payload.product)

    removed = sorted(current - set(requested))
    for image_id in removed:
        product_image_service.delete_image(db, actor, product, image_id, touch=False)
    if removed:
        db.flush()
        db.refresh(product, ["images"])

    added: dict[int, int] = {}
    for item in payload.gallery:
        if item.kind != "new":
            continue
        stored = product_image_service.save_upload(
            db,
            actor,
            product,
            uploads[item.require_upload_index()],
            item.alt_text,
            touch=False,
        )
        added[item.require_upload_index()] = stored.id

    target = [
        item.require_image_id()
        if item.kind == "existing"
        else added[item.require_upload_index()]
        for item in payload.gallery
    ]
    reordered = False
    if target:
        db.refresh(product, ["images"])
        before = [
            row.id
            for row in sorted(product.images, key=lambda row: (row.sort_order, row.id))
        ]
        product_image_service.reorder_images(db, actor, product, target, touch=False)
        reordered = before != target

    if not changed and not removed and not added and not reordered:
        return _detail(db, load_product(db, product.id))
    return _commit_product_update(db, actor, product, changed or ["gallery"])


def form_options(db: Session) -> ProductFormOptionsOut:
    categories = db.scalars(
        select(Category)
        .options(selectinload(Category.product_types))
        .order_by(Category.sort_order, Category.id)
    ).all()
    manufacturers = db.scalars(
        select(Manufacturer).order_by(Manufacturer.name, Manufacturer.id)
    ).all()
    return ProductFormOptionsOut(
        categories=[
            ProductTypeWithCategoryOut(
                category=_category_out(category),
                product_types=[
                    _type_out(product_type)
                    for product_type in sorted(
                        category.product_types, key=lambda item: item.name
                    )
                ],
            )
            for category in categories
        ],
        manufacturers=[_manufacturer_out(item) for item in manufacturers],
    )


def characteristic_definitions(
    db: Session, category_id: int
) -> CharacteristicDefinitionsOut:
    """Category-scoped definitions and their dictionary, for the admin editor.

    Reachable only from the read-only admin GET
    (`GET /api/v1/admin/categories/{category_id}/characteristics`), so it may use the
    read-only characteristic caches: the definitions and the dictionary are shared
    between categories and change only when a product write inserts a new option,
    which `product_options_changed()` invalidates after the commit. The write path
    (`validate_values`, `replace_values`, `ensure_option`) keeps using the uncached
    loaders, so it always sees the rows of its own transaction.
    """
    category = db.get(Category, category_id)
    if category is None:
        raise InvalidInputError("Unknown category")
    definitions = spec_service.cached_definitions_for_category(db, category.id)
    dictionary = spec_service.cached_options(
        db, [definition.id for definition in definitions]
    )
    return CharacteristicDefinitionsOut(
        category_id=category.id,
        category_name=category.name,
        fields=[
            CharacteristicDefinitionOut(
                id=field["id"],
                code=field["code"],
                name=field["name"],
                data_type=cast(CharacteristicDataType, field["data_type"]),
                editor=cast(CharacteristicEditor, field["editor"]),
                unit=field["unit"],
                sort_order=field["sort_order"],
                is_required=field["is_required"],
                show_in_short=field["show_in_short"],
                show_in_details=field["show_in_details"],
                options=[
                    CharacteristicOptionOut(**option) for option in field["options"]
                ],
                limits=CharacteristicEditorLimitsOut(**field["limits"]),
            )
            for field in spec_service.serialize_definition_fields(
                definitions, dictionary
            )
        ],
    )
