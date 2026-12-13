import { LanguageSwitcher } from './LanguageSwitcher'
import { CurrencySwitcher } from './CurrencySwitcher'
import { useTranslation } from 'react-i18next'
import { useRef, useEffect, useCallback, type KeyboardEvent } from 'react'
import { useUIStore } from '../stores/uiStore'
import { useThemeStore } from '../stores/themeStore'
import { useServerCart } from '../api/useServerCart'
import { useGetUserApiV1AdminUsersUserIdGet } from '../api/generated/client'
import { useAccountStore, selectActiveAccount, selectSessionPhase } from '../stores/accountStore'
import { FiMenu, FiSearch, FiShoppingCart, FiChevronDown, FiX } from 'react-icons/fi'
import { Link, useNavigate } from 'react-router'
import lightLogo from '../assets/logo/pc builder logo.png'
import darkLogo from '../assets/logo/pc builder logo dark.png'
import { NavigationMenu } from './NavigationMenu'
import { SearchDropdown } from './SearchDropdown'
import { ProfileDropdown } from './ProfileDropdown'
import { HeaderPopup } from './HeaderPopup'
import { UserAvatar, AvatarPlaceholder } from './UserAvatar'

/** Each page already renders its Header; authentication is shared through stores. */
export function Header() {
  const { t } = useTranslation()
  const isDark = useThemeStore((state) => state.isDark)
  const navigate = useNavigate()
  const {
    navOpen, searchOpen, profileOpen, toggleNav, openSearch, toggleProfile,
    closeSearch, setSearchQuery, searchQuery, closeNav, closeProfile, openAuthModal,
  } = useUIStore()
  const account = useAccountStore(selectActiveAccount)
  // The session is resolved asynchronously (`RootLayout` restores it through the
  // account store), so "no account" is not proof of a guest. Only a confirmed
  // `guest` phase may render the guest avatar and its sign-in label.
  const sessionPhase = useAccountStore(selectSessionPhase)
  const sessionKnown = sessionPhase !== 'restoring' && sessionPhase !== 'unavailable'
  const logout = useAccountStore((s) => s.logout)
  const { cart } = useServerCart()
  const totalItems = cart.data?.item_count ?? 0
  const accountId = account ? Number(account.id) : 0
  // Resolved only while the profile menu is open; the protected admin endpoint
  // is the single authority on the role, and a 403 hides the entry.
  const adminAccess = useGetUserApiV1AdminUsersUserIdGet(accountId, {
    query: {
      enabled: profileOpen && Number.isSafeInteger(accountId) && accountId > 0,
      retry: false,
      staleTime: 300_000,
    },
  })
  const headerRef = useRef<HTMLElement>(null)
  const navButtonRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const avatarRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (headerRef.current?.contains(target) || target.closest('[data-header-popup]')) return
      closeNav()
      closeSearch()
      closeProfile()
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [closeNav, closeSearch, closeProfile])

  useEffect(() => {
    if (!account) closeProfile()
  }, [account, closeProfile])

  const handleSearchKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      closeSearch()
      searchInputRef.current?.blur()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const trimmed = searchQuery.trim()
      if (trimmed) {
        closeSearch()
        navigate(`/catalog?q=${encodeURIComponent(trimmed)}`)
      }
    }
  }, [searchQuery, closeSearch, navigate])

  const currentUser = account
    ? { name: account.displayName, email: account.email, avatar: account.avatar }
    : null

  return (
    <header
      ref={headerRef}
      className="fixed top-0 left-0 right-0 z-50 bg-surface border-b border-border shadow-[0_1px_3px_var(--color-shadow)]"
    >
      {/* Tightened horizontal rhythm keeps the search as wide as possible while
          the currency selector joins the language selector. */}
      <div className="max-w-[1320px] mx-auto px-4 h-16 flex items-center gap-3">
        <button
          ref={navButtonRef}
          onClick={toggleNav}
          className="w-10 h-10 flex items-center justify-center rounded-md hover:bg-surface-3 transition-colors text-text-primary"
          aria-label={t('header.menu_label')}
        >
          <FiMenu className="w-5 h-5" />
        </button>
        <Link to="/" className="shrink-0 flex items-center gap-2" onClick={() => { closeNav(); closeProfile() }}>
          {/* The two approved PNGs carry different transparent padding and artwork
              proportions, so equal image heights cannot align their visible pixels.
              A fixed 108x36 box plus a dark-only translate/scale correction from the
              measured alpha bounds aligns the visible artwork of both themes. */}
          <span className="relative block h-9 w-[108px] shrink-0 overflow-hidden">
            <img
              src={isDark ? darkLogo : lightLogo}
              alt="PC Builder"
              className="absolute left-0 top-0 h-9 w-auto max-w-none"
              style={isDark ? {
                transformOrigin: 'left center',
                transform:
                  'translate(1.931979px, -0.930461px) scale(1.10782941)',
              } : undefined}
            />
          </span>
        </Link>
        <div className="flex-1 relative min-w-0">
          <div className="relative">
            <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-muted" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder={t('header.search_placeholder')}
              className="w-full h-10 pl-10 pr-10 bg-surface-3 border border-border rounded-lg text-sm text-text-primary placeholder-text-muted focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary transition-all"
              onFocus={openSearch}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
            />
            {searchQuery.trim() && (
              <button
                onClick={() => { setSearchQuery(''); searchInputRef.current?.focus() }}
                className="absolute right-3 top-1/2 -translate-y-1/2 w-5 h-5 text-text-muted hover:text-text-primary"
                aria-label={t('header.search_clear')}
              >
                <FiX className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
        <LanguageSwitcher />
        <CurrencySwitcher />
        <Link
          to="/cart"
          className="relative w-10 h-10 flex items-center justify-center rounded-md hover:bg-surface-3 transition-colors text-text-primary"
          aria-label={t('header.cart_label')}
        >
          <FiShoppingCart className="w-5 h-5" />
          {totalItems > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center bg-primary text-white text-[10px] font-medium rounded-full px-1">
              {totalItems}
            </span>
          )}
        </Link>
        <div className="relative shrink-0">
          {/*
            One control for every session state, with one geometry.

            The button is the approved guest composition: a 32px circle, a 6px gap
            and a 14px label line, i.e. 52px of content. Centred in the 64px row it
            leaves exactly 6px above and below. The same 52px box is used by the
            unresolved placeholder and by the signed-in avatar, so the session being
            restored can never reflow the header — the circle is optionally followed
            by the label and the column stays vertically centred.

            `-mx-1.5` keeps the control's contribution to the row at the previous
            40px: the circle, cart, selectors and search field keep their positions
            and the extra width only enlarges the clickable area into the 12px gap.
          */}
          <button
            onClick={() => account ? toggleProfile() : openAuthModal('login')}
            className="-mx-1.5 flex h-[52px] w-[52px] flex-col items-center justify-center gap-[6px] rounded-full hover:opacity-80 transition-opacity"
            aria-label={sessionPhase === 'guest' ? t('header.sign_in') : t('header.profile_label')}
          >
            <span className="flex items-center">
              {sessionKnown ? (
                <UserAvatar
                  ref={avatarRef}
                  name={account?.displayName ?? ''}
                  src={account?.avatar}
                  guest={sessionPhase === 'guest'}
                  size="sm"
                />
              ) : (
                <AvatarPlaceholder size="sm" />
              )}
              {account && <FiChevronDown className="w-3.5 h-3.5 ml-1 text-text-muted" />}
            </span>
            {sessionPhase === 'guest' && (
              /* A block inside the button, directly under the circle and on the
                 circle's centre axis; the 52px column centres it horizontally. */
              <span className="text-[12px] leading-[14px] font-medium whitespace-nowrap text-text-secondary">
                {t('header.sign_in')}
              </span>
            )}
          </button>
        </div>
        {navOpen && (
          <HeaderPopup headerRef={headerRef} anchorRef={navButtonRef} placement="start" testId="navigation-popup">
            <NavigationMenu onClose={closeNav} />
          </HeaderPopup>
        )}
        {searchOpen && (
          <HeaderPopup headerRef={headerRef} anchorRef={searchInputRef} placement="stretch" testId="search-popup">
            <SearchDropdown />
          </HeaderPopup>
        )}
        {profileOpen && account && (
          <HeaderPopup headerRef={headerRef} anchorRef={avatarRef} placement="center" testId="profile-popup">
            <ProfileDropdown user={currentUser} onLogout={logout} adminLink={adminAccess.isSuccess} />
          </HeaderPopup>
        )}
      </div>
    </header>
  )
}
