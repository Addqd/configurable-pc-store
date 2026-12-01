"""Regenerate SKUs for the 51 products in the verified catalog export.

Revision ID: c6a9e2f4b817
Revises: 9f4c2a7e6b31

Source: data-1796124504671.csv (51 products, all existing SKUs DEMO-0001
through DEMO-0051). New SKUs were generated with the existing admin service
algorithm (type slug prefix, manufacturer slug prefix, random uppercase
hexadecimal suffix). The mapping is frozen so retries and downgrade are safe.
Only products.sku is written; historical order and analytics snapshots remain
untouched.
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "c6a9e2f4b817"
down_revision = "9f4c2a7e6b31"
branch_labels = None
depends_on = None

# Product ID -> (name, type slug, manufacturer slug, old SKU, new SKU).
PRODUCTS = {
    1: (
        "Игровой ПК PowerPlay",
        "type-416a16e4086eb8bd",
        "pc-builder",
        "DEMO-0001",
        "TYPE-PCB-1E3CCA",
    ),
    2: (
        "Игровой ПК Ultra",
        "type-416a16e4086eb8bd",
        "pc-builder",
        "DEMO-0002",
        "TYPE-PCB-0C8C71",
    ),
    3: (
        "Игровой ПК ProMax",
        "type-416a16e4086eb8bd",
        "pc-builder",
        "DEMO-0003",
        "TYPE-PCB-A792BC",
    ),
    4: (
        "Стриминговый ПК StreamX",
        "type-416a16e4086eb8bd",
        "pc-builder",
        "DEMO-0004",
        "TYPE-PCB-24574C",
    ),
    5: (
        "Рабочая станция WorkPro",
        "type-f58a4ac6f9e7441d",
        "pc-builder",
        "DEMO-0005",
        "TYPE-PCB-8E9BA7",
    ),
    6: (
        "Компактный ПК MiniCube",
        "type-7dbb8d218cf94f3c",
        "pc-builder",
        "DEMO-0006",
        "TYPE-PCB-01F8FE",
    ),
    7: (
        "MSI GeForce RTX 4070 SUPER Gaming X Slim 12G",
        "type-d6247f3dccd44bad",
        "msi",
        "DEMO-0007",
        "TYPE-MSI-3EF746",
    ),
    8: (
        "ASUS GeForce RTX 4070 Ti SUPER TUF Gaming 16G",
        "type-d6247f3dccd44bad",
        "asus",
        "DEMO-0008",
        "TYPE-ASU-9203BC",
    ),
    9: (
        "Gigabyte GeForce RTX 4080 SUPER Gaming OC 16G",
        "type-d6247f3dccd44bad",
        "gigabyte",
        "DEMO-0009",
        "TYPE-GIG-3C23D1",
    ),
    10: (
        "Sapphire Radeon RX 7800 XT Nitro+ 16G",
        "type-d6247f3dccd44bad",
        "sapphire",
        "DEMO-0010",
        "TYPE-SAP-47E01A",
    ),
    11: (
        "XFX Radeon RX 7900 GRE Merc 319 16G",
        "type-d6247f3dccd44bad",
        "xfx",
        "DEMO-0011",
        "TYPE-XFX-12E33B",
    ),
    12: (
        "ASUS GeForce RTX 4090 ROG Strix 24G",
        "type-d6247f3dccd44bad",
        "asus",
        "DEMO-0012",
        "TYPE-ASU-C59DCF",
    ),
    13: (
        "AMD Ryzen 5 7600",
        "type-9bd88f2485acbb94",
        "amd",
        "DEMO-0013",
        "TYPE-AMD-B4B7CC",
    ),
    14: (
        "AMD Ryzen 7 7800X3D",
        "type-9bd88f2485acbb94",
        "amd",
        "DEMO-0014",
        "TYPE-AMD-9AAF2E",
    ),
    15: (
        "Intel Core i5-14600KF",
        "type-9bd88f2485acbb94",
        "intel",
        "DEMO-0015",
        "TYPE-INT-99DFD7",
    ),
    16: (
        "Intel Core i7-14700KF",
        "type-9bd88f2485acbb94",
        "intel",
        "DEMO-0016",
        "TYPE-INT-E9E9BE",
    ),
    17: (
        "AMD Ryzen 9 7950X",
        "type-9bd88f2485acbb94",
        "amd",
        "DEMO-0017",
        "TYPE-AMD-A8E518",
    ),
    18: (
        "Intel Core i9-14900KF",
        "type-9bd88f2485acbb94",
        "intel",
        "DEMO-0018",
        "TYPE-INT-E67BD5",
    ),
    19: (
        "MSI MAG B650 Tomahawk WiFi",
        "type-509c0a93349416ca",
        "msi",
        "DEMO-0019",
        "TYPE-MSI-BFF27D",
    ),
    20: (
        "ASUS ROG Strix B650E-F Gaming WiFi",
        "type-509c0a93349416ca",
        "asus",
        "DEMO-0020",
        "TYPE-ASU-E07B21",
    ),
    21: (
        "Gigabyte Z790 AORUS Elite AX",
        "type-509c0a93349416ca",
        "gigabyte",
        "DEMO-0021",
        "TYPE-GIG-8066B7",
    ),
    22: (
        "MSI MAG B760 Tomahawk WiFi",
        "type-509c0a93349416ca",
        "msi",
        "DEMO-0022",
        "TYPE-MSI-534CC9",
    ),
    23: (
        "ASUS TUF Gaming Z790-Plus WiFi",
        "type-509c0a93349416ca",
        "asus",
        "DEMO-0023",
        "TYPE-ASU-517738",
    ),
    24: (
        "ASRock B650M Pro RS",
        "type-509c0a93349416ca",
        "asrock",
        "DEMO-0024",
        "TYPE-ASR-EF0CA3",
    ),
    25: (
        "Logitech G Pro X TKL",
        "type-3726e3e8fdb11539",
        "logitech",
        "DEMO-0025",
        "TYPE-LOG-184F6E",
    ),
    26: (
        "Razer DeathAdder V3",
        "type-ed3160e93ee37504",
        "razer",
        "DEMO-0026",
        "TYPE-RAZ-A9E430",
    ),
    27: (
        "HyperX Cloud III",
        "type-30b4e18a8a7233af",
        "hyperx",
        "DEMO-0027",
        "TYPE-HYP-FFF917",
    ),
    28: (
        "DXRacer Formula F08",
        "type-0218b60f959ae493",
        "dxracer",
        "DEMO-0028",
        "TYPE-DXR-37EDDD",
    ),
    29: (
        "DeepCool AK620",
        "type-664a696ff5bc9f64",
        "deepcool",
        "DEMO-0029",
        "TYPE-DEE-FB385B",
    ),
    30: (
        "ARCTIC Liquid Freezer III 360",
        "type-bf91f985b3465fc0",
        "arctic",
        "DEMO-0030",
        "TYPE-ARC-2E5E08",
    ),
    31: (
        "Samsung 990 PRO 1 ТБ",
        "type-462c0bbef15dc220",
        "samsung",
        "DEMO-0031",
        "TYPE-SAM-C67C63",
    ),
    32: (
        "WD Black SN850X 2 ТБ",
        "type-462c0bbef15dc220",
        "western-digital",
        "DEMO-0032",
        "TYPE-WES-989178",
    ),
    33: (
        "Kingston FURY Beast 32 ГБ (2×16) DDR5-6000",
        "type-00d05f48cdab7945",
        "kingston",
        "DEMO-0033",
        "TYPE-KIN-9824AF",
    ),
    34: (
        "G.Skill Trident Z5 32 ГБ (2×16) DDR5-6400",
        "type-00d05f48cdab7945",
        "g-skill",
        "DEMO-0034",
        "TYPE-GSK-5C5D79",
    ),
    35: (
        "Lian Li Lancool 216",
        "type-b13e28a0b8cd1ee1",
        "lian-li",
        "DEMO-0035",
        "TYPE-LIA-A882D5",
    ),
    36: (
        "NZXT H5 Flow",
        "type-b13e28a0b8cd1ee1",
        "nzxt",
        "DEMO-0036",
        "TYPE-NZX-74CB89",
    ),
    37: (
        "Corsair RM750e 750 Вт",
        "type-2b104df496c06f59",
        "corsair",
        "DEMO-0037",
        "TYPE-COR-766034",
    ),
    38: (
        "be quiet! Pure Power 12 M 850W",
        "type-2b104df496c06f59",
        "be-quiet",
        "DEMO-0038",
        "TYPE-BEQ-A1BE60",
    ),
    39: (
        "Seagate BarraCuda 2 ТБ",
        "type-85433e6f2e1a683d",
        "seagate",
        "DEMO-0039",
        "TYPE-SEA-117620",
    ),
    40: (
        'AOC 27" Q27G2U',
        "type-5c8eae2332b9cb59",
        "aoc",
        "DEMO-0040",
        "TYPE-AOC-59CFFC",
    ),
    41: (
        "ZOTAC RTX 4070 SUPER Twin Edge",
        "type-d6247f3dccd44bad",
        "zotac",
        "DEMO-0041",
        "TYPE-ZOT-2431A0",
    ),
    42: (
        "INNO3D RTX 4070 SUPER Twin Edge",
        "type-d6247f3dccd44bad",
        "inno3d",
        "DEMO-0042",
        "TYPE-INN-9C9893",
    ),
    43: (
        "Gainward RTX 4070 Ghost 12 ГБ",
        "type-d6247f3dccd44bad",
        "gainward",
        "DEMO-0043",
        "TYPE-GAI-BCE79F",
    ),
    44: (
        "AMD Ryzen 5 7600X",
        "type-9bd88f2485acbb94",
        "amd",
        "DEMO-0044",
        "TYPE-AMD-6944CC",
    ),
    45: (
        "Игровой ПК RTX 4070 SUPER",
        "type-416a16e4086eb8bd",
        "pc-builder",
        "DEMO-0045",
        "TYPE-PCB-D5EDB0",
    ),
    46: (
        "Игровой ПК RTX 4070 White Edition",
        "type-416a16e4086eb8bd",
        "pc-builder",
        "DEMO-0046",
        "TYPE-PCB-1F07BE",
    ),
    47: (
        "Thermalright Peerless Assassin 120",
        "type-664a696ff5bc9f64",
        "thermalright",
        "DEMO-0047",
        "TYPE-THE-B6D22E",
    ),
    48: (
        "Fractal Design North",
        "type-b13e28a0b8cd1ee1",
        "fractal-design",
        "DEMO-0048",
        "TYPE-FRA-06E152",
    ),
    49: (
        "LG 27GP850-B",
        "type-e1c22097df6055a8",
        "lg",
        "DEMO-0049",
        "TYPE-LG-22D19D",
    ),
    50: (
        "Corsair Vengeance 32 ГБ (2×16) DDR5-6000",
        "type-00d05f48cdab7945",
        "corsair",
        "DEMO-0050",
        "TYPE-COR-F595C2",
    ),
    51: (
        "Lian Li Strimer Plus V2 24-pin",
        "type-0dbb46701443e2b9",
        "lian-li",
        "DEMO-0051",
        "TYPE-LIA-714D39",
    ),
}


def _change_skus(*, reverse: bool) -> None:
    connection = op.get_bind()
    products = sa.table(
        "products",
        sa.column("id", sa.BigInteger()),
        sa.column("name", sa.String(255)),
        sa.column("sku", sa.String(80)),
        sa.column("product_type_id", sa.BigInteger()),
        sa.column("manufacturer_id", sa.BigInteger()),
    )
    product_types = sa.table(
        "product_types",
        sa.column("id", sa.BigInteger()),
        sa.column("slug", sa.String(80)),
    )
    manufacturers = sa.table(
        "manufacturers",
        sa.column("id", sa.BigInteger()),
        sa.column("slug", sa.String(120)),
    )

    # Read and lock the existing rows before any writes. Refuse to guess when
    # the live catalog differs from the exported catalog used for this revision.
    actual = {
        row.id: (row.name, row.type_slug, row.manufacturer_slug, row.sku)
        for row in connection.execute(
            sa.select(
                products.c.id,
                products.c.name,
                product_types.c.slug.label("type_slug"),
                manufacturers.c.slug.label("manufacturer_slug"),
                products.c.sku,
            )
            .select_from(
                products.join(
                    product_types, products.c.product_type_id == product_types.c.id
                ).join(manufacturers, products.c.manufacturer_id == manufacturers.c.id)
            )
            .order_by(products.c.id)
            .with_for_update(of=products)
        )
    }

    source_index, target_index = (4, 3) if reverse else (3, 4)
    if reverse:
        # Products added after upgrade are not part of this migration.
        # Never overwrite a missing or subsequently edited SKU on downgrade.
        changed = sorted(
            pid
            for pid, record in PRODUCTS.items()
            if pid not in actual or actual[pid][3] != record[source_index]
        )
    else:
        expected = {pid: record[:4] for pid, record in PRODUCTS.items()}
        changed = sorted(
            pid
            for pid in actual.keys() | expected.keys()
            if actual.get(pid) != expected.get(pid)
        )
    if changed:
        raise RuntimeError(f"Catalog mismatch; verify product IDs: {changed}")

    destinations = {record[target_index] for record in PRODUCTS.values()}
    if len(destinations) != len(PRODUCTS):
        raise RuntimeError("Duplicate target SKUs in migration manifest")

    occupied = {record[3] for record in actual.values()}
    conflicts = sorted(destinations & occupied)
    if conflicts:
        raise RuntimeError(f"Target SKUs already exist: {conflicts}")

    # SQLAlchemy Core, bound values only. No raw SQL, schema changes, model
    # callbacks, or writes to any column other than products.sku.
    for pid, record in PRODUCTS.items():
        result = connection.execute(
            sa.update(products)
            .where(
                products.c.id == pid,
                products.c.sku == record[source_index],
            )
            .values(sku=record[target_index])
        )
        if result.rowcount != 1:
            raise RuntimeError(f"Unexpected SKU update count for product {pid}")


def upgrade() -> None:
    _change_skus(reverse=False)


def downgrade() -> None:
    _change_skus(reverse=True)
