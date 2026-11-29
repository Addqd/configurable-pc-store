"""Private favorites catalog: ownership, filtering, pagination and contracts.

Every test here needs the isolated PostgreSQL database described in
`tests/conftest.py`; without `PC_BUILDER_TEST_DATABASE_URL` the whole module skips
through the existing `test_engine` fixture.
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from secrets import token_hex

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Category, Favorite, Manufacturer, Product, ProductType, Review
from tests.conftest import create_account

PRODUCTS = "/api/v1/favorites/products"
FILTERS = "/api/v1/favorites/filters"
PUBLIC_PRODUCTS = "/api/v1/products"


def make_products(
    db: Session,
    count: int,
    *,
    prefix: str,
    base_price: int = 1000,
    colors: list[str] | None = None,
    on_sale: bool = False,
) -> list[Product]:
    """Active products of one fresh category with deterministic values."""
    suffix = token_hex(4)
    category = Category(
        slug=f"favtests-{prefix}-{suffix}",
        name=f"FavTests {prefix} {suffix}",
        sort_order=500,
    )
    db.add(category)
    db.flush()
    maker = Manufacturer(
        slug=f"favmaker-{prefix}-{suffix}", name=f"FavMaker {prefix} {suffix}"
    )
    db.add(maker)
    db.flush()
    product_type = ProductType(
        category_id=category.id,
        slug=f"favkind-{prefix}-{suffix}",
        name=f"FavKind {prefix} {suffix}",
    )
    db.add(product_type)
    db.flush()
    products: list[Product] = []
    for index in range(count):
        product = Product(
            product_type_id=product_type.id,
            manufacturer_id=maker.id,
            slug=f"fav-{prefix}-{suffix}-{index}",
            sku=f"FAV-{prefix.upper()}-{suffix}-{index}",
            name=f"{prefix.upper()} item {index:02d} {suffix}",
            description="favorites catalog probe",
            price=Decimal(base_price + index * 10),
            stock_quantity=5,
            color=colors[index % len(colors)] if colors else None,
            on_sale=on_sale,
            is_active=True,
            listed_at=date(2026, 1, 1) + timedelta(days=index),
        )
        db.add(product)
        products.append(product)
    db.flush()
    return products


def favourite(db: Session, user_id: int, products: list[Product]) -> None:
    for product in products:
        db.add(Favorite(user_id=user_id, product_id=product.id))
    db.flush()


def rate(db: Session, product: Product, stars: int) -> None:
    """A published store review, so the product has a real average rating."""
    db.add(
        Review(
            product_id=product.id,
            rating=stars,
            body="probe review",
            source="admin",
            author_name="Store",
            is_published=True,
        )
    )
    db.flush()


def names(response) -> list[str]:
    assert response.status_code == 200, response.text
    return [item["name"] for item in response.json()["items"]]


def test_favorites_catalog_requires_authentication(api_client: TestClient):
    assert api_client.get(PRODUCTS).status_code == 401
    assert api_client.get(FILTERS).status_code == 401
    # The pre-existing favorite endpoints keep their behaviour.
    assert api_client.get("/api/v1/favorites").status_code == 401


def test_favorites_are_isolated_between_accounts(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    mine = make_products(test_db_session, 2, prefix="isolation-a")
    theirs = make_products(test_db_session, 3, prefix="isolation-b")
    other = create_account(api_client)
    favourite(test_db_session, registered_user["id"], mine)
    favourite(test_db_session, other["id"], theirs)

    first = api_client.get(PRODUCTS, headers=registered_user["headers"])
    second = api_client.get(PRODUCTS, headers=other["headers"])
    assert first.json()["total"] == 2
    assert second.json()["total"] == 3
    assert set(names(first)) == {product.name for product in mine}
    assert set(names(second)) == {product.name for product in theirs}

    # A client-supplied user id may never select another account's favorites.
    spoofed = api_client.get(
        PRODUCTS, headers=registered_user["headers"], params={"user_id": other["id"]}
    )
    assert set(names(spoofed)) == {product.name for product in mine}

    first_filters = api_client.get(FILTERS, headers=registered_user["headers"]).json()
    second_filters = api_client.get(FILTERS, headers=other["headers"]).json()
    assert {item["name"] for item in first_filters["categories"]} == {
        mine[0].product_type.category.name
    }
    assert {item["name"] for item in second_filters["categories"]} == {
        theirs[0].product_type.category.name
    }
    assert {item["name"] for item in first_filters["types"]} == {
        mine[0].product_type.name
    }
    assert {item["name"] for item in second_filters["types"]} == {
        theirs[0].product_type.name
    }
    assert {item["name"] for item in first_filters["manufacturers"]} == {
        mine[0].manufacturer.name
    }


def test_empty_favorites_returns_an_empty_page(
    api_client: TestClient, registered_user: dict
):
    response = api_client.get(PRODUCTS, headers=registered_user["headers"])
    assert response.status_code == 200
    body = response.json()
    assert body == {
        "items": [],
        "total": 0,
        "page": 1,
        "page_size": 49,
        "total_pages": 1,
    }
    filters = api_client.get(FILTERS, headers=registered_user["headers"]).json()
    assert filters == {
        "categories": [],
        "types": [],
        "colors": [],
        "manufacturers": [],
    }


def test_page_size_is_capped_at_49_and_totals_are_exact(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    products = make_products(test_db_session, 50, prefix="paging")
    favourite(test_db_session, registered_user["id"], products)
    headers = registered_user["headers"]

    first = api_client.get(PRODUCTS, headers=headers).json()
    assert (first["total"], first["page_size"], first["total_pages"]) == (50, 49, 2)
    assert len(first["items"]) == 49

    second = api_client.get(PRODUCTS, headers=headers, params={"page": 2}).json()
    assert (second["page"], second["total"], len(second["items"])) == (2, 50, 1)

    # No favorite is served twice and none is lost between the two pages.
    served = {item["id"] for item in first["items"]} | {
        item["id"] for item in second["items"]
    }
    assert served == {product.id for product in products}

    smaller = api_client.get(PRODUCTS, headers=headers, params={"page_size": 10}).json()
    assert (smaller["page_size"], smaller["total_pages"], len(smaller["items"])) == (
        10,
        5,
        10,
    )

    assert (
        api_client.get(PRODUCTS, headers=headers, params={"page_size": 50}).status_code
        == 422
    )
    assert (
        api_client.get(PRODUCTS, headers=headers, params={"page": 0}).status_code == 422
    )


def test_single_favorite_has_one_page(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    [product] = make_products(test_db_session, 1, prefix="single")
    favourite(test_db_session, registered_user["id"], [product])
    body = api_client.get(PRODUCTS, headers=registered_user["headers"]).json()
    assert (body["total"], body["total_pages"], len(body["items"])) == (1, 1, 1)


def test_sorting_by_price_rating_and_date(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    products = make_products(test_db_session, 3, prefix="sorting", base_price=1000)
    favourite(test_db_session, registered_user["id"], products)
    # Ascending price, descending listing date: the three orders differ.
    rate(test_db_session, products[0], 3)
    rate(test_db_session, products[1], 5)
    rate(test_db_session, products[2], 1)
    headers = registered_user["headers"]
    expected_price = [product.name for product in products]
    expected_newest = [product.name for product in reversed(products)]

    assert (
        names(api_client.get(PRODUCTS, headers=headers, params={"sort": "price_asc"}))
        == expected_price
    )
    assert names(
        api_client.get(PRODUCTS, headers=headers, params={"sort": "price_desc"})
    ) == list(reversed(expected_price))
    assert (
        names(api_client.get(PRODUCTS, headers=headers, params={"sort": "newest"}))
        == expected_newest
    )
    assert (
        names(api_client.get(PRODUCTS, headers=headers, params={"sort": "oldest"}))
        == expected_price
    )
    assert names(
        api_client.get(PRODUCTS, headers=headers, params={"sort": "rating_high"})
    ) == [
        products[1].name,
        products[0].name,
        products[2].name,
    ]
    assert names(
        api_client.get(PRODUCTS, headers=headers, params={"sort": "rating_low"})
    ) == [
        products[2].name,
        products[0].name,
        products[1].name,
    ]
    assert (
        api_client.get(
            PRODUCTS, headers=headers, params={"sort": "unknown"}
        ).status_code
        == 422
    )


def test_filters_search_and_combinations(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    gpus = make_products(
        test_db_session, 2, prefix="filtgpu", colors=["Чёрный", "Белый"], on_sale=True
    )
    cpus = make_products(test_db_session, 2, prefix="filtcpu", colors=["Белый"])
    favourite(test_db_session, registered_user["id"], gpus + cpus)
    headers = registered_user["headers"]
    gpu_category = gpus[0].product_type.category.slug
    gpu_type = gpus[0].product_type.slug
    gpu_maker = gpus[0].manufacturer.slug
    cpu_category = cpus[0].product_type.category.slug

    assert set(
        names(
            api_client.get(
                PRODUCTS, headers=headers, params={"categories": gpu_category}
            )
        )
    ) == {product.name for product in gpus}
    assert set(
        names(api_client.get(PRODUCTS, headers=headers, params={"types": gpu_type}))
    ) == {product.name for product in gpus}
    assert set(
        names(
            api_client.get(
                PRODUCTS, headers=headers, params={"manufacturers": gpu_maker}
            )
        )
    ) == {product.name for product in gpus}
    assert set(
        names(api_client.get(PRODUCTS, headers=headers, params={"colors": "Белый"}))
    ) == {gpus[1].name, cpus[0].name, cpus[1].name}
    assert set(
        names(api_client.get(PRODUCTS, headers=headers, params={"sale": "true"}))
    ) == {product.name for product in gpus}
    searched = api_client.get(PRODUCTS, headers=headers, params={"q": "FILTCPU"}).json()
    assert {item["name"] for item in searched["items"]} == {
        product.name for product in cpus
    }

    combined = api_client.get(
        PRODUCTS,
        headers=headers,
        params={
            "categories": f"{gpu_category},{cpu_category}",
            "colors": "Белый",
            "sort": "price_desc",
        },
    ).json()
    assert combined["total"] == 3
    assert combined["items"][0]["name"] == cpus[1].name

    empty = api_client.get(
        PRODUCTS,
        headers=headers,
        params={"categories": gpu_category, "colors": "Серебристый"},
    ).json()
    assert (empty["total"], empty["total_pages"], empty["items"]) == (0, 1, [])

    # Filter metadata stays scoped to the same favorite set, never to the whole
    # catalog. Dependent groups narrow, the category list never does: the drawer has
    # to keep offering every favourited category for a multi-selection.
    narrowed = api_client.get(
        FILTERS, headers=headers, params={"categories": cpu_category}
    ).json()
    assert {item["name"] for item in narrowed["categories"]} == {
        gpus[0].product_type.category.name,
        cpus[0].product_type.category.name,
    }
    assert {item["name"] for item in narrowed["types"]} == {cpus[0].product_type.name}
    assert {item["name"] for item in narrowed["manufacturers"]} == {
        cpus[0].manufacturer.name
    }
    assert set(narrowed["colors"]) == {"Белый"}


def test_category_options_stay_complete_and_selectable(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    """Selecting one favourite category never removes the other ones.

    The drawer offers a multi-selection: after picking GPUs the CPU checkbox is still
    there, applying both sends both category slugs, dependent groups keep narrowing,
    and no category of another account or of the public catalog appears.
    """
    gpus = make_products(test_db_session, 1, prefix="poolgpu", colors=["Чёрный"])
    cpus = make_products(test_db_session, 1, prefix="poolcpu", colors=["Белый"])
    favourite(test_db_session, registered_user["id"], gpus + cpus)
    headers = registered_user["headers"]
    gpu_category = gpus[0].product_type.category.slug
    cpu_category = cpus[0].product_type.category.slug
    both_names = {
        gpus[0].product_type.category.name,
        cpus[0].product_type.category.name,
    }

    offered = api_client.get(FILTERS, headers=headers).json()
    assert {item["name"] for item in offered["categories"]} == both_names

    # Selecting GPUs must not hide the favourited CPU category.
    after_gpu = api_client.get(
        FILTERS, headers=headers, params={"categories": gpu_category}
    ).json()
    assert {item["name"] for item in after_gpu["categories"]} == both_names
    assert {item["name"] for item in after_gpu["types"]} == {gpus[0].product_type.name}
    assert set(after_gpu["colors"]) == {"Чёрный"}

    # Both categories selected together stay available.
    after_both = api_client.get(
        FILTERS,
        headers=headers,
        params={"categories": f"{gpu_category},{cpu_category}"},
    ).json()
    assert {item["name"] for item in after_both["categories"]} == both_names
    assert {item["name"] for item in after_both["types"]} == {
        gpus[0].product_type.name,
        cpus[0].product_type.name,
    }

    # Applying both categories returns the favourites of both.
    applied = api_client.get(
        PRODUCTS,
        headers=headers,
        params={"categories": f"{gpu_category},{cpu_category}"},
    ).json()
    assert applied["total"] == 2
    assert {item["name"] for item in applied["items"]} == {
        gpus[0].name,
        cpus[0].name,
    }

    # Another account sees neither the categories nor the products.
    other = create_account(api_client)
    assert api_client.get(FILTERS, headers=other["headers"]).json()["categories"] == []
    assert (
        api_client.get(
            FILTERS, headers=other["headers"], params={"categories": gpu_category}
        ).json()["categories"]
        == []
    )
    assert (
        api_client.get(
            PRODUCTS, headers=other["headers"], params={"categories": gpu_category}
        ).json()["total"]
        == 0
    )

    # A public catalog category the account never favourited is not offered either.
    public_only = api_client.get(
        FILTERS, headers=headers, params={"categories": "monitor"}
    ).json()
    assert {item["name"] for item in public_only["categories"]} == both_names


def test_removing_a_favorite_updates_list_and_profile_count(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    products = make_products(test_db_session, 2, prefix="removal")
    headers = registered_user["headers"]
    for product in products:
        assert (
            api_client.post(
                f"/api/v1/favorites/{product.id}", headers=headers
            ).status_code
            == 200
        )

    listed = api_client.get(PRODUCTS, headers=headers).json()
    assert listed["total"] == 2
    assert (
        api_client.get("/api/v1/profile", headers=headers).json()["favorite_count"] == 2
    )

    assert (
        api_client.delete(
            f"/api/v1/favorites/{products[0].id}", headers=headers
        ).status_code
        == 204
    )
    after = api_client.get(PRODUCTS, headers=headers).json()
    assert after["total"] == 1
    assert [item["id"] for item in after["items"]] == [products[1].id]
    assert (
        api_client.get("/api/v1/profile", headers=headers).json()["favorite_count"] == 1
    )


def test_inactive_products_are_excluded_from_list_and_counter(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    products = make_products(test_db_session, 2, prefix="inactive")
    favourite(test_db_session, registered_user["id"], products)
    headers = registered_user["headers"]
    assert api_client.get(PRODUCTS, headers=headers).json()["total"] == 2

    products[0].is_active = False
    test_db_session.flush()

    listed = api_client.get(PRODUCTS, headers=headers).json()
    assert [item["id"] for item in listed["items"]] == [products[1].id]
    assert listed["total"] == 1
    # The counter follows the same set the page shows.
    assert (
        api_client.get("/api/v1/profile", headers=headers).json()["favorite_count"] == 1
    )


def test_repeated_add_and_remove_stay_idempotent(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    [product] = make_products(test_db_session, 1, prefix="idempotent")
    headers = registered_user["headers"]
    path = f"/api/v1/favorites/{product.id}"
    assert api_client.post(path, headers=headers).status_code == 200
    assert api_client.post(path, headers=headers).status_code == 200
    assert api_client.get(PRODUCTS, headers=headers).json()["total"] == 1
    assert api_client.delete(path, headers=headers).status_code == 204
    assert api_client.delete(path, headers=headers).status_code == 204
    assert api_client.get(PRODUCTS, headers=headers).json()["total"] == 0


def test_public_catalog_is_unaffected(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    products = make_products(test_db_session, 2, prefix="public")
    favourite(test_db_session, registered_user["id"], products)
    public = api_client.get(PUBLIC_PRODUCTS)
    assert public.status_code == 200
    body = public.json()
    assert set(body) == {"items", "total", "page", "page_size", "total_pages"}
    assert body["total"] >= 2
    # The public catalog is still global and still filters by slug: favouriting a
    # product does not change what the catalog returns.
    scoped = api_client.get(
        PUBLIC_PRODUCTS,
        params={"categories": products[0].product_type.category.slug},
    ).json()
    assert {item["name"] for item in scoped["items"]} == {
        product.name for product in products
    }
    assert api_client.get("/api/v1/products/filters").status_code == 200


def test_favorites_response_contracts(
    api_client: TestClient, registered_user: dict, test_db_session: Session
):
    [product] = make_products(test_db_session, 1, prefix="contract", colors=["Белый"])
    favourite(test_db_session, registered_user["id"], [product])
    headers = registered_user["headers"]

    item = api_client.get(PRODUCTS, headers=headers).json()["items"][0]
    assert set(item) >= {
        "id",
        "slug",
        "name",
        "price",
        "short_characteristics",
        "color",
        "on_sale",
        "is_active",
        "cover_image_url",
        "images",
        "average_rating",
        "review_count",
        "category",
        "product_type",
        "manufacturer",
    }
    assert set(item["category"]) == {"id", "slug", "name", "sort_order"}
    assert set(item["product_type"]) == {"id", "category_id", "slug", "name"}
    assert set(item["manufacturer"]) == {"id", "slug", "name"}
    assert isinstance(item["short_characteristics"], list)
    assert item["color"] == "Белый"
    assert item["is_active"] is True

    filters = api_client.get(FILTERS, headers=headers).json()
    assert set(filters) == {"categories", "types", "colors", "manufacturers"}
    assert filters["colors"] == ["Белый"]
