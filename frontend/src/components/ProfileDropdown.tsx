import { useTranslation } from 'react-i18next'
import { useUIStore } from '../stores/uiStore'
import { useThemeStore } from '../stores/themeStore'
import { useAccountStore, reloadAfterAuthChange } from '../stores/accountStore'
import { FiUser, FiBox, FiFileText, FiGrid, FiLogOut, FiHeart } from 'react-icons/fi'
import { HiMiniMoon, HiMiniSun } from 'react-icons/hi2'
import { Link } from 'react-router'
import { useState } from 'react'
import placeholder from '../assets/placeholder.jpg'

type User = { name: string; email: string; avatar: string }
interface ProfileDropdownProps { user?: User | null; onLogout?: () => void | Promise<void>; adminLink?: boolean }

export function ProfileDropdown({ user, onLogout, adminLink = false }: ProfileDropdownProps) {
  const { t } = useTranslation()
  const closeProfile = useUIStore((s) => s.closeProfile)
  const { isDark, toggle } = useThemeStore()
  const defaultLogout = useAccountStore((s) => s.logout)
  const [logoutError, setLogoutError] = useState(false)
  const avatarUrl = user?.avatar || placeholder
  const MENU_ITEMS = [
    { labelKey: 'account.title', icon: FiUser, to: '/account' },
    { labelKey: 'orders.title', icon: FiFileText, to: '/account/orders' },
  ]
  return (
    <div
      className="w-[280px] max-w-[calc(100vw-16px)] bg-surface rounded-xl border border-border shadow-[0_8px_30px_var(--color-shadow-md)] py-2"
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      {user && (
        <div className="px-4 py-3 border-b border-border">
          <div className="flex items-center gap-3">
            <img
              src={avatarUrl} alt={user.name} onError={(e) => { e.currentTarget.src = placeholder }}
              className="w-10 h-10 rounded-full shrink-0 object-cover"
            />
            <div className="min-w-0">
              <p className="text-sm font-medium text-text-primary truncate">{user.name}</p>
              <p className="text-xs text-text-muted truncate">{user.email}</p>
            </div>
          </div>
        </div>
      )}
      <Link
        to="/account" onClick={closeProfile}
        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-text-primary hover:bg-surface-3 hover:text-primary transition-colors"
      ><FiUser className="w-5 h-5 text-text-muted" /><span>{t(MENU_ITEMS[0].labelKey)}</span></Link>
      <Link
        to="/builds" onClick={closeProfile}
        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-text-primary hover:bg-surface-3 hover:text-primary transition-colors"
      ><FiBox className="w-5 h-5 text-text-muted" /><span>{t('saved_builds.title')}</span></Link>
      <Link
        to="/account/favorites" onClick={closeProfile}
        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-text-primary hover:bg-surface-3 hover:text-primary transition-colors"
      ><FiHeart className="w-5 h-5 text-text-muted" /><span>{t('account.favorites')}</span></Link>
      {MENU_ITEMS.slice(1).map((item) => (
        <Link
          key={item.labelKey} to={item.to} onClick={closeProfile}
          className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-text-primary hover:bg-surface-3 hover:text-primary transition-colors"
        ><item.icon className="w-5 h-5 text-text-muted"/><span>{t(item.labelKey)}</span></Link>
      ))}
      {adminLink && (
        <Link
          to="/admin" onClick={closeProfile}
          className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-text-primary hover:bg-surface-3 hover:text-primary transition-colors"
        ><FiGrid className="w-5 h-5 text-text-muted"/><span>{t('admin.profile_link')}</span></Link>
      )}
      <div className="px-4 py-2 border-t border-border">
        <button
          type="button"
          className="w-full flex items-center justify-between px-1 py-2.5 text-sm text-text-primary hover:bg-surface-3 hover:text-primary transition-colors rounded-lg"
          onClick={toggle}
          aria-label={t('theme.toggle')}
          aria-pressed={isDark}
        >
          <span className="flex items-center gap-3">
            {isDark ? <HiMiniSun className="w-5 h-5 text-text-muted" /> : <HiMiniMoon className="w-5 h-5 text-text-muted" />}
            {t('theme.label')}
          </span>
          <span aria-hidden="true" className={`relative inline-block w-9 h-5 shrink-0 overflow-hidden rounded-full transition-colors ${isDark ? 'bg-primary' : 'bg-surface-3 border border-border'}`}>
            <span className={`absolute left-0.5 top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${isDark ? 'translate-x-4' : 'translate-x-0'}`} />
          </span>
        </button>
      </div>
      <div className="border-t border-border">
        <button
          type="button"
          className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-text-muted hover:bg-surface-3 hover:text-primary transition-colors"
          onClick={async () => {
            try {
              await (onLogout ?? defaultLogout)()
              closeProfile()
              // Success boundary: only a completed logout reloads the page.
              reloadAfterAuthChange()
            } catch { setLogoutError(true) }
          }}
        ><FiLogOut className="w-5 h-5" /><span>{t('account.logout')}</span></button>
        {logoutError && <p role="alert" className="px-2 text-xs text-red-500">{t('common.load_error')}</p>}
      </div>
    </div>
  )
}
