import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FiShoppingCart, FiPhone, FiFileText } from 'react-icons/fi'
import { HiMiniCube, HiMiniChevronRight } from 'react-icons/hi2'
import { SiTelegram, SiVk, SiYoutube, SiGmail, SiGithub } from 'react-icons/si'
import { Link } from 'react-router'
import lightLogo from '../assets/logo/pc builder logo.png'
import darkLogo from '../assets/logo/pc builder logo dark.png'
import { useThemeStore } from '../stores/themeStore'
import { DemoInfoModal } from './DemoInfoModal'
// Local Fontsource files only: Tektur for the column headings, Inter for the
// links and the lower row.
import '@fontsource-variable/tektur/wght.css'
import '@fontsource-variable/inter/wght.css'
import './Footer.css'

interface FooterLink {
  labelKey: string
  /** Only the destinations that really navigate carry an `href`; the rest open the demo-info modal. */
  href?: string
}

interface FooterColumn {
  titleKey: string
  icon: React.ComponentType<{ className?: string }>
  links: FooterLink[]
}

const COLUMNS: FooterColumn[] = [
  {
    titleKey: 'footer.shop',
    icon: HiMiniCube,
    links: [
      { labelKey: 'footer.catalog', href: '/catalog' },
      { labelKey: 'footer.prebuilts', href: '/catalog?category=prebuilt' },
      { labelKey: 'footer.configurator', href: '/builder' },
      { labelKey: 'footer.about_link' },
    ],
  },
  {
    titleKey: 'footer.customers',
    icon: FiShoppingCart,
    links: [
      { labelKey: 'footer.delivery' },
      { labelKey: 'footer.warranty' },
      { labelKey: 'footer.faq' },
    ],
  },
  {
    titleKey: 'footer.contacts',
    icon: FiPhone,
    links: [
      { labelKey: 'footer.email' },
      { labelKey: 'footer.phone' },
      { labelKey: 'footer.telegram' },
      { labelKey: 'footer.contact_form' },
    ],
  },
  {
    titleKey: 'footer.documents',
    icon: FiFileText,
    links: [
      { labelKey: 'footer.privacy' },
      { labelKey: 'footer.terms' },
      { labelKey: 'footer.offer' },
      { labelKey: 'footer.personal_data' },
    ],
  },
]

/** Social profiles without a real destination stay inert until one is approved. */
const SOCIAL_LINKS = [
  { label: 'Telegram', icon: SiTelegram },
  { label: 'VK', icon: SiVk },
  { label: 'YouTube', icon: SiYoutube },
  { label: 'Email', icon: SiGmail },
]

const GITHUB_URL = 'https://github.com/Addqd/configurable-pc-store'

const COLUMN_ENTRY_CLASS =
  'inline-flex items-center gap-2 text-left text-sm text-text-secondary hover:text-primary transition-colors group cursor-pointer'
const SOCIAL_LINK_CLASS =
  'w-9 h-9 flex items-center justify-center rounded-lg bg-surface-3 hover:bg-primary-light text-text-muted hover:text-primary transition-colors cursor-pointer'

function EntryContent({ label }: { label: string }) {
  return (
    <>
      {label}
      <HiMiniChevronRight className="w-3.5 h-3.5 text-text-muted group-hover:text-primary transition-colors opacity-0 group-hover:opacity-100" />
    </>
  )
}

/**
 * The shared storefront footer.
 *
 * It is the bottom band of the page, not a centered card: the `footer` element
 * itself carries the surface and the top hairline and spans the whole viewport,
 * so there is no outer margin, no rounded outer corners and no gap below it. The
 * inner wrapper adds only the horizontal rhythm and keeps the content away from
 * the viewport edges; the four columns spread across that full width and keep
 * their existing divisions.
 *
 * The footer stays in normal document flow (`shrink-0` inside the
 * `StorefrontLayout` flex column) — it is never fixed, sticky or absolutely
 * positioned, and it has no hardcoded height.
 */
export function Footer() {
  const { t } = useTranslation()
  const isDark = useThemeStore((state) => state.isDark)
  // Every placeholder entry opens the same modal; the entry label never decides its
  // content, so only an open flag is kept here.
  const [infoOpen, setInfoOpen] = useState(false)
  const openInfo = useCallback(() => setInfoOpen(true), [])
  const closeInfo = useCallback(() => setInfoOpen(false), [])

  return (
    <footer className="pc-footer mt-12 shrink-0 border-t border-border bg-surface">
      <div className="pc-footer__inner">
        <div className="pc-footer__columns">
          {COLUMNS.map((col, index) => (
            <div key={col.titleKey} className={index < COLUMNS.length - 1 ? 'pc-footer-divider' : ''}>
              <div className="pc-footer__column-heading">
                <col.icon className="w-5 h-5 text-primary" />
                <h3 className="pc-footer__column-title">{t(col.titleKey)}</h3>
              </div>
              <ul className="pc-footer__list">
                {col.links.map((link) => (
                  <li key={link.labelKey}>
                    {link.href ? (
                      <Link to={link.href} className={COLUMN_ENTRY_CLASS}>
                        <EntryContent label={t(link.labelKey)} />
                      </Link>
                    ) : (
                      <button
                        type="button"
                        className={COLUMN_ENTRY_CLASS}
                        onClick={openInfo}
                      >
                        <EntryContent label={t(link.labelKey)} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="pc-footer__bottom">
          <div className="flex items-center justify-center sm:justify-start">
            {/* Fixed 96x32 box + dark-only correction: see Header.tsx for why the
                dark PNG needs its own translate/scale to align visible artwork. */}
            <div className="relative h-8 w-24 shrink-0 overflow-hidden">
              <img
                src={isDark ? darkLogo : lightLogo}
                alt="PC Builder"
                className="absolute left-0 top-0 h-8 w-auto max-w-none"
                style={isDark ? {
                  transformOrigin: 'left center',
                  transform:
                    'translate(1.717315px, -0.827076px) scale(1.10782941)',
                } : undefined}
              />
            </div>
          </div>
          <span className="pc-footer__copyright">
            {t('footer.copyright')}
          </span>
          <div className="flex items-center justify-center gap-3 sm:justify-end">
            {SOCIAL_LINKS.map(({ label, icon: Icon }) => (
              <button key={label} type="button" className={SOCIAL_LINK_CLASS} aria-label={label}>
                <Icon className="w-5 h-5" />
              </button>
            ))}
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={SOCIAL_LINK_CLASS}
              aria-label="GitHub"
            >
              <SiGithub className="w-5 h-5" />
            </a>
          </div>
        </div>
      </div>
      <DemoInfoModal open={infoOpen} onClose={closeInfo} />
    </footer>
  )
}
