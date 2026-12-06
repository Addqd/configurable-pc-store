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
 * inline-size container (1320 px baseline): catalog 245 px height / 35 px right
 * offset, constructor 250 px height / 54 px right offset, both top 0. The height
 * controls the scale and `w-auto` derives the width from each asset's ratio.
 */
const ARTWORK_GEOMETRY: Record<PromotionalBannerProps['artworkVariant'], string> = {
  catalog: 'h-[18.5606cqw] right-[2.6515cqw]',
  constructor: 'h-[18.9394cqw] right-[4.0909cqw]',
}

/**
 * One homepage promotional card: real text, one real navigation link and a
 * transparent illustration on the right.
 *
 * The previous version painted an entire banner PNG as a background and overlaid
 * translated text on it, so the heading, the copy and the button lived outside the
 * document's semantic structure. Here the card is an `article` with an `h2`, a
 * paragraph and a `Link`; only the artwork is an image, and it is decorative
 * (empty `alt`) because it repeats nothing the text does not already say.
 *
 * The artwork is a decorative layer outside the document flow. Its geometry is the
 * owner-approved compact baseline, expressed with the desktop utilities on the card
 * (`relative aspect-[40/7] overflow-hidden [container-type:inline-size]`) and on the
 * picture (`absolute h-[…cqw] w-auto max-w-none right-[…cqw] top-0
 * pointer-events-none`): the height is the controlling dimension, `w-auto` keeps the
 * PNG's intrinsic aspect ratio, and `overflow-hidden` on the card produces the
 * intended bottom clipping instead of growing the banner.
 */
export function PromotionalBanner({
  image,
  title,
  description,
  ctaText,
  ctaHref,
  artworkVariant,
}: PromotionalBannerProps) {
  return (
    <article
      data-testid="promotional-banner"
      className={`pc-promo pc-promo--${artworkVariant} relative aspect-[40/7] overflow-hidden [container-type:inline-size]`}
    >
      <div className="pc-promo__content">
        <h2 className="pc-promo__title">{title}</h2>
        <p className="pc-promo__description">{description}</p>
        <Link to={ctaHref} className="pc-promo__cta pc-primary-button">
          {ctaText}
          <HiMiniArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </Link>
      </div>

      <div className="pc-promo__art">
        <img
          src={image}
          alt=""
          className={`pc-promo__image absolute top-0 w-auto max-w-none pointer-events-none ${ARTWORK_GEOMETRY[artworkVariant]}`}
        />
      </div>
    </article>
  )
}
