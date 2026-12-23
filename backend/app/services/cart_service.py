"""Transactional, user-scoped cart and demonstration purchases."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, selectinload

from app.models import (
    Cart,
    CartItem,
    Order,
    OrderItem,
    Product,
    ProductType,
    SavedBuild,
    SavedBuildItem,
    User,
)
from app.services import build_service, cache_invalidation, event_service
from app.services.catalog import _images, short_display_lines
from app.services.compatibility import SLOT_CATEGORIES, check_selections
from app.services.errors import ConflictError


def get_or_create_cart(db: Session, user: User) -> Cart:
    # On-conflict prevents two concurrent requests from creating duplicate carts.
    db.execute(
        insert(Cart)
        .values(user_id=user.id)
        .on_conflict_do_nothing(index_elements=["user_id"])
    )
    cart = db.scalar(select(Cart).where(Cart.user_id == user.id).with_for_update())
    if cart is None:
        raise RuntimeError("Unable to create cart")
    return cart


def get_cart(db: Session, user: User) -> Cart | None:
    return db.scalar(
        select(Cart).where(Cart.user_id == user.id).options(selectinload(Cart.items))
    )


def _product(db: Session, product_id: int, quantity: int = 1) -> Product:
    p = db.get(Product, product_id)
    if p is None or not p.is_active:
        raise ValueError("Product is unavailable")
    if p.stock_quantity < quantity:
        raise ValueError("Insufficient product stock")
    return p


def _build_snapshot(db: Session, selections: dict[str, int], quantity: int) -> dict:
    compatibility = check_selections(db, selections)
    if not compatibility.is_compatible:
        raise ValueError(
            "Build is incomplete, incompatible or not technically verified"
        )
    components = []
    component_pairs: list[tuple[str, Product]] = []
    total = Decimal("0.00")
    for slot, product_id in sorted(selections.items()):
        p = _product(db, product_id, quantity)
        component_pairs.append((slot, p))
        components.append(
            {
                "slot": slot,
                "product_id": p.id,
                "product_name": p.name,
                "price": str(p.price),
            }
        )
        total += p.price
    # Cover follows the single shared rule: the selected case photograph,
    # otherwise the client shows the approved constructor.png fallback.
    cover = build_service.case_cover_url(component_pairs)
    return {
        "components": components,
        "total_price": str(total),
        "cover_image_url": cover,
    }


def selections_from_items(items: list[dict]) -> dict[str, int]:
    """Validate the submitted eight-slot configuration before touching the cart.

    Every cart build is a complete configuration: the same compatibility rules
    that produce the cart snapshot require all eight slots.
    """
    selections: dict[str, int] = {}
    for item in items:
        slot, product_id = item["slot"], item["product_id"]
        if slot in selections:
            raise ValueError(f"Duplicate slot: {slot}")
        selections[slot] = product_id
    missing = sorted(set(SLOT_CATEGORIES) - set(selections))
    if missing:
        raise ValueError("Incomplete configuration: " + ", ".join(missing))
    return selections


def _same_configuration(snapshot: dict | None, selections: dict[str, int]) -> bool:
    """Whether an existing cart line holds exactly the submitted components."""
    try:
        return _selections(snapshot) == selections
    except TypeError, ValueError:
        # A malformed legacy snapshot never matches a valid configuration.
        return False


def _captured_name(snapshot: dict | None) -> str | None:
    """Name captured by the cart line itself, if it has one."""
    if not isinstance(snapshot, dict):
        return None
    name = snapshot.get("name")
    return name if isinstance(name, str) and name.strip() else None


def _same_saved_line(
    snapshot: dict | None, selections: dict[str, int], name: str
) -> bool:
    """Whether a cart line already holds this saved build as it is now.

    A line is the same purchase only when both the components and the captured
    name match. A line added before the saved build was edited keeps its own
    snapshot and is not overwritten by a later addition.
    """
    if not _same_configuration(snapshot, selections):
        return False
    captured = _captured_name(snapshot)
    # A legacy line without a captured name has nothing to preserve.
    return captured is None or captured == name


def _saved_selections(db: Session, build: SavedBuild) -> dict[str, int]:
    return {
        item.slot: item.product_id
        for item in db.scalars(
            select(SavedBuildItem).where(SavedBuildItem.build_id == build.id)
        ).all()
    }


def _merges_with_unnamed_configuration(item: CartItem) -> bool:
    """Whether an unnamed direct configuration may still absorb this cart line.

    A line that captured a user-defined name is a named purchase of its own, even
    after its saved build was deleted (``saved_build_id`` becomes NULL). Merging an
    unnamed configuration into it would erase that name.
    """
    return (
        item.kind == "custom_build"
        and item.saved_build_id is None
        and _captured_name(item.build_snapshot) is None
    )


def _unsaved_build_items(db: Session, cart: Cart) -> list[CartItem]:
    """Own cart lines that a new unnamed configuration may still absorb.

    A detached line (``saved_build_id`` is NULL because its saved build was
    deleted) whose snapshot captured a user-defined name is a named purchase of
    its own: merging an unnamed configuration into it would erase that name, so
    only lines without a valid captured name are candidates.
    """
    return [
        item
        for item in db.scalars(
            select(CartItem)
            .where(
                CartItem.cart_id == cart.id,
                CartItem.kind == "custom_build",
                CartItem.saved_build_id.is_(None),
            )
            .order_by(CartItem.id)
        ).all()
        if _merges_with_unnamed_configuration(item)
    ]


def _saved_build_lines(db: Session, cart: Cart, saved_build_id: int) -> list[CartItem]:
    """Every cart line of this cart that references the saved build.

    The same saved build can be in the cart as several historical versions, so
    all of them are read in a deterministic order instead of one arbitrary row.
    """
    return list(
        db.scalars(
            select(CartItem)
            .where(
                CartItem.cart_id == cart.id,
                CartItem.kind == "custom_build",
                CartItem.saved_build_id == saved_build_id,
            )
            .order_by(CartItem.id)
        ).all()
    )


def _matching_saved_line(
    candidates: list[CartItem], selections: dict[str, int], name: str
) -> CartItem | None:
    """The line that already holds this saved build as it is now.

    An exact named match is preferred over a legacy line whose snapshot has no
    captured name, so a legacy snapshot is only reused when nothing better exists.
    """
    matching = [
        item
        for item in candidates
        if _same_saved_line(item.build_snapshot, selections, name)
    ]
    named = [item for item in matching if _captured_name(item.build_snapshot) == name]
    preferred = named or matching
    return preferred[0] if preferred else None


def add_product_to_cart(
    db: Session, user: User, product_id: int, quantity: int = 1
) -> CartItem:
    cart = get_or_create_cart(db, user)
    existing = db.scalar(
        select(CartItem).where(
            CartItem.cart_id == cart.id,
            CartItem.kind == "product",
            CartItem.product_id == product_id,
        )
    )
    new_qty = quantity + (existing.quantity if existing else 0)
    _product(db, product_id, new_qty)
    if existing:
        existing.quantity = new_qty
        item = existing
    else:
        item = CartItem(
            cart_id=cart.id,
            kind="product",
            product_id=product_id,
            quantity=quantity,
            build_snapshot=None,
        )
        db.add(item)
    item.updated_at = datetime.now(UTC)
    db.flush()
    db.refresh(item)
    return item


def add_build_to_cart(
    db: Session,
    user: User,
    saved_build_id: int,
    quantity: int = 1,
    expected_items: list[dict] | None = None,
) -> CartItem:
    """Add one of the caller's own saved builds, with its own name.

    The name always comes from the stored record of the authenticated user, never
    from the request. When the configurator sends the configuration it verified,
    that configuration is compared with the stored selections and a mismatch is
    rejected before anything in the cart changes.
    """
    build = db.scalar(
        select(SavedBuild).where(
            SavedBuild.id == saved_build_id, SavedBuild.user_id == user.id
        )
    )
    if build is None:
        raise ValueError("Build not found")
    # The stored selections are authoritative; a submitted configuration may only
    # confirm them. Both checks run before the cart is read or written.
    selections = _saved_selections(db, build)
    if expected_items is not None:
        expected = selections_from_items(expected_items)
        if expected != selections:
            raise ValueError(
                "The saved build no longer matches the verified configuration"
            )
        # Exactly the selections that were compared are the ones snapshotted.
        selections = expected
    cart = get_or_create_cart(db, user)
    # All historical versions of this build are candidates, not one arbitrary row:
    # an older line must never hide the line that matches the current build.
    existing = _matching_saved_line(
        _saved_build_lines(db, cart, saved_build_id), selections, build.name
    )
    new_qty = quantity + (existing.quantity if existing else 0)
    snapshot = _build_snapshot(db, selections, new_qty)
    snapshot["name"] = build.name
    if existing:
        existing.quantity = new_qty
        existing.build_snapshot = snapshot
        item = existing
    else:
        item = CartItem(
            cart_id=cart.id,
            kind="custom_build",
            saved_build_id=build.id,
            build_snapshot=snapshot,
            quantity=quantity,
        )
        db.add(item)
    item.updated_at = datetime.now(UTC)
    db.flush()
    db.refresh(item)
    return item


def add_configuration_to_cart(
    db: Session, user: User, items: list[dict], quantity: int = 1
) -> CartItem:
    """Add an explicitly configured build that was never saved.

    The build is stored only as a self-contained cart snapshot: no ``SavedBuild``
    row is created, so a direct purchase never consumes the saved-build quota.
    Adding the same configuration twice raises the quantity of one line; a
    different configuration always becomes its own line. A line that captured a
    user-defined name stays a separate named purchase and is never merged into.
    """
    selections = selections_from_items(items)
    cart = get_or_create_cart(db, user)
    existing = next(
        (
            item
            for item in _unsaved_build_items(db, cart)
            if _same_configuration(item.build_snapshot, selections)
        ),
        None,
    )
    new_qty = quantity + (existing.quantity if existing else 0)
    snapshot = _build_snapshot(db, selections, new_qty)
    if existing:
        existing.quantity = new_qty
        existing.build_snapshot = snapshot
        item = existing
    else:
        item = CartItem(
            cart_id=cart.id,
            kind="custom_build",
            saved_build_id=None,
            build_snapshot=snapshot,
            quantity=quantity,
        )
        db.add(item)
    item.updated_at = datetime.now(UTC)
    db.flush()
    db.refresh(item)
    return item


def _owned_item(db: Session, cart_item_id: int, user: User) -> CartItem:
    # Lock the containing cart before mutation, serializing checkout/add/delete.
    cart_id = db.scalar(
        select(CartItem.cart_id)
        .join(Cart, Cart.id == CartItem.cart_id)
        .where(CartItem.id == cart_item_id, Cart.user_id == user.id)
    )
    if cart_id is None:
        raise ValueError("Cart item not found")
    locked = db.scalar(
        select(Cart.id)
        .where(Cart.id == cart_id, Cart.user_id == user.id)
        .with_for_update()
    )
    if locked is None:
        raise ValueError("Cart item not found")
    item = db.scalar(
        select(CartItem)
        .where(CartItem.id == cart_item_id, CartItem.cart_id == locked)
        .with_for_update()
    )
    if item is None:
        raise ValueError("Cart item not found")
    return item


def update_cart_quantity(
    db: Session, cart_item_id: int, user: User, quantity: int
) -> CartItem:
    item = _owned_item(db, cart_item_id, user)
    if item.kind == "product" and item.product_id is not None:
        _product(db, item.product_id, quantity)
    elif item.kind == "custom_build":
        selections = _selections(item.build_snapshot)
        refreshed = _build_snapshot(db, selections, quantity)
        # The captured name belongs to this line, not to the current saved build.
        name = _captured_name(item.build_snapshot)
        if name is not None:
            refreshed["name"] = name
        item.build_snapshot = refreshed
    else:
        raise ValueError("Invalid cart item")
    item.quantity = quantity
    item.updated_at = datetime.now(UTC)
    db.flush()
    db.refresh(item)
    return item


def remove_cart_item(db: Session, cart_item_id: int, user: User) -> None:
    db.delete(_owned_item(db, cart_item_id, user))
    db.flush()


def get_cart_with_prices(db: Session, user: User) -> Cart | None:
    return get_cart(db, user)


def _selections(snapshot: dict | None) -> dict[str, int]:
    if not isinstance(snapshot, dict) or not isinstance(
        snapshot.get("components"), list
    ):
        raise TypeError("Invalid build snapshot")
    components = snapshot["components"]
    if any(
        not isinstance(row, dict) or "slot" not in row or "product_id" not in row
        for row in components
    ):
        raise ValueError("Invalid build snapshot")
    result = {str(row["slot"]): int(row["product_id"]) for row in components}
    if len(result) != len(components):
        raise ValueError("Duplicate build slots")
    return result


# ── One shared cart pricing rule (#15, #16, #22) ────────────────────────────
#
# `GET /api/v1/cart` and `POST /api/v1/cart/checkout` must never disagree about
# money or availability. Both go through `calculate_cart_display()`; a second
# independent formula is not allowed.

UNAVAILABLE_INACTIVE = "inactive"
UNAVAILABLE_INSUFFICIENT_STOCK = "insufficient_stock"
UNAVAILABLE_MISSING = "missing"
UNAVAILABLE_INVALID_BUILD = "invalid_build"

MONEY_QUANTUM = Decimal("0.01")


def _money(value: Decimal) -> Decimal:
    """Canonical two-decimal amount, never a float."""
    return value.quantize(MONEY_QUANTUM)


@dataclass(frozen=True)
class CartLineDisplay:
    """One cart line priced and qualified by the shared rule."""

    cart_item: CartItem
    unit_price: Decimal
    line_total: Decimal
    is_available: bool
    unavailable_reason: str | None
    product: Product | None
    components: tuple[Product, ...] = ()


@dataclass(frozen=True)
class CartPricing:
    lines: dict[int, CartLineDisplay]
    products: dict[int, Product]
    subtotal: Decimal
    item_count: int


def _referenced_product_ids(cart: Cart) -> list[int]:
    """Every catalog product id a cart line depends on, in a stable order."""
    wanted: list[int] = []
    for item in cart.items:
        if item.kind == "product" and item.product_id is not None:
            wanted.append(item.product_id)
        elif item.kind == "custom_build":
            try:
                # The captured component ids are authoritative, not the current
                # state of the saved build: editing it must not rewrite a cart line.
                wanted.extend(_selections(item.build_snapshot).values())
            except TypeError, ValueError:
                continue
    return list(dict.fromkeys(wanted))


def load_cart_products(db: Session, cart: Cart) -> dict[int, Product]:
    """One batch load for every product the cart lines reference."""
    wanted = _referenced_product_ids(cart)
    if not wanted:
        return {}
    rows = db.scalars(
        select(Product)
        .where(Product.id.in_(wanted))
        .options(
            selectinload(Product.images),
            selectinload(Product.product_type).selectinload(ProductType.category),
        )
    ).all()
    return {product.id: product for product in rows}


def _build_line_display(
    item: CartItem, products: dict[int, Product]
) -> CartLineDisplay:
    try:
        selections = _selections(item.build_snapshot)
    except TypeError, ValueError:
        # A malformed snapshot has no trustworthy price.
        return CartLineDisplay(
            item,
            Decimal("0.00"),
            Decimal("0.00"),
            False,
            UNAVAILABLE_INVALID_BUILD,
            None,
        )
    components: list[Product] = []
    for product_id in selections.values():
        product = products.get(product_id)
        if product is None:
            return CartLineDisplay(
                item, Decimal("0.00"), Decimal("0.00"), False, UNAVAILABLE_MISSING, None
            )
        components.append(product)
    if not components:
        return CartLineDisplay(
            item,
            Decimal("0.00"),
            Decimal("0.00"),
            False,
            UNAVAILABLE_INVALID_BUILD,
            None,
        )
    unit_price = sum((product.price for product in components), Decimal("0.00"))
    if any(not product.is_active for product in components):
        reason: str | None = UNAVAILABLE_INVALID_BUILD
    elif any(product.stock_quantity < item.quantity for product in components):
        reason = UNAVAILABLE_INSUFFICIENT_STOCK
    else:
        reason = None
    return CartLineDisplay(
        item,
        unit_price,
        unit_price * item.quantity,
        reason is None,
        reason,
        None,
        tuple(components),
    )


def calculate_cart_display(
    db: Session, cart: Cart, products: dict[int, Product] | None = None
) -> CartPricing:
    """Price and qualify every cart line with the single shared rule.

    An inactive *existing* product keeps its real current price and is reported
    as `inactive`; it is never silently priced at zero (#15). A build line is
    priced from its captured component ids, so a later edit of the saved build
    cannot change what the line costs (#16).
    """
    catalog = load_cart_products(db, cart) if products is None else products
    lines: dict[int, CartLineDisplay] = {}
    subtotal = Decimal("0.00")
    count = 0
    for item in cart.items:
        if item.kind == "product" and item.product_id is not None:
            product = catalog.get(item.product_id)
            if product is None:
                display = CartLineDisplay(
                    item,
                    Decimal("0.00"),
                    Decimal("0.00"),
                    False,
                    UNAVAILABLE_MISSING,
                    None,
                )
            else:
                if not product.is_active:
                    reason: str | None = UNAVAILABLE_INACTIVE
                elif product.stock_quantity < item.quantity:
                    reason = UNAVAILABLE_INSUFFICIENT_STOCK
                else:
                    reason = None
                display = CartLineDisplay(
                    item,
                    product.price,
                    product.price * item.quantity,
                    reason is None,
                    reason,
                    product,
                )
        elif item.kind == "custom_build":
            display = _build_line_display(item, catalog)
        else:
            display = CartLineDisplay(
                item,
                Decimal("0.00"),
                Decimal("0.00"),
                False,
                UNAVAILABLE_MISSING,
                None,
            )
        lines[item.id] = display
        subtotal += display.line_total
        count += item.quantity
    return CartPricing(
        lines=lines,
        products=catalog,
        subtotal=_money(subtotal),
        item_count=count,
    )


def lock_checkout_products(db: Session, product_ids: list[int]) -> dict[int, Product]:
    """Lock every referenced product in ascending id order (#16).

    A stable lock order keeps two concurrent checkouts and an administrator edit
    from deadlocking, and holding the rows until commit means no price can move
    between the comparison and the insert of the order lines.
    """
    wanted = sorted({product_id for product_id in product_ids})
    if not wanted:
        return {}
    rows = db.scalars(
        select(Product)
        .where(Product.id.in_(wanted))
        .order_by(Product.id)
        .with_for_update()
        .options(
            selectinload(Product.images),
            selectinload(Product.product_type).selectinload(ProductType.category),
        )
    ).all()
    return {product.id: product for product in rows}


def buy_product_demo(
    db: Session, user: User, product_id: int, quantity: int, idempotency_key: str
) -> Order:
    # Serialize this user's purchase attempts through transaction commit.  The
    # unique constraint also protects against callers not taking this lock.
    db.scalar(select(User.id).where(User.id == user.id).with_for_update())
    previous = db.scalar(
        select(Order)
        .where(Order.user_id == user.id, Order.idempotency_key == idempotency_key)
        .options(selectinload(Order.items))
    )
    if previous is not None:
        if (
            len(previous.items) != 1
            or previous.items[0].product_id != product_id
            or previous.items[0].quantity != quantity
        ):
            raise ValueError("Idempotency key was already used for another purchase")
        return previous
    product = _product(db, product_id, quantity)
    _, cover = _images(product)
    # The snapshot is an immutable list of display strings: it records what was
    # shown at purchase time and never re-reads the current characteristics.
    specs_snapshot = short_display_lines(db, [product]).get(product.id, [])
    order = Order(
        user_id=user.id,
        status="completed_demo",
        total_amount=product.price * quantity,
        item_count=quantity,
        idempotency_key=idempotency_key,
    )
    db.add(order)
    db.flush()
    db.add(
        OrderItem(
            order_id=order.id,
            kind="product",
            product_id=product.id,
            saved_build_id=None,
            sku_snapshot=product.sku,
            name_snapshot=product.name,
            image_url_snapshot=cover,
            unit_price=product.price,
            quantity=quantity,
            specs_snapshot=specs_snapshot,
            components_snapshot=None,
        )
    )
    db.flush()
    db.refresh(order, ["items"])
    # Analytics and the purchaser's own order counter only; order processing is
    # never served from the cache.
    cache_invalidation.order_created(db, user.id)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_ORDER,
        event_type="order.created",
        actor=user,
        target_type="order",
        target_id=order.id,
        details={
            "source": "buy_now",
            "item_count": order.item_count,
            "total_amount": str(order.total_amount),
        },
        # Idempotent replays of the same purchase must not duplicate the event.
        event_key=f"order.created:{order.id}",
    )
    return order


def _checkout_component_snapshot(
    item: CartItem, locked: dict[int, Product]
) -> list[dict]:
    """Component rows of a build line, priced from the locked current products."""
    selections = _selections(item.build_snapshot)
    rows: list[dict] = []
    for slot in sorted(selections):
        product = locked[selections[slot]]
        rows.append(
            {
                "slot": slot,
                "product_id": product.id,
                "product_name": product.name,
                "price": str(product.price),
            }
        )
    return rows


def _checkout_build_cover(item: CartItem, locked: dict[int, Product]) -> str | None:
    """Case photograph captured into the order snapshot at checkout.

    Historical order snapshots are never rewritten by later saved-build edits:
    the image is captured once, into `image_url_snapshot`.
    """
    selections = _selections(item.build_snapshot)
    case_id = selections.get("case")
    if case_id is None:
        return None
    product = locked.get(case_id)
    if product is None:
        return None
    return build_service.usable_cover_url(_images(product)[1])


def checkout_demo(
    db: Session,
    user: User,
    expected_total: Decimal,
    expected_lines: list[tuple[int, int, Decimal]] | None = None,
) -> Order:
    """Create the order from the cart the user actually confirmed (#16).

    Ordering matters:

    1. lock the cart, then its items (existing behaviour, serializes checkouts),
    2. lock every referenced product in ascending id order so no price can move
       between the comparison and the insert,
    3. validate activity, stock and the approved compatibility rules (409 before
       any `Order` row exists),
    4. re-price with the *same* rule `GET /cart` used and compare the confirmed
       quote — the total and every single line,
    5. only then create the order, flush and clear the cart.
    """
    # Lock the cart row for the entire transaction. A second request will see
    # an emptied cart after this transaction commits, not create another order.
    cart = db.scalar(select(Cart).where(Cart.user_id == user.id).with_for_update())
    if cart is None:
        raise ValueError("No cart found")
    items = db.scalars(
        select(CartItem)
        .where(CartItem.cart_id == cart.id)
        .order_by(CartItem.id)
        .with_for_update()
    ).all()
    if not items:
        raise ValueError("Cart is empty")

    locked = lock_checkout_products(db, _referenced_product_ids(cart))
    pricing = calculate_cart_display(db, cart, products=locked)

    for line in pricing.lines.values():
        item = line.cart_item
        if not line.is_available:
            raise ValueError(
                "Cart contains an unavailable item; update or remove it first"
            )
        if item.kind == "custom_build":
            # The approved compatibility rules stay authoritative (#9).
            selections = _selections(item.build_snapshot)
            if not check_selections(db, selections).is_compatible:
                raise ValueError(
                    "Build is incomplete, incompatible or not technically verified"
                )
        elif item.kind != "product" or item.product_id is None:
            raise ValueError("Cart contains an invalid or unavailable item")

    actual_total = pricing.subtotal
    if _money(actual_total) != _money(expected_total):
        raise ConflictError("Cart price changed; refresh and confirm")
    if expected_lines is not None:
        confirmed = sorted(expected_lines, key=lambda row: (row[0], row[1], row[2]))
        current = sorted(
            (
                item.id,
                item.quantity,
                _money(line.unit_price),
            )
            for item, line in (
                (line.cart_item, line) for line in pricing.lines.values()
            )
        )
        if [(row[0], row[1], _money(row[2])) for row in confirmed] != current:
            raise ConflictError("Cart composition changed; refresh and confirm")

    cart_spec_lines = short_display_lines(db, list(locked.values()))
    snapshots: list[dict] = []
    item_count = 0
    for line in pricing.lines.values():
        item = line.cart_item
        if item.kind == "product" and item.product_id is not None:
            product = locked[item.product_id]
            snapshots.append(
                {
                    "kind": "product",
                    "product_id": product.id,
                    "saved_build_id": None,
                    "sku_snapshot": product.sku,
                    "name_snapshot": product.name,
                    # The cover actually referenced by this purchase; the file is
                    # kept alive for the order even if the gallery drops it (#12).
                    "image_url_snapshot": _images(product)[1],
                    "unit_price": line.unit_price,
                    "quantity": item.quantity,
                    "specs_snapshot": cart_spec_lines.get(product.id, []),
                    "components_snapshot": None,
                }
            )
        else:
            # Cart belongs to this user. Snapshot is immutable even when the
            # saved build was later edited or removed.
            build = (
                db.get(SavedBuild, item.saved_build_id) if item.saved_build_id else None
            )
            if build is not None and build.user_id != user.id:
                raise ValueError("Build does not belong to this user")
            # The captured name is the user's own name: it is stored verbatim,
            # never retitled, prefixed or translated. Only a configuration the
            # user never named falls back to the generic title.
            name = _captured_name(item.build_snapshot) or (
                build.name if build else None
            )
            snapshots.append(
                {
                    "kind": "custom_build",
                    "product_id": None,
                    "saved_build_id": build.id if build else None,
                    "sku_snapshot": None,
                    "name_snapshot": name or "Сборка ПК",
                    "image_url_snapshot": _checkout_build_cover(item, locked),
                    "unit_price": line.unit_price,
                    "quantity": item.quantity,
                    "specs_snapshot": [],
                    "components_snapshot": _checkout_component_snapshot(item, locked),
                }
            )
        item_count += item.quantity

    order = Order(
        user_id=user.id,
        status="completed_demo",
        total_amount=actual_total,
        item_count=item_count,
    )
    db.add(order)
    db.flush()
    for snapshot in snapshots:
        db.add(OrderItem(order_id=order.id, **snapshot))
    db.flush()
    db.execute(delete(CartItem).where(CartItem.cart_id == cart.id))
    db.flush()
    db.refresh(order)
    cache_invalidation.order_created(db, user.id)
    event_service.record_event(
        db,
        category=event_service.CATEGORY_ORDER,
        event_type="order.created",
        actor=user,
        target_type="order",
        target_id=order.id,
        details={
            "source": "cart",
            "item_count": order.item_count,
            "total_amount": str(order.total_amount),
        },
        event_key=f"order.created:{order.id}",
    )
    return order


def get_user_orders(db: Session, user: User) -> list[Order]:
    return list(
        db.scalars(
            select(Order)
            .where(Order.user_id == user.id)
            .options(selectinload(Order.items))
            .order_by(Order.created_at.desc(), Order.id.desc())
        ).all()
    )
