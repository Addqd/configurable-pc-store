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
