import { Link } from 'react-router'
import { HiMiniArrowRight } from 'react-icons/hi2'
// Local Fontsource files only: the card owns its display typography (Tektur
// headings and button, Inter copy) and never changes global storefront type.
import '@fontsource-variable/tektur/wght.css'
import '@fontsource-variable/inter/wght.css'
import './PromotionalBanner.css'

interface PromotionalBannerProps {
  /** Transparent PNG artwork shown on the right side of the card. */
  image: string
  /**
   * Transparent PNG artwork shown in the empty space between the copy and the
   * right-side illustration. Decorative: it carries no text and no interaction.
   */
  centerImage: string
  /** Approved card heading. The artwork itself carries no text. */
  title: string
  description: string
  ctaText: string
  ctaHref: string
  /**
   * Which approved illustration composition this card shows. Both banners share
   * the same outer geometry; only the illustration height and right offset differ,
   * so the per-variant desktop utilities live in `ARTWORK_GEOMETRY` below.
   */
  artworkVariant: 'catalog' | 'constructor'
}

/**
 * Approved desktop illustration geometry, in `cqw` against the banner's own
 * inline-size container (1320 px baseline): catalog 208.25 px height / 29.75 px
 * right offset, constructor 212.50 px height / 45.90 px right offset, both top 0.
 * These are the approved baseline (245 / 250 high, right 35 / 54) multiplied by
 * the single `0.85` scale coefficient. The height controls the scale and
 * `w-auto` derives the width from each asset's ratio.
 */
const ARTWORK_GEOMETRY: Record<PromotionalBannerProps['artworkVariant'], string> = {
  catalog: 'h-[15.7765cqw] right-[2.2538cqw]',
  constructor: 'h-[16.0985cqw] right-[3.4773cqw]',
}

/**
 * Approved centre-illustration geometry, measured on the final banner references
 * (`docs/references/pcbuilder/banners ref dark.png`, primary, and `banners ref.png`,
 * light — same placement) and normalised by that reference's 1330 px banner width
 * (`cqw = reference_px / 1330 × 100`): catalog 181.62 px high with a 532.96 px
 * right offset and a 7.94 px top offset, constructor 180.63 px high with a
 * 533.95 px right offset and an 8.93 px top offset. Height is the controlling
 * dimension and `w-auto` keeps both 1448 × 1086 PNGs at their intrinsic 4:3
 * ratio, so neither is stretched and both stay clear of the text and of the
 * illustration on the right.
 */
const CENTER_ARTWORK_GEOMETRY: Record<PromotionalBannerProps['artworkVariant'], string> = {
  catalog: 'top-[0.6015cqw] right-[40.3759cqw] h-[13.7594cqw]',
  constructor: 'top-[0.6767cqw] right-[40.4511cqw] h-[13.6842cqw]',
}

/**
 * One homepage promotional card: real text, one real navigation link and two
 * transparent illustrations (the centre one and the one on the right).
 *
 * The previous version painted an entire banner PNG as a background and overlaid
 * translated text on it, so the heading, the copy and the button lived outside the
 * document's semantic structure. Here the card is an `article` with an `h2`, a
 * paragraph and a `Link`; only the artwork is an image, and it is decorative
 * (empty `alt`) because it repeats nothing the text does not already say.
 *
 * The artwork is a decorative layer outside the document flow. Its geometry is the
 * owner-approved compact baseline scaled by `0.85`, expressed with the desktop
 * utilities on the card (`relative aspect-[8800/1309] overflow-hidden
 * [container-type:inline-size]`) and on the picture (`absolute h-[…cqw] w-auto
 * max-w-none right-[…cqw] top-0 pointer-events-none`): the height is the controlling
 * dimension, `w-auto` keeps the PNG's intrinsic aspect ratio, and `overflow-hidden`
 * on the card produces the intended bottom clipping instead of growing the banner.
 * The card keeps its full showcase-aligned width; only its height and internal
 * geometry shrink, so the wider gap between the copy and the artwork is intentional.
 *
 * The centre illustration is a second decorative layer inside the same
 * `.pc-promo__art` box, so it inherits the non-interactive stacking context and
 * is sized against the same banner-width container. It stays below the copy and
 * the CTA and keeps a clear gap to the illustration on the right.
 */
export function PromotionalBanner({
  image,
  centerImage,
  title,
  description,
  ctaText,
  ctaHref,
  artworkVariant,
}: PromotionalBannerProps) {
  return (
    <article
      data-testid="promotional-banner"
      className={`pc-promo pc-promo--${artworkVariant} relative aspect-[8800/1309] overflow-hidden [container-type:inline-size]`}
    >
      <div className="pc-promo__content">
        <h2 className="pc-promo__title">{title}</h2>
        <p className="pc-promo__description">{description}</p>
        <Link to={ctaHref} className="pc-promo__cta pc-primary-button">
          {ctaText}
          <HiMiniArrowRight className="pc-promo__icon shrink-0" aria-hidden="true" />
        </Link>
      </div>

      <div className="pc-promo__art">
        <img
          src={image}
          alt=""
          className={`pc-promo__image absolute top-0 w-auto max-w-none pointer-events-none ${ARTWORK_GEOMETRY[artworkVariant]}`}
        />
        {/* Centre illustration. Decorative and desktop-only: below the card's
            narrow-screen breakpoint the artwork layer stops being an absolute
            box, so the illustration is hidden instead of painting over the copy. */}
        <img
          src={centerImage}
          alt=""
          data-testid="promotional-banner-center-artwork"
          className={`absolute w-auto max-w-none pointer-events-none max-[900px]:hidden ${CENTER_ARTWORK_GEOMETRY[artworkVariant]}`}
        />
      </div>
    </article>
  )
}
