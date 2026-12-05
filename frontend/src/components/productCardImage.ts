import type { Product } from '../data/product'
import { CATEGORY_SLUG_MAP } from '../data/catalogModel'

/**
 * Thumbnail box of a storefront product card, per image variant.
 *
 * The component thumbnails are square 64×64 boxes. The prebuilt PCs ship 3:2
 * assets, so their card keeps the same 64px height and widens to 96px instead of
 * shrinking the picture into a square. Card and skeleton both read this map, so
 * the loading and loaded geometry cannot drift apart.
 */
export const productCardImageBox = {
  square: 'h-16 w-16',
  landscape: 'h-16 w-24',
} as const

export type ProductCardImageVariant = keyof typeof productCardImageBox

/** The catalogue category whose artwork is 3:2 (1920×1280). */
const PREBUILT_SLUG = 'prebuilt'

/**
 * Media frame of a prebuilt picture inside a marketplace card.
 *
 * The card keeps the 4:3 media slot of every other product — that slot height is
 * what aligns the content block of mixed rows — and the picture is presented
 * inside this nested frame instead. `object-contain` alone cannot turn the slot
 * itself into 3:2, so the frame states the ratio explicitly: full slot width,
 * height = width / 1.5, centred vertically by the slot's flex centering. The
 * picture then fills its frame exactly, without stretching or cropping, and the
 * white margins baked into the PNGs are left untouched.
 */
export const PREBUILT_MEDIA_FRAME = 'aspect-[3/2] w-full'

/**
 * Whether a product's artwork is 3:2.
 *
 * The server-owned `category.slug` is authoritative. Products that predate that
 * field (mock fixtures, saved builds, older tests) carry no slug and are
 * classified by the established stored category name instead — never by a
 * marketing model name such as «Gaming PC» or «RTX».
 */
export function isPrebuiltProduct(
  product: Pick<Product, 'categorySlug' | 'category'>,
): boolean {
  if (product.categorySlug !== undefined) return product.categorySlug === PREBUILT_SLUG
  return product.category === CATEGORY_SLUG_MAP[PREBUILT_SLUG]
}
