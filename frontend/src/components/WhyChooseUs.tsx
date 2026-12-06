import { useTranslation } from 'react-i18next'
import {
  LuPackageSearch,
  LuWrench,
  LuShieldCheck,
  LuMessagesSquare,
  LuSlidersHorizontal,
  LuHeadset,
  LuHandshake,
} from 'react-icons/lu'
import type { IconType } from 'react-icons'
// Local Fontsource files only: Tektur for the section and card headings, Inter
// for the descriptions. The rest of the storefront keeps its own typography.
import '@fontsource-variable/tektur/wght.css'
import '@fontsource-variable/inter/wght.css'
import './WhyChooseUs.css'

interface Benefit {
  /** Translation key suffix under `home.benefits`. */
  key: string
  icon: IconType
}

/**
 * The seven approved advantages, in the approved order. Row 1 holds the first
 * four cards, row 2 the remaining three; the split is expressed by the grid
 * spans in `WhyChooseUs.css`, not by two separate lists.
 */
const BENEFITS: Benefit[] = [
  { key: 'assortment', icon: LuPackageSearch },
  { key: 'configurator', icon: LuWrench },
  { key: 'compatibility', icon: LuShieldCheck },
  { key: 'reviews', icon: LuMessagesSquare },
  { key: 'filtering', icon: LuSlidersHorizontal },
  { key: 'support', icon: LuHeadset },
  { key: 'trust', icon: LuHandshake },
]

/**
 * «Почему выбирают нас» as real HTML/CSS.
 *
 * The previous version rendered one static PNG whose text was baked into the
 * artwork. Each benefit is now a list item with an icon, a heading and a
 * description, so the section is translatable, selectable and readable by
 * assistive technology in both themes without a second image.
 */
export function WhyChooseUs() {
  const { t } = useTranslation()

  return (
    <section className="pc-why" aria-labelledby="pc-why-heading">
      <h2 id="pc-why-heading" className="pc-why__heading">
        {t('home.why_choose_us')}
      </h2>

      <ul className="pc-why__grid">
        {BENEFITS.map(({ key, icon: Icon }) => (
          <li key={key} className="pc-why__card">
            <Icon className="pc-why__icon" aria-hidden="true" />
            <div className="pc-why__text">
              <h3 className="pc-why__title">{t(`home.benefits.${key}.title`)}</h3>
              <p className="pc-why__description">{t(`home.benefits.${key}.description`)}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
