"""Merge case-only cooling socket options and prevent case-only dictionary duplicates.

Revision ID: f4a2b7c9d601
Revises: e8b4c2d7a619

AM4/am4 and AM5/am5 were independently inserted into the cooling category's
supported_sockets dictionary by the restoration migration. Retain the canonical
uppercase options, repoint product associations, and remove the lowercase rows.
A unique functional index then rejects future case/edge-whitespace duplicates
within any characteristic definition.

This revision is intentionally irreversible: historical casing of a product
association cannot be reconstructed after merging equivalent values.
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "f4a2b7c9d601"
down_revision = "e8b4c2d7a619"
branch_labels = None
depends_on = None

_CANONICAL_PAIRS = (("AM4", "am4"), ("AM5", "am5"))
_INDEX_NAME = "uq_characteristic_options_name_value_ci"


def upgrade() -> None:
    if op.get_context().as_sql:
        raise RuntimeError("This data migration requires online verification.")

    connection = op.get_bind()
    categories = sa.table(
        "categories",
        sa.column("id", sa.BigInteger()),
        sa.column("slug", sa.String(64)),
    )
    characteristics = sa.table(
        "characteristics",
        sa.column("id", sa.BigInteger()),
        sa.column("category_id", sa.BigInteger()),
        sa.column("code", sa.String(64)),
    )
    options = sa.table(
        "characteristic_options",
        sa.column("id", sa.BigInteger()),
        sa.column("characteristic_name_id", sa.BigInteger()),
        sa.column("value", sa.String(500)),
    )
    associations = sa.table(
        "product_characteristics",
        sa.column("product_id", sa.BigInteger()),
        sa.column("characteristic_id", sa.BigInteger()),
        sa.column("characteristic_option_id", sa.BigInteger()),
        sa.column("quantity", sa.Integer()),
    )

    # Identify the intended characteristic by stable category/code, not by
    # identity sequence values, which may differ between environments.
    definitions = connection.execute(
        sa.select(characteristics.c.id)
        .select_from(
            characteristics.join(
                categories,
                characteristics.c.category_id == categories.c.id,
            )
        )
        .where(
            categories.c.slug == "cooling",
            characteristics.c.code == "supported_sockets",
        )
    ).all()
    if len(definitions) != 1:
        raise RuntimeError("Expected exactly one cooling/supported_sockets definition.")
    characteristic_id = definitions[0].id

    expected_values = {value for pair in _CANONICAL_PAIRS for value in pair}
    option_rows = connection.execute(
        sa.select(options.c.id, options.c.value)
        .where(
            options.c.characteristic_name_id == characteristic_id,
            options.c.value.in_(expected_values),
        )
        .with_for_update()
    ).all()
    by_value = {row.value: row.id for row in option_rows}
    if len(option_rows) != len(expected_values) or set(by_value) != expected_values:
        raise RuntimeError("The four verified socket options are missing or changed.")

    # We are adding an index across the entire dictionary, not just sockets.
    # Refuse to merge anything if new/unreviewed duplicates have appeared.
    normalized = sa.func.lower(sa.func.btrim(options.c.value))
    duplicate_groups = connection.execute(
        sa.select(options.c.characteristic_name_id, normalized)
        .group_by(options.c.characteristic_name_id, normalized)
        .having(sa.func.count() > 1)
    ).all()
    expected_groups = {(characteristic_id, "am4"), (characteristic_id, "am5")}
    found_groups = {(row[0], row[1]) for row in duplicate_groups}
    if found_groups != expected_groups:
        raise RuntimeError(
            "Unexpected case-insensitive dictionary duplicates; manual review required."
        )

    affected_ids = list(by_value.values())
    existing_links = connection.execute(
        sa.select(
            associations.c.product_id,
            associations.c.characteristic_option_id,
            associations.c.quantity,
        )
        .where(
            associations.c.characteristic_id == characteristic_id,
            associations.c.characteristic_option_id.in_(affected_ids),
        )
        .with_for_update()
    ).all()
    # Socket compatibility represents membership, not repeated quantities.
    # Never silently discard or combine nonstandard quantities.
    if any(row.quantity != 1 for row in existing_links):
        raise RuntimeError(
            "Unexpected socket association quantity; refusing a lossy merge."
        )

    for canonical, alias in _CANONICAL_PAIRS:
        canonical_id = by_value[canonical]
        alias_id = by_value[alias]
        already_canonical = {
            row.product_id
            for row in existing_links
            if row.characteristic_option_id == canonical_id
        }
        for row in existing_links:
            if row.characteristic_option_id != alias_id:
                continue
            predicate = sa.and_(
                associations.c.product_id == row.product_id,
                associations.c.characteristic_id == characteristic_id,
                associations.c.characteristic_option_id == alias_id,
            )
            if row.product_id in already_canonical:
                # The same product already has the canonical option: removing
                # the alias avoids a composite-primary-key collision.
                result = connection.execute(sa.delete(associations).where(predicate))
            else:
                result = connection.execute(
                    sa.update(associations)
                    .where(predicate)
                    .values(characteristic_option_id=canonical_id)
                )
            if result.rowcount != 1:
                raise RuntimeError("Socket association changed during migration.")

        remaining = connection.scalar(
            sa.select(sa.func.count())
            .select_from(associations)
            .where(
                associations.c.characteristic_id == characteristic_id,
                associations.c.characteristic_option_id == alias_id,
            )
        )
        if remaining:
            raise RuntimeError("Lowercase socket option still has product references.")
        deleted = connection.execute(
            sa.delete(options).where(
                options.c.id == alias_id,
                options.c.characteristic_name_id == characteristic_id,
                options.c.value == alias,
            )
        )
        if deleted.rowcount != 1:
            raise RuntimeError("Lowercase socket option changed during migration.")

    # The original exact-string UNIQUE constraint remains in place; this adds
    # protection against casing and leading/trailing whitespace differences.
    # PostgreSQL creates the index transactionally along with the data changes.
    op.create_index(
        _INDEX_NAME,
        "characteristic_options",
        [
            "characteristic_name_id",
            sa.func.lower(sa.func.btrim(sa.column("value", sa.String(500)))),
        ],
        unique=True,
    )


def downgrade() -> None:
    raise RuntimeError(
        "Irreversible socket alias merge: the original per-product option casing "
        "cannot be reconstructed. Restore a verified pre-migration backup."
    )
