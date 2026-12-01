"""Regenerate legacy TYPE-prefixed SKUs using category and manufacturer slugs.

Revision ID: e8b4c2d7a619
Revises: c6a9e2f4b817

Matches the corrected admin SKU format: category (up to 4 characters),
manufacturer (up to 3 characters), and 6 random uppercase hex characters.
Only products.sku is updated. Existing non-TYPE SKUs and order snapshots
are left unchanged. The database UNIQUE constraint remains authoritative.
"""

from __future__ import annotations

import re
import secrets

import sqlalchemy as sa

from alembic import op

revision = "e8b4c2d7a619"
down_revision = "c6a9e2f4b817"
branch_labels = None
depends_on = None

_NON_ALNUM = re.compile(r"[^A-Za-z0-9]+")


def _type_prefix(value: str, length: int) -> str:
    cleaned = _NON_ALNUM.sub("", value.upper())
    return cleaned[:length] or "PC"


def upgrade() -> None:
    connection = op.get_bind()
    products = sa.table(
        "products",
        sa.column("id", sa.BigInteger()),
        sa.column("sku", sa.String(80)),
        sa.column("product_type_id", sa.BigInteger()),
        sa.column("manufacturer_id", sa.BigInteger()),
    )
    product_types = sa.table(
        "product_types",
        sa.column("id", sa.BigInteger()),
        sa.column("category_id", sa.BigInteger()),
    )
    categories = sa.table(
        "categories",
        sa.column("id", sa.BigInteger()),
        sa.column("slug", sa.String(64)),
    )
    manufacturers = sa.table(
        "manufacturers",
        sa.column("id", sa.BigInteger()),
        sa.column("slug", sa.String(120)),
    )
    rows = connection.execute(
        sa.select(
            products.c.id,
            categories.c.slug.label("category_slug"),
            manufacturers.c.slug.label("manufacturer_slug"),
        )
        .select_from(
            products.join(
                product_types, products.c.product_type_id == product_types.c.id
            )
            .join(categories, product_types.c.category_id == categories.c.id)
            .join(manufacturers, products.c.manufacturer_id == manufacturers.c.id)
        )
        .where(products.c.sku.like("TYPE-%"))
        .order_by(products.c.id)
    ).all()

    for row in rows:
        category = _type_prefix(row.category_slug, 4)
        manufacturer = _type_prefix(row.manufacturer_slug, 3)
        sku = f"{category}-{manufacturer}-{secrets.token_hex(3).upper()}"
        connection.execute(
            sa.update(products).where(products.c.id == row.id).values(sku=sku)
        )


def downgrade() -> None:
    raise RuntimeError("Irreversible SKU regeneration; restore a backup to undo.")
