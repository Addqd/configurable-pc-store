import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { FiHome, FiGrid, FiTool, FiBox, FiCpu, FiMonitor, FiHeadphones, FiWind, FiServer, FiSettings } from 'react-icons/fi'
import { HiMiniChevronRight } from 'react-icons/hi2'
import { Link } from 'react-router'
import type { ComponentType } from 'react'

interface NavItem { labelKey: string; icon: ComponentType<{ className?: string }>; href: string }
const MENU_ITEMS: NavItem[] = [
  { labelKey: 'header.nav.home', icon: FiHome, href: '/' },
  { labelKey: 'header.nav.catalog', icon: FiGrid, href: '/catalog' },
  { labelKey: 'header.nav.builder', icon: FiTool, href: '/builder' },
  { labelKey: 'header.nav.prebuilt', icon: FiBox, href: '/catalog?category=prebuilt' },
  { labelKey: 'header.nav.components', icon: FiCpu, href: '/catalog?category=components' },
  { labelKey: 'header.nav.peripheral', icon: FiMonitor, href: '/catalog?category=peripheral' },
  { labelKey: 'header.nav.accessories', icon: FiHeadphones, href: '/catalog?category=accessories' },
  { labelKey: 'header.nav.cooling', icon: FiWind, href: '/catalog?category=cooling' },
  { labelKey: 'header.nav.network', icon: FiServer, href: '/catalog?category=network' },
  { labelKey: 'header.nav.software', icon: FiSettings, href: '/catalog?category=software' },
]

/**
 * The one horizontal separator of the approved header reference.
 *
 * In the reference it separates the shop entries from the (later removed)
 * Promotions / Help / About Us group; here it keeps its place after the
 * configurator, right before the category links. Its geometry follows the
 * measured reference: a 1px hairline inset from the panel edges (≈5.8 % of the
 * panel width, i.e. the row padding) with a small vertical margin, so it never
 * touches the panel border and never changes the row rhythm.
 */
const SEPARATOR_AFTER = 'header.nav.builder'

export function NavigationMenu({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  return <div className="w-[280px] max-w-[calc(100vw-16px)] bg-surface rounded-xl border border-border shadow-[0_8px_30px_var(--color-shadow-md)] py-2">
    {MENU_ITEMS.map((item) => <Fragment key={item.labelKey}>
      <Link to={item.href} className="flex items-center gap-3 px-4 py-2.5 text-sm text-text-primary hover:bg-primary-light hover:text-primary rounded-lg transition-colors" onClick={onClose}>
        <item.icon className="w-5 h-5 shrink-0 text-text-muted" /><span className="flex-1">{t(item.labelKey)}</span><HiMiniChevronRight className="w-4 h-4 text-text-muted" />
      </Link>
      {item.labelKey === SEPARATOR_AFTER && (
        <div role="separator" aria-orientation="horizontal" className="mx-4 my-2 border-t border-border" />
      )}
    </Fragment>)}
  </div>
}
