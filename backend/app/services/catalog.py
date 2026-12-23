"""PostgreSQL catalog queries, independent per-product images and review counts.

Customer-facing specifications come from the normalized
`characteristics` / `product_characteristics` tables: catalog cards use the
definitions flagged `show_in_short`, product pages use `show_in_details`, both in
`sort_order`. Definitions and values are bulk-loaded for the whole page, so the
number of queries stays constant regardless of page size.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from urllib.parse import urlsplit

from pydantic import TypeAdapter
from sqlalchemy import case, func, literal, or_, select, text
from sqlalchemy.orm import Session, joinedload, selectinload

from app.core import cache
from app.models import Category, Favorite, Manufacturer, Product, ProductType, Review
from app.schemas.catalog import (
    CategoryOut,
    CharacteristicValueOut,
    FilterOptionsOut,
    ManufacturerOut,
    PaginatedProductsOut,
    ProductDetailOut,
    ProductImageOut,
    ProductSummaryOut,
    ProductTypeOut,
    SearchSuggestionOut,
)
from app.services import cache_policy, spec_service
from app.services.product_image_service import normalize_media_url

PLACEHOLDER_URL = "/api/v1/assets/product-placeholder.jpg"

# One adapter per cached response model. Pydantic produces and re-validates the
# JSON, so `Decimal` prices, dates, timestamps and nested DTOs are preserved
# exactly and a payload that does not validate is treated as a miss.
_PAGINATED_ADAPTER: TypeAdapter[PaginatedProductsOut] = TypeAdapter(
    PaginatedProductsOut
)
_PRODUCT_DETAIL_ADAPTER: TypeAdapter[ProductDetailOut] = TypeAdapter(ProductDetailOut)
_SUMMARY_LIST_ADAPTER: TypeAdapter[list[ProductSummaryOut]] = TypeAdapter(
    list[ProductSummaryOut]
)
_SUGGESTION_LIST_ADAPTER: TypeAdapter[list[SearchSuggestionOut]] = TypeAdapter(
    list[SearchSuggestionOut]
)
_CATEGORY_LIST_ADAPTER: TypeAdapter[list[CategoryOut]] = TypeAdapter(list[CategoryOut])
_TYPE_LIST_ADAPTER: TypeAdapter[list[ProductTypeOut]] = TypeAdapter(
    list[ProductTypeOut]
)
_MANUFACTURER_LIST_ADAPTER: TypeAdapter[list[ManufacturerOut]] = TypeAdapter(
    list[ManufacturerOut]
)
_FILTER_OPTIONS_ADAPTER: TypeAdapter[FilterOptionsOut] = TypeAdapter(FilterOptionsOut)


def _is_valid_image_url(url: str | None) -> bool:
    if not isinstance(url, str) or not url or url != url.strip():
        return False
    if any(ord(char) < 33 for char in url):
        return False
    if url.startswith("/") and not url.startswith("//"):
        return True
    try:
        parsed = urlsplit(url)
        return (
            parsed.scheme in ("http", "https")
            and bool(parsed.netloc)
            and bool(parsed.hostname)
        )
    except ValueError:
        return False


def _images(product: Product) -> tuple[list[ProductImageOut], str]:
    rows = sorted(
        (x for x in product.images if _is_valid_image_url(x.image_url)),
        key=lambda x: (x.sort_order, x.id),
    )
    values = [
        ProductImageOut(
            url=normalize_media_url(x.image_url),
            alt_text=x.alt_text,
            sort_order=x.sort_order,
        )
        for x in rows
    ]
    if not rows:
        return values, PLACEHOLDER_URL
    return values, normalize_media_url(rows[0].image_url)


def cover_image_url(product: Product) -> str:
    """The single cover image this catalog uses for one product.

    Public wrapper around the existing selection rule (lowest `sort_order`, then
    lowest id, placeholder when nothing valid is stored), so other read models —
    for example the private own-reviews list — show exactly the same image as the
    catalog and never invent a second selection strategy.
    """
    return _images(product)[1]


def _characteristic_rows(
    definitions: Sequence[spec_service.CharacteristicDefinition],
    values: dict[str, Any],
    *,
    short_only: bool = False,
    details_only: bool = False,
) -> list[CharacteristicValueOut]:
    return [
        CharacteristicValueOut(**row)
        for row in spec_service.serialize_definitions(
            definitions, values, short_only=short_only, details_only=details_only
        )
    ]


def short_characteristics(
    db: Session, products: Sequence[Product]
) -> dict[int, list[CharacteristicValueOut]]:
    """Short `show_in_short` rows of every product, in `sort_order`.

    Bulk-loads the definitions of every involved category and the values of every
    involved product, so a page or cart with many products still costs the same
    two queries instead of one per product.
    """
    rows = list(products)
    if not rows:
        return {}
    definitions = spec_service.cached_definitions(
        db, [product.product_type.category.id for product in rows]
    )
    values = spec_service.load_values(db, [product.id for product in rows])
    return {
        product.id: _characteristic_rows(
            definitions.get(product.product_type.category.id, []),
            values.get(product.id, {}),
            short_only=True,
        )
        for product in rows
    }


def short_display_lines(
    db: Session, products: Sequence[Product]
) -> dict[int, list[str]]:
    """Short characteristic strings for cart lines and order snapshots.

    Derived from `short_characteristics`, so both the ready-to-render strings and
    the structured rows come from one bulk load.
    """
    return {
        product_id: [row.display_value for row in rows]
        for product_id, rows in short_characteristics(db, products).items()
    }


def _base_stmt():
    return (
        select(Product)
        .join(Product.product_type)
        .join(Category, ProductType.category_id == Category.id)
        .join(Manufacturer, Product.manufacturer_id == Manufacturer.id)
        .where(Product.is_active.is_(True))
    )


def _apply_filters(
    stmt, categories=None, types=None, manufacturers=None, colors=None, sale_only=False
):
    if categories:
        stmt = stmt.where(Category.slug.in_(categories))
    if types:
        stmt = stmt.where(ProductType.slug.in_(types))
    if manufacturers:
        stmt = stmt.where(Manufacturer.slug.in_(manufacturers))
    if colors:
        stmt = stmt.where(Product.color.in_(colors))
    if sale_only:
        stmt = stmt.where(Product.on_sale.is_(True))
    return stmt


def _search_expressions(q: str):
    # This text-vector expression matches the initial migration's GIN index.
    document = func.to_tsvector(
        text("'simple'::regconfig"), Product.name + literal(" ") + Product.description
    )
    query = func.websearch_to_tsquery(text("'simple'::regconfig"), q)
    relevance = func.ts_rank(document, query) + 2 * func.similarity(Product.name, q)
    predicate = or_(document.op("@@")(query), func.similarity(Product.name, q) > 0.1)
    return predicate, relevance


def _ratings(db: Session, ids: list[int]) -> dict[int, tuple[float, int]]:
    if not ids:
        return {}
    # Only published reviews contribute to public rating aggregates.
    rows = db.execute(
        select(Review.product_id, func.avg(Review.rating), func.count(Review.id))
        .where(Review.product_id.in_(ids), Review.is_published.is_(True))
        .group_by(Review.product_id)
    ).all()
    return {pid: (round(float(avg), 2), count) for pid, avg, count in rows}


def _serialize_category(category: Category) -> CategoryOut:
    return CategoryOut(
        id=category.id,
        slug=category.slug,
        name=category.name,
        sort_order=category.sort_order,
    )


def _serialize_type(ptype: ProductType) -> ProductTypeOut:
    return ProductTypeOut(
        id=ptype.id, category_id=ptype.category_id, slug=ptype.slug, name=ptype.name
    )


def _serialize_manufacturer(m: Manufacturer) -> ManufacturerOut:
    return ManufacturerOut(id=m.id, slug=m.slug, name=m.name)


def _summary(
    product: Product,
    rating: tuple[float, int],
    definitions: Sequence[spec_service.CharacteristicDefinition],
    values: dict[str, Any],
) -> ProductSummaryOut:
    images, cover = _images(product)
    return ProductSummaryOut(
        id=product.id,
        slug=product.slug,
        name=product.name,
        price=product.price,
        short_characteristics=_characteristic_rows(
            definitions, values, short_only=True
        ),
        color=product.color,
        graphics_chip_brand=product.graphics_chip_brand,
        on_sale=product.on_sale,
        is_active=product.is_active,
        cover_image_url=cover,
        images=images,
        average_rating=rating[0],
        review_count=rating[1],
        category=_serialize_category(product.product_type.category),
        product_type=_serialize_type(product.product_type),
        manufacturer=_serialize_manufacturer(product.manufacturer),
    )


def _detail(
    product: Product,
    rating: tuple[float, int],
    definitions: Sequence[spec_service.CharacteristicDefinition],
    values: dict[str, Any],
) -> ProductDetailOut:
    images, cover = _images(product)
    return ProductDetailOut(
        id=product.id,
        sku=product.sku,
        slug=product.slug,
        name=product.name,
        description=product.description,
        price=product.price,
        stock_quantity=product.stock_quantity,
        color=product.color,
        graphics_chip_brand=product.graphics_chip_brand,
        characteristics=_characteristic_rows(definitions, values),
        on_sale=product.on_sale,
        is_active=product.is_active,
        listed_at=product.listed_at,
        created_at=product.created_at,
        updated_at=product.updated_at,
        category=_serialize_category(product.product_type.category),
        product_type=_serialize_type(product.product_type),
        manufacturer=_serialize_manufacturer(product.manufacturer),
        cover_image_url=cover,
        images=images,
        average_rating=rating[0],
        review_count=rating[1],
    )


def _sorted(stmt, sort: str, relevance=None):
    if sort.startswith("rating_"):
        average = (
            select(func.avg(Review.rating))
            .where(Review.product_id == Product.id)
            .correlate(Product)
            .scalar_subquery()
        )
        stmt = stmt.order_by(
            func.coalesce(average, 0).desc()
            if sort == "rating_high"
            else func.coalesce(average, 0).asc()
        )
    elif sort == "price_asc":
        stmt = stmt.order_by(Product.price.asc())
    elif sort == "price_desc":
        stmt = stmt.order_by(Product.price.desc())
    elif sort == "oldest":
        stmt = stmt.order_by(Product.listed_at.asc())
    else:
        if relevance is not None:
            stmt = stmt.order_by(relevance.desc())
        stmt = stmt.order_by(Product.listed_at.desc())
    # Stable order prevents duplicates and lost products across page boundaries.
    return stmt.order_by(Product.id.desc())


def _favorites_stmt(user_id: int):
    """Active catalog products one account favourited.

    Ownership is part of the SQL statement itself: the caller's id comes from the
    authenticated dependency and never from a request parameter, so a joined
    `favorites` row can only belong to that account.
    """
    return (
        _base_stmt()
        .join(Favorite, Favorite.product_id == Product.id)
        .where(Favorite.user_id == user_id)
    )


def _paginated_products(
    db: Session,
    stmt,
    page: int = 1,
    page_size: int = 49,
    categories: Sequence[str] | None = None,
    types: Sequence[str] | None = None,
    manufacturers: Sequence[str] | None = None,
    colors: Sequence[str] | None = None,
    sale_only: bool = False,
    sort: str = "newest",
    q: str | None = None,
) -> PaginatedProductsOut:
    """Filter, sort, count and slice one product statement.

    Shared by the public catalog and the private favorites catalog, so both apply
    the same filters, the same deterministic ordering and the same count-before-
    pagination rule. The only difference is the statement they are given.
    """
    stmt = _apply_filters(stmt, categories, types, manufacturers, colors, sale_only)
    relevance = None
    if q and q.strip():
        predicate, relevance = _search_expressions(q.strip())
        stmt = stmt.where(predicate)
    # Count from the filtered product-id query, NOT a count over an aggregate count.
    total = (
        db.scalar(
            select(func.count()).select_from(
                stmt.with_only_columns(Product.id).order_by(None).subquery()
            )
        )
        or 0
    )
    stmt = _sorted(stmt, sort, relevance)
    products = list(
        db.scalars(
            stmt.options(
                joinedload(Product.product_type).joinedload(ProductType.category),
                joinedload(Product.manufacturer),
                selectinload(Product.images),
            )
            .limit(page_size)
            .offset((page - 1) * page_size)
        ).all()
    )
    ratings = _ratings(db, [p.id for p in products])
    definitions = spec_service.cached_definitions(
        db, [p.product_type.category.id for p in products]
    )
    values = spec_service.load_values(db, [p.id for p in products])
    return PaginatedProductsOut(
        items=[
            _summary(
                p,
                ratings.get(p.id, (0.0, 0)),
                definitions.get(p.product_type.category.id, []),
                values.get(p.id, {}),
            )
            for p in products
        ],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=max(1, (total + page_size - 1) // page_size),
    )


def list_products(
    db: Session,
    page: int = 1,
    page_size: int = 49,
    categories: Sequence[str] | None = None,
    types: Sequence[str] | None = None,
    manufacturers: Sequence[str] | None = None,
    colors: Sequence[str] | None = None,
    sale_only: bool = False,
    sort: str = "newest",
    q: str | None = None,
) -> PaginatedProductsOut:
    """One public catalog page, cache-aside with every effective parameter."""
    policy = cache_policy.CATALOG_PRODUCTS
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.catalog_list_parameters(
            page=page,
            page_size=page_size,
            categories=categories,
            types=types,
            manufacturers=manufacturers,
            colors=colors,
            sale_only=sale_only,
            sort=sort,
            q=q,
        ),
        ttl=policy.ttl,
        adapter=_PAGINATED_ADAPTER,
        eligible=cache_policy.catalog_list_eligible(page=page, q=q),
        loader=lambda: _paginated_products(
            db,
            _base_stmt(),
            page,
            page_size,
            categories,
            types,
            manufacturers,
            colors,
            sale_only,
            sort,
            q,
        ),
    )


def list_favorite_products(
    db: Session,
    user_id: int,
    page: int = 1,
    page_size: int = 49,
    categories: Sequence[str] | None = None,
    types: Sequence[str] | None = None,
    manufacturers: Sequence[str] | None = None,
    colors: Sequence[str] | None = None,
    sale_only: bool = False,
    sort: str = "newest",
    q: str | None = None,
) -> PaginatedProductsOut:
    """One account's favorites as complete catalog products.

    Only active products, because the shared base statement already requires
    `is_active`. Ordering and pagination are identical to the public catalog, so a
    favorite never moves between pages between two requests.
    """
    return _paginated_products(
        db,
        _favorites_stmt(user_id),
        page,
        page_size,
        categories,
        types,
        manufacturers,
        colors,
        sale_only,
        sort,
        q,
    )


def get_product_by_slug(db: Session, slug: str) -> ProductDetailOut | None:
    """One active product page, cache-aside by slug.

    `None` (the 404 case) is never published, so an inactive or unknown product
    cannot be resurrected from the cache.
    """
    policy = cache_policy.PRODUCT_DETAIL
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.slug_parameters(slug),
        ttl=policy.ttl,
        adapter=_PRODUCT_DETAIL_ADAPTER,
        loader=lambda: _product_detail_by_slug(db, slug),
    )


def _product_detail_by_slug(db: Session, slug: str) -> ProductDetailOut | None:
    product = db.scalar(
        _base_stmt()
        .options(
            joinedload(Product.product_type).joinedload(ProductType.category),
            joinedload(Product.manufacturer),
            selectinload(Product.images),
        )
        .where(Product.slug == slug)
    )
    if product is None:
        return None
    category_id = product.product_type.category.id
    return _detail(
        product,
        _ratings(db, [product.id]).get(product.id, (0.0, 0)),
        spec_service.cached_definitions_for_category(db, category_id),
        spec_service.values_for_product(db, product.id),
    )


SIMILAR_LIMIT = 10


def get_products_for_build_editor(
    db: Session, product_ids: Sequence[int]
) -> dict[int, ProductDetailOut]:
    """Full details of a saved build's components, including inactive ones (#14).

    The public catalog filters `Product.is_active`, which is exactly why a saved
    build containing a deactivated component could not be reopened. This helper is
    reachable only from the owner-scoped `GET /builds/{id}/editor` endpoint, so an
    inactive product is disclosed to the account that owns the build and to nobody
    else; `/products`, `/products/{slug}` and search keep their active-only rule.

    Serialization is the catalog's own `_detail`, so nothing is re-implemented on
    the client and no extra ORM model is introduced.
    """
    wanted = sorted({product_id for product_id in product_ids})
    if not wanted:
        return {}
    products = db.scalars(
        select(Product)
        .where(Product.id.in_(wanted))
        .options(
            joinedload(Product.product_type).joinedload(ProductType.category),
            joinedload(Product.manufacturer),
            selectinload(Product.images),
        )
    ).all()
    if not products:
        return {}
    ratings = _ratings(db, [product.id for product in products])
    # Definitions are category-scoped, so one lookup serves every product of the
    # same category instead of one query per component.
    definitions: dict[int, Sequence[spec_service.CharacteristicDefinition]] = {}
    details: dict[int, ProductDetailOut] = {}
    for product in products:
        category_id = product.product_type.category.id
        if category_id not in definitions:
            definitions[category_id] = spec_service.definitions_for_category(
                db, category_id
            )
        details[product.id] = _detail(
            product,
            ratings.get(product.id, (0.0, 0)),
            definitions[category_id],
            spec_service.values_for_product(db, product.id),
        )
    return details


def get_similar_products(
    db: Session, product_id: int, limit: int = SIMILAR_LIMIT
) -> list[ProductSummaryOut] | None:
    """Similar products, cache-aside by product id; `None` is never cached."""
    policy = cache_policy.CATALOG_SIMILAR
    return cache.cached(
        scope=policy.scope,
        parameters={
            **cache_policy.product_parameters(product_id),
            "limit": limit,
        },
        ttl=policy.ttl,
        adapter=_SUMMARY_LIST_ADAPTER,
        loader=lambda: _similar_products(db, product_id, limit),
    )


def _similar_products(
    db: Session, product_id: int, limit: int
) -> list[ProductSummaryOut] | None:
    """Other products of the current product's type, then of its category.

    Ranking is fully deterministic and computed by the database in one query:
    same product type before the category fallback, manufacturer match before a
    mismatch inside each group, then the smallest absolute price difference and
    finally the product id. The current product and inactive products are
    excluded by construction (the base statement only reads active products), so
    a category with fewer candidates simply returns fewer rows.

    Returns `None` when the current product does not exist or is inactive.
    """
    anchor = db.scalar(
        _base_stmt()
        .where(Product.id == product_id)
        .options(joinedload(Product.product_type))
    )
    if anchor is None:
        return None
    same_type = Product.product_type_id == anchor.product_type_id
    same_manufacturer = Product.manufacturer_id == anchor.manufacturer_id
    products = list(
        db.scalars(
            _base_stmt()
            .where(
                Product.id != anchor.id,
                or_(same_type, Category.id == anchor.product_type.category_id),
            )
            .order_by(
                case((same_type, 0), else_=1),
                case((same_manufacturer, 0), else_=1),
                func.abs(Product.price - anchor.price),
                Product.id,
            )
            .limit(limit)
            .options(
                joinedload(Product.product_type).joinedload(ProductType.category),
                joinedload(Product.manufacturer),
                selectinload(Product.images),
            )
        ).all()
    )
    ratings = _ratings(db, [p.id for p in products])
    definitions = spec_service.cached_definitions(
        db, [p.product_type.category.id for p in products]
    )
    values = spec_service.load_values(db, [p.id for p in products])
    return [
        _summary(
            p,
            ratings.get(p.id, (0.0, 0)),
            definitions.get(p.product_type.category.id, []),
            values.get(p.id, {}),
        )
        for p in products
    ]


def search_products(
    db: Session,
    q: str,
    page: int = 1,
    page_size: int = 49,
    categories=None,
    types=None,
    manufacturers=None,
    colors=None,
    sale_only=False,
    sort="newest",
) -> PaginatedProductsOut:
    return list_products(
        db,
        page,
        page_size,
        categories,
        types,
        manufacturers,
        colors,
        sale_only,
        sort,
        q,
    )


def search_suggestions(
    db: Session, q: str, limit: int = 8
) -> list[SearchSuggestionOut]:
    """Search suggestions, cache-aside for short, plausibly repeated queries."""
    policy = cache_policy.CATALOG_SUGGESTIONS
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.suggestion_parameters(q=q, limit=limit),
        ttl=policy.ttl,
        adapter=_SUGGESTION_LIST_ADAPTER,
        eligible=cache_policy.suggestion_eligible(q=q),
        loader=lambda: _search_suggestions(db, q, limit),
    )


def _search_suggestions(
    db: Session, q: str, limit: int = 8
) -> list[SearchSuggestionOut]:
    if not q.strip():
        return []
    predicate, relevance = _search_expressions(q.strip())
    products = list(
        db.scalars(
            _base_stmt()
            .where(predicate)
            .options(
                selectinload(Product.images),
            )
            .order_by(relevance.desc(), Product.id.desc())
            .limit(limit)
        ).all()
    )
    return [
        SearchSuggestionOut(
            id=p.id,
            slug=p.slug,
            name=p.name,
            price=p.price,
            cover_image_url=_images(p)[1],
        )
        for p in products
    ]


def get_categories(db: Session) -> list[CategoryOut]:
    policy = cache_policy.CATALOG_DICTIONARIES
    return cache.cached(
        scope=policy.scope,
        parameters={"dictionary": "categories"},
        ttl=policy.ttl,
        adapter=_CATEGORY_LIST_ADAPTER,
        loader=lambda: _categories(db),
    )


def _categories(db: Session) -> list[CategoryOut]:
    return [
        _serialize_category(c)
        for c in db.scalars(
            select(Category).order_by(Category.sort_order, Category.id)
        ).all()
    ]


def get_types_by_category(
    db: Session, category_slug: str | None = None
) -> list[ProductTypeOut]:
    policy = cache_policy.CATALOG_DICTIONARIES
    return cache.cached(
        scope=policy.scope,
        parameters={
            "dictionary": "types",
            "category_slug": category_slug,
        },
        ttl=policy.ttl,
        adapter=_TYPE_LIST_ADAPTER,
        loader=lambda: _types_by_category(db, category_slug),
    )


def _types_by_category(
    db: Session, category_slug: str | None = None
) -> list[ProductTypeOut]:
    stmt = (
        select(ProductType)
        .join(ProductType.category)
        .order_by(Category.name, ProductType.name)
    )
    if category_slug:
        stmt = stmt.where(Category.slug == category_slug)
    return [_serialize_type(ptype) for ptype in db.scalars(stmt).all()]


def get_manufacturers(db: Session) -> list[ManufacturerOut]:
    policy = cache_policy.CATALOG_DICTIONARIES
    return cache.cached(
        scope=policy.scope,
        parameters={"dictionary": "manufacturers"},
        ttl=policy.ttl,
        adapter=_MANUFACTURER_LIST_ADAPTER,
        loader=lambda: _manufacturers(db),
    )


def _manufacturers(db: Session) -> list[ManufacturerOut]:
    return [
        _serialize_manufacturer(m)
        for m in db.scalars(select(Manufacturer).order_by(Manufacturer.name)).all()
    ]


def _scoped_filter_options(
    db: Session, filtered, categories: list[CategoryOut]
) -> FilterOptionsOut:
    """Types, colors and manufacturers that actually occur in `filtered`.

    `categories` is passed in because the public catalog lists every category,
    while the private favorites drawer lists only the categories that occur in that
    account's favorites.
    """
    ids = filtered.with_only_columns(Product.id).order_by(None).subquery()
    available_colors = list(
        db.scalars(
            select(Product.color)
            .where(Product.id.in_(select(ids.c.id)), Product.color.is_not(None))
            .distinct()
            .order_by(Product.color)
        ).all()
    )
    available_types = list(
        db.scalars(
            select(ProductType)
            .where(
                ProductType.id.in_(
                    select(Product.product_type_id).where(
                        Product.id.in_(select(ids.c.id))
                    )
                )
            )
            .order_by(ProductType.name)
        ).all()
    )
    available_manufacturers = list(
        db.scalars(
            select(Manufacturer)
            .where(
                Manufacturer.id.in_(
                    select(Product.manufacturer_id).where(
                        Product.id.in_(select(ids.c.id))
                    )
                )
            )
            .order_by(Manufacturer.name)
        ).all()
    )
    return FilterOptionsOut(
        categories=categories,
        types=[_serialize_type(t) for t in available_types],
        colors=[c for c in available_colors if c],
        manufacturers=[_serialize_manufacturer(m) for m in available_manufacturers],
    )


def get_filter_options(
    db: Session, categories=None, types=None, manufacturers=None, colors=None
) -> FilterOptionsOut:
    policy = cache_policy.CATALOG_FILTERS
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.filter_options_parameters(
            categories=categories,
            types=types,
            manufacturers=manufacturers,
            colors=colors,
        ),
        ttl=policy.ttl,
        adapter=_FILTER_OPTIONS_ADAPTER,
        loader=lambda: _filter_options(db, categories, types, manufacturers, colors),
    )


def _filter_options(
    db: Session, categories=None, types=None, manufacturers=None, colors=None
) -> FilterOptionsOut:
    filtered = _apply_filters(_base_stmt(), categories, types, manufacturers, colors)
    return _scoped_filter_options(db, filtered, get_categories(db))


def _favorite_categories(db: Session, favorites) -> list[CategoryOut]:
    """Categories that occur in the given favorites statement."""
    ids = favorites.with_only_columns(Product.id).order_by(None).subquery()
    rows = db.scalars(
        select(Category)
        .where(
            Category.id.in_(
                select(ProductType.category_id)
                .join(Product, Product.product_type_id == ProductType.id)
                .where(Product.id.in_(select(ids.c.id)))
            )
        )
        .order_by(Category.sort_order, Category.id)
    ).all()
    return [_serialize_category(category) for category in rows]


def get_favorite_filter_options(
    db: Session,
    user_id: int,
    categories=None,
    types=None,
    manufacturers=None,
    colors=None,
) -> FilterOptionsOut:
    """Filter metadata limited to one account's available favorites.

    Categories come from the complete owner-scoped favorites set, so selecting one
    category can never hide the other categories the account favourited: the drawer
    has to offer a multi-selection. Types, colors and manufacturers still narrow with
    the selected parents, exactly like the public catalog drawer.
    """
    owned = _favorites_stmt(user_id)
    filtered = _apply_filters(owned, categories, types, manufacturers, colors)
    return _scoped_filter_options(db, filtered, _favorite_categories(db, owned))


def get_active_product_by_id(db: Session, product_id: int) -> ProductDetailOut | None:
    """Read-only AI helper: one *active* product by id, with full details.

    Uses the public catalog rules only (`is_active` required), so an inactive or
    unknown product can never be surfaced as purchasable. Adds no schema, no
    table and no caching layer of its own.
    """
    return get_active_products_by_ids(db, [product_id]).get(product_id)


def get_active_products_by_ids(
    db: Session, product_ids: Sequence[int]
) -> dict[int, ProductDetailOut]:
    """Read-only AI helper: batch-load active product details by id.

    Bulk-loads definitions, values and ratings so the number of queries stays
    constant regardless of the number of selected products. Inactive products are
    filtered by the shared `_base_stmt()` and therefore never returned here.
    """
    wanted = sorted({int(pid) for pid in product_ids if int(pid) > 0})
    if not wanted:
        return {}
    products = list(
        db.scalars(
            _base_stmt()
            .where(Product.id.in_(wanted))
            .options(
                joinedload(Product.product_type).joinedload(ProductType.category),
                joinedload(Product.manufacturer),
                selectinload(Product.images),
            )
        ).all()
    )
    if not products:
        return {}
    ratings = _ratings(db, [product.id for product in products])
    definitions = spec_service.cached_definitions(
        db, [product.product_type.category.id for product in products]
    )
    values = spec_service.load_values(db, [product.id for product in products])
    return {
        product.id: _detail(
            product,
            ratings.get(product.id, (0.0, 0)),
            definitions.get(product.product_type.category.id, []),
            values.get(product.id, {}),
        )
        for product in products
    }


def get_products_by_ids(
    db: Session,
    product_ids: Sequence[int],
    *,
    include_inactive: bool = False,
) -> dict[int, ProductDetailOut]:
    """Read-only batch details for already-selected configuration product ids.

    `include_inactive=True` is reserved for hydrating an existing draft/saved
    selection where a deactivated component must stay visible as unavailable and
    never be silently treated as an empty slot. Public catalog reads keep using
    `get_active_products_by_ids` / `_base_stmt()`.
    """
    if not include_inactive:
        return get_active_products_by_ids(db, product_ids)
    wanted = sorted({int(pid) for pid in product_ids if int(pid) > 0})
    if not wanted:
        return {}
    products = list(
        db.scalars(
            select(Product)
            .where(Product.id.in_(wanted))
            .options(
                joinedload(Product.product_type).joinedload(ProductType.category),
                joinedload(Product.manufacturer),
                selectinload(Product.images),
            )
        ).all()
    )
    if not products:
        return {}
    ratings = _ratings(db, [product.id for product in products])
    definitions = spec_service.cached_definitions(
        db, [product.product_type.category.id for product in products]
    )
    values = spec_service.load_values(db, [product.id for product in products])
    return {
        product.id: _detail(
            product,
            ratings.get(product.id, (0.0, 0)),
            definitions.get(product.product_type.category.id, []),
            values.get(product.id, {}),
        )
        for product in products
    }
