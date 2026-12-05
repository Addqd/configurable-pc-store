/**
 * Catalogue-card geometry at `xl`, shared by every marketplace card.
 *
 * At the 1288px usable content width of the 1320px shell, six columns of 12px
 * gaps make a card 204.6667px wide instead of the previous 173.7143px seven-column
 * card, i.e. k = 204.6667 / 173.7143 ≈ 1.17818 wider. Every fixed internal
 * measurement of the card is multiplied by that factor so the card keeps its
 * proportions instead of stretching its text and buttons:
 *
 *   10px → 11.78px padding          8px → 9.43px image padding
 *   12px → 14.14px title            11px → 12.96px metadata
 *   14px → 16.49px price            100px → 117.82px reserved text block
 *   32px → 37.7px action            16px → 18.85px icon
 *   4px → 4.71px and 6px → 7.07px gaps and margins
 *
 * The base classes stay on each card, so below `xl` the previous geometry is
 * untouched. The catalog card, the favorites card and both grids' skeletons read
 * this one map; the carousel variant of the catalog card deliberately does not.
 *
 * `1.17818` is the factor at the maximum container width, not a universal
 * measurement: the widths themselves come from the grid track, so narrower `xl`
 * viewports scale the card while these internal values stay proportional.
 */
export const CATALOG_CARD_XL = {
  padding: 'xl:p-[11.78px]',
  imagePadding: 'xl:p-[9.43px]',
  category: 'xl:mb-[2.36px] xl:text-[12.96px]',
  reservedBlock: 'xl:min-h-[117.82px]',
  title: 'xl:mb-[4.71px] xl:text-[14.14px]',
  characteristics: 'xl:mb-[4.71px] xl:min-h-[37.7px] xl:text-[12.96px] xl:leading-[18.85px]',
  rating: 'xl:min-h-[23.56px] xl:gap-[4.71px] xl:text-[12.96px]',
  price: 'xl:mt-[4.71px] xl:mb-[7.07px] xl:text-[16.49px]',
  cartButton: 'xl:h-[37.7px]',
  cartIcon: 'xl:h-[18.85px] xl:w-[18.85px]',
} as const
