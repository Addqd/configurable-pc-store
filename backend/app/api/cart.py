"""Private cart, atomic demo checkout, and immutable order history."""

from datetime import UTC, datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.db.session import get_db_session
from app.models import Cart, Order, SavedBuild, User
from app.schemas.cart import (
    BuyNowRequest,
    CartAddBuildRequest,
    CartAddProductRequest,
    CartOut,
    CartUpdateQuantityRequest,
    CheckoutRequest,
    CheckoutResponse,
    OrderItemOut,
    OrderOut,
)
from app.services import cart_service as svc
from app.services.catalog import _images, short_characteristics

router = APIRouter(prefix="/api/v1/cart", tags=["cart"])


def _display_snapshot(
    db: Session, cart: Cart, item: object, line: svc.CartLineDisplay
) -> dict | None:
    """Cart-line snapshot shaped for display, with live prices (#16).

    The stored `build_snapshot` is never rewritten by a read. Only the copy sent
    to the client carries the current component prices, so what the user sees is
    what `checkout` will verify.
    """
    snapshot = getattr(item, "build_snapshot", None)
    if not isinstance(snapshot, dict):
        return snapshot
    display = dict(snapshot)
    if not display.get("name"):
        saved_build_id = getattr(item, "saved_build_id", None)
        build = db.get(SavedBuild, saved_build_id) if saved_build_id else None
        if build is not None and build.user_id == cart.user_id:
            display["name"] = build.name
    display["total_price"] = str(line.unit_price)
    if line.components:
        live = {product.id: product.price for product in line.components}
        captured = display.get("components")
        if isinstance(captured, list):
            display["components"] = [
                {**row, "price": str(live[row["product_id"]])}
                if isinstance(row, dict) and row.get("product_id") in live
                else row
                for row in captured
            ]
    return display


def _cart_to_out(cart: Cart | None, db: Session) -> CartOut:
    if cart is None:
        now = datetime.now(UTC)
        return CartOut(
            id=0,
            items=[],
            subtotal=Decimal("0.00"),
            item_count=0,
            created_at=now,
            updated_at=now,
        )
    # One shared pricing rule for the whole cart (#15, #16, #22).
    pricing = svc.calculate_cart_display(db, cart)
    # One bulk load feeds both the ready-to-render lines and the structured rows
    # the client needs to present them in another language.
    characteristics = short_characteristics(db, list(pricing.products.values()))
    items: list[dict] = []
    for item in cart.items:
        line = pricing.lines[item.id]
        info = None
        if line.product is not None:
            product = line.product
            rows = characteristics.get(product.id, [])
            info = {
                "id": product.id,
                "slug": product.slug,
                "name": product.name,
                "category": product.product_type.category.name,
                "specs": [row.display_value for row in rows],
                "short_characteristics": [row.model_dump() for row in rows],
                "price": product.price,
                "cover_image_url": _images(product)[1],
                "is_active": product.is_active,
                "stock_quantity": product.stock_quantity,
            }
        items.append(
            {
                "id": item.id,
                "kind": item.kind,
                "product_id": item.product_id,
                "saved_build_id": item.saved_build_id,
                "product": info,
                "build_snapshot": _display_snapshot(db, cart, item, line),
                "quantity": item.quantity,
                "unit_price": line.unit_price,
                "line_total": line.line_total,
                "is_available": line.is_available,
                "unavailable_reason": line.unavailable_reason,
                "created_at": item.created_at,
                "updated_at": item.updated_at,
            }
        )
    return CartOut(
        id=cart.id,
        items=items,
        subtotal=pricing.subtotal,
        item_count=pricing.item_count,
        created_at=cart.created_at,
        updated_at=cart.updated_at,
    )


def _order_to_out(order: Order) -> OrderOut:
    return OrderOut(
        id=order.id,
        user_id=order.user_id,
        status=order.status,
        total_amount=order.total_amount,
        item_count=order.item_count,
        created_at=order.created_at,
        items=[
            OrderItemOut(
                id=item.id,
                kind=item.kind,
                product_id=item.product_id,
                saved_build_id=item.saved_build_id,
                sku_snapshot=item.sku_snapshot,
                name_snapshot=item.name_snapshot,
                image_url_snapshot=item.image_url_snapshot,
                unit_price=item.unit_price,
                quantity=item.quantity,
                line_total=item.line_total,
                specs_snapshot=item.specs_snapshot or [],
                components_snapshot=item.components_snapshot,
            )
            for item in order.items
        ],
    )


@router.get("", response_model=CartOut)
def get_cart(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> CartOut:
    return _cart_to_out(svc.get_cart(db, current_user), db)


@router.post("/products", response_model=CartOut)
def add_product(
    body: CartAddProductRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> CartOut:
    try:
        svc.add_product_to_cart(db, current_user, body.product_id, body.quantity)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    db.expire_all()
    return _cart_to_out(svc.get_cart(db, current_user), db)


@router.post("/builds", response_model=CartOut)
def add_build(
    body: CartAddBuildRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> CartOut:
    """Add a saved build or a directly configured build to the cart.

    The server re-validates the configuration itself: the client is never
    authoritative about compatibility, prices, stock or component names.
    """
    try:
        if body.saved_build_id is not None:
            svc.add_build_to_cart(
                db,
                current_user,
                body.saved_build_id,
                body.quantity,
                [item.model_dump() for item in body.expected_items]
                if body.expected_items is not None
                else None,
            )
        else:
            svc.add_configuration_to_cart(
                db,
                current_user,
                [item.model_dump() for item in body.items or []],
                body.quantity,
            )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    db.expire_all()
    return _cart_to_out(svc.get_cart(db, current_user), db)


@router.patch("/{item_id}", response_model=CartOut)
def update_quantity(
    item_id: int,
    body: CartUpdateQuantityRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> CartOut:
    try:
        svc.update_cart_quantity(db, item_id, current_user, body.quantity)
    except (ValueError, TypeError) as exc:
        raise HTTPException(
            status_code=404 if "not found" in str(exc).lower() else 422, detail=str(exc)
        ) from exc
    db.expire_all()
    return _cart_to_out(svc.get_cart(db, current_user), db)


@router.delete("/{item_id}", response_model=CartOut)
def remove_item(
    item_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> CartOut:
    try:
        svc.remove_cart_item(db, item_id, current_user)
    except ValueError:
        raise HTTPException(status_code=404, detail="Cart item not found") from None
    db.expire_all()
    return _cart_to_out(svc.get_cart(db, current_user), db)


@router.post("/buy-now", response_model=CheckoutResponse)
def buy_now(
    body: BuyNowRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> CheckoutResponse:
    try:
        order = svc.buy_product_demo(
            db, current_user, body.product_id, body.quantity, str(body.idempotency_key)
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return CheckoutResponse(order=_order_to_out(order))


@router.post("/checkout", response_model=CheckoutResponse)
def checkout(
    body: CheckoutRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> CheckoutResponse:
    try:
        order = svc.checkout_demo(
            db,
            current_user,
            body.expected_total,
            [
                (line.cart_item_id, line.quantity, line.unit_price)
                for line in body.expected_lines
            ],
        )
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    db.refresh(order, ["items"])
    return CheckoutResponse(order=_order_to_out(order))


@router.get("/orders", response_model=list[OrderOut])
def get_orders(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db_session, scope="function"),
) -> list[OrderOut]:
    return [_order_to_out(order) for order in svc.get_user_orders(db, current_user)]
