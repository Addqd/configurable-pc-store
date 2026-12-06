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
   * Which reference composition the decorative artwork follows. The two banners
   * share one card geometry but their illustrations have different intrinsic
   * ratios and transparent padding, so their scale and offsets are configured
   * separately in `PromotionalBanner.css`.
   */
  artworkVariant: 'catalog' | 'constructor'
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
 * The artwork is a decorative layer outside the document flow: it is absolutely
 * positioned, anchored to the card's right edge, and sized from the reference
 * measurements only by its width (with `height: auto`), so the intrinsic aspect
 * ratio is preserved and the picture is never stretched. `overflow: hidden` on
 * the card clips whatever falls outside it, and `pointer-events: none` keeps the
 * illustration from intercepting the CTA.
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
    <article data-testid="promotional-banner" className={`pc-promo pc-promo--${artworkVariant}`}>
      <div className="pc-promo__content">
        <h2 className="pc-promo__title">{title}</h2>
        <p className="pc-promo__description">{description}</p>
        <Link to={ctaHref} className="pc-promo__cta pc-primary-button">
          {ctaText}
          <HiMiniArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </Link>
      </div>

      <div className="pc-promo__art">
        <img src={image} alt="" className="pc-promo__image" />
      </div>
    </article>
  )
}
