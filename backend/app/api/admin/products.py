"""`/api/v1/admin/products` — catalog administration, specs and images."""

from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Annotated

from fastapi import (
    APIRouter,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, TypeAdapter, ValidationError

from app.api.deps import AdminUserDep, DBSessionDep
from app.core import cache
from app.schemas.admin_products import (
    AdminImageOrderRequest,
    AdminPaginatedProductsOut,
    AdminProductCreate,
    AdminProductDetailOut,
    AdminProductImageOut,
    AdminProductUpdate,
    CharacteristicDefinitionsOut,
    FullProductCreateMetadata,
    FullProductUpdateMetadata,
    ProductFormOptionsOut,
    ProductSort,
    ProductStatusFilter,
)
from app.services import cache_policy
from app.services import product_admin_service as products_svc
from app.services import product_image_service as images_svc

router = APIRouter(tags=["admin: products"])

_FORM_OPTIONS_ADAPTER: TypeAdapter[ProductFormOptionsOut] = TypeAdapter(
    ProductFormOptionsOut
)
_DEFINITIONS_ADAPTER: TypeAdapter[CharacteristicDefinitionsOut] = TypeAdapter(
    CharacteristicDefinitionsOut
)

# Carries the `AdminProductDetailOut.updated_at` string the client last read. An
# ISO-8601 value keeps the microsecond precision the column stores; an HTTP-date is
# also accepted because that is the standard meaning of the header.
_PRECONDITION_HEADER = "If-Unmodified-Since"

PreconditionHeader = Annotated[str | None, Header(alias=_PRECONDITION_HEADER)]

MetadataModel = type[BaseModel]


def _parse_precondition(raw: str | None) -> datetime | None:
    """Parse the optimistic-concurrency precondition of a legacy write (#4)."""
    if raw is None:
        return None
    text = raw.strip()
    if not text:
        return None
    parsed: datetime | None
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        try:
            parsed = parsedate_to_datetime(text)
        except TypeError, ValueError:
            return None
    if parsed is None:
        return None
    return (
        parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC)
    )


def _verified_precondition(raw: str | None) -> datetime | None:
    """Parse the precondition when the caller supplies one.

    Used only where a write is not concurrency-sensitive for the caller, i.e. the
    administrative deactivation triggered from the product list: it takes the
    `Product` row lock and advances the version anyway, so an editor opened before
    it detects the change on its next save (#4, #5).
    """
    return _parse_precondition(raw)


def _require_precondition(raw: str | None) -> datetime:
    """A concurrency-sensitive legacy write without a precondition is refused.

    428 (not 400) says exactly what is missing: the caller edited a record it read
    earlier and must name the version it saw. Every in-application caller now uses
    the unified save (`/products/full`), which carries `expected_updated_at` in its
    metadata, so these legacy paths are for external tools and must not be able to
    win a race silently (#4).
    """
    expected = _parse_precondition(raw)
    if expected is None:
        raise HTTPException(
            status_code=status.HTTP_428_PRECONDITION_REQUIRED,
            detail=(
                f"This write requires the {_PRECONDITION_HEADER} header with the "
                "ISO-8601 updated_at of the product version you edited"
            ),
        )
    return expected


def _parse_metadata(raw: str, model: MetadataModel) -> BaseModel:
    """Validate the JSON `metadata` part explicitly (#2).

    `Body()` cannot be combined with `multipart/form-data`, so the JSON travels as
    a form field. A malformed or unexpected payload becomes a 422 with the usual
    validation body, never a 500.
    """
    try:
        return model.model_validate_json(raw)  # type: ignore[attr-defined]
    except ValidationError as exc:
        raise RequestValidationError(exc.errors()) from exc


@router.get("/products", response_model=AdminPaginatedProductsOut)
def list_products(
    db: DBSessionDep,
    admin: AdminUserDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    q: Annotated[str | None, Query(max_length=120)] = None,
    product_id: Annotated[int | None, Query(gt=0)] = None,
    category: Annotated[str | None, Query(max_length=64)] = None,
    product_type: Annotated[str | None, Query(max_length=80)] = None,
    manufacturer: Annotated[str | None, Query(max_length=120)] = None,
    status_filter: Annotated[ProductStatusFilter, Query(alias="status")] = "all",
    sort: ProductSort = "created_desc",
) -> AdminPaginatedProductsOut:
    return products_svc.list_products(
        db,
        page=page,
        page_size=page_size,
        q=q,
        product_id=product_id,
        category=category,
        product_type=product_type,
        manufacturer=manufacturer,
        status=status_filter,
        sort=sort,
    )


@router.post(
    "/products",
    response_model=AdminProductDetailOut,
    status_code=status.HTTP_201_CREATED,
)
def create_product(
    body: AdminProductCreate, db: DBSessionDep, admin: AdminUserDep
) -> AdminProductDetailOut:
    return products_svc.create_product(db, admin, body)


@router.post(
    "/products/full",
    response_model=AdminProductDetailOut,
    status_code=status.HTTP_201_CREATED,
)
def create_product_full(
    db: DBSessionDep,
    admin: AdminUserDep,
    metadata: Annotated[str, Form(description="FullProductCreateMetadata JSON")],
    files: Annotated[list[UploadFile] | None, File()] = None,
) -> AdminProductDetailOut:
    """Create a product with its characteristics and gallery in one request (#2)."""
    payload = _parse_metadata(metadata, FullProductCreateMetadata)
    return products_svc.create_product_full(db, admin, payload, files or [])  # type: ignore[arg-type]


@router.put("/products/{product_id}/full", response_model=AdminProductDetailOut)
def update_product_full(
    product_id: int,
    db: DBSessionDep,
    admin: AdminUserDep,
    metadata: Annotated[str, Form(description="FullProductUpdateMetadata JSON")],
    files: Annotated[list[UploadFile] | None, File()] = None,
) -> AdminProductDetailOut:
    """Save fields, characteristics and gallery atomically (#2, #4)."""
    payload = _parse_metadata(metadata, FullProductUpdateMetadata)
    return products_svc.update_product_full(
        db,
        admin,
        product_id,
        payload,
        files or [],  # type: ignore[arg-type]
    )


@router.get("/product-options", response_model=ProductFormOptionsOut)
def get_product_options(db: DBSessionDep, admin: AdminUserDep) -> ProductFormOptionsOut:
    """Editor form data (categories with their types, manufacturers).

    The administrator dependency has already been authorized against PostgreSQL
    when this body runs; only the response DTO is cached.
    """
    policy = cache_policy.ADMIN_PRODUCT_OPTIONS
    return cache.cached(
        scope=policy.scope,
        parameters={"form": "product_options"},
        ttl=policy.ttl,
        adapter=_FORM_OPTIONS_ADAPTER,
        loader=lambda: products_svc.form_options(db),
    )


@router.get(
    "/categories/{category_id}/characteristics",
    response_model=CharacteristicDefinitionsOut,
)
def get_characteristic_definitions(
    category_id: int, db: DBSessionDep, admin: AdminUserDep
) -> CharacteristicDefinitionsOut:
    """Category-scoped field definitions for the dynamic product editor."""
    policy = cache_policy.ADMIN_DEFINITIONS
    return cache.cached(
        scope=policy.scope,
        parameters=cache_policy.definitions_parameters(category_id),
        ttl=policy.ttl,
        adapter=_DEFINITIONS_ADAPTER,
        loader=lambda: products_svc.characteristic_definitions(db, category_id),
    )


@router.get("/products/{product_id}", response_model=AdminProductDetailOut)
def get_product(
    product_id: int, db: DBSessionDep, admin: AdminUserDep
) -> AdminProductDetailOut:
    return products_svc.get_product_detail(db, product_id)


@router.patch("/products/{product_id}", response_model=AdminProductDetailOut)
def update_product(
    product_id: int,
    body: AdminProductUpdate,
    db: DBSessionDep,
    admin: AdminUserDep,
    if_unmodified_since: PreconditionHeader = None,
) -> AdminProductDetailOut:
    expected = _require_precondition(if_unmodified_since)
    return products_svc.update_product(db, admin, product_id, body, expected)


@router.delete("/products/{product_id}", status_code=status.HTTP_204_NO_CONTENT)
def deactivate_product(
    product_id: int,
    db: DBSessionDep,
    admin: AdminUserDep,
    if_unmodified_since: PreconditionHeader = None,
) -> None:
    """Soft delete: the product becomes inactive, history is preserved.

    Deactivation takes the same product row lock and advances the version, so an
    editor opened before it detects the change (#4, #5). An explicit precondition,
    when supplied, is verified too.
    """
    products_svc.deactivate_product(
        db, admin, product_id, _verified_precondition(if_unmodified_since)
    )


@router.get("/products/{product_id}/images", response_model=list[AdminProductImageOut])
def list_images(
    product_id: int, db: DBSessionDep, admin: AdminUserDep
) -> list[AdminProductImageOut]:
    product = products_svc.load_product(db, product_id)
    return images_svc.list_images(product)


@router.post(
    "/products/{product_id}/images",
    response_model=AdminProductImageOut,
    status_code=status.HTTP_201_CREATED,
)
def upload_image(
    product_id: int,
    db: DBSessionDep,
    admin: AdminUserDep,
    file: Annotated[UploadFile, File()],
    alt_text: Annotated[str | None, Form(max_length=255)] = None,
    if_unmodified_since: PreconditionHeader = None,
) -> AdminProductImageOut:
    # Serialize gallery writes on the parent row before touching `product.images`
    # and before the MAX_IMAGE_COUNT check (#23).
    product = products_svc.lock_product_for_gallery(db, product_id)
    products_svc.check_version(product, _require_precondition(if_unmodified_since))
    return images_svc.save_upload(db, admin, product, file, alt_text)


@router.delete(
    "/products/{product_id}/images/{image_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def delete_image(
    product_id: int,
    image_id: int,
    db: DBSessionDep,
    admin: AdminUserDep,
    if_unmodified_since: PreconditionHeader = None,
) -> None:
    product = products_svc.lock_product_for_gallery(db, product_id)
    products_svc.check_version(product, _require_precondition(if_unmodified_since))
    images_svc.delete_image(db, admin, product, image_id)


@router.put(
    "/products/{product_id}/images/order",
    response_model=list[AdminProductImageOut],
)
def reorder_images(
    product_id: int,
    body: AdminImageOrderRequest,
    db: DBSessionDep,
    admin: AdminUserDep,
    if_unmodified_since: PreconditionHeader = None,
) -> list[AdminProductImageOut]:
    product = products_svc.lock_product_for_gallery(db, product_id)
    products_svc.check_version(product, _require_precondition(if_unmodified_since))
    return images_svc.reorder_images(db, admin, product, body.image_ids)
