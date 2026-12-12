import { render } from '../test-utils'
import { act, StrictMode } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { screen, fireEvent, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router'
import { Header } from './Header'
import i18n from '../i18n'
import { useUIStore } from '../stores/uiStore'
import { useCartStore } from '../stores/cartStore'
import { useAccountStore } from '../stores/accountStore'
import { useThemeStore } from '../stores/themeStore'

vi.mock('react-icons/fi', () => ({
  FiMenu: () => <div data-testid="fi-menu" />,
  FiSearch: () => <div data-testid="fi-search" />,
  FiShoppingCart: () => <div data-testid="fi-cart" />,
  FiChevronDown: () => <div data-testid="fi-chevron-down" />,
  FiX: () => <div data-testid="fi-x" />,
}))
vi.mock('react-icons/hi2', () => ({ HiMiniChevronRight: () => <div data-testid="hi-chevron" /> }))
vi.mock('./SearchDropdown', () => ({ SearchDropdown: () => <div data-testid="search-dropdown" /> }))
vi.mock('./ProfileDropdown', () => ({ ProfileDropdown: () => <div data-testid="profile-dropdown" /> }))
vi.mock('./NavigationMenu', () => ({ NavigationMenu: () => <div data-testid="navigation-menu" /> }))
// The two approved theme assets are mocked so the component is asserted on the
// module it resolves, not on Vite's hashed asset URL.
vi.mock('../assets/logo/pc builder logo.png', () => ({ default: 'mock-logo-light.png' }))
vi.mock('../assets/logo/pc builder logo dark.png', () => ({ default: 'mock-logo-dark.png' }))
vi.mock('../assets/placeholder.jpg', () => ({ default: 'mock-placeholder.jpg' }))

describe('Header', () => {
  beforeEach(() => {
    cleanup()
    useUIStore.setState({ navOpen: false, searchOpen: false, profileOpen: false, authModalOpen: false, searchQuery: '' })
    useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
    useCartStore.setState({ items: [], orders: [], favorites: [], nextOrderId: 1, activeAccountId: null })
    useThemeStore.setState({ isDark: false })
  })
  const renderHeader = () => render(<MemoryRouter><Header /></MemoryRouter>)
  const logoImage = () => screen.getByAltText('PC Builder') as HTMLImageElement

  it('renders the hamburger, logo, search, cart and profile controls', () => {
    renderHeader()
    expect(screen.getByLabelText('Открыть меню')).toBeTruthy()
    expect(screen.getByAltText('PC Builder')).toBeTruthy()
    expect(screen.getByPlaceholderText(/поиск комплектующих/i)).toBeTruthy()
    expect(screen.getByLabelText('Корзина')).toBeTruthy()
    expect(screen.getByLabelText('Войти')).toBeTruthy()
  })

  it('opens and closes navigation', () => {
    renderHeader()
    fireEvent.click(screen.getByLabelText('Открыть меню'))
    expect(screen.getByTestId('navigation-menu')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Открыть меню'))
    expect(screen.queryByTestId('navigation-menu')).toBeNull()
  })

  it('opens login instead of pretending a guest is authenticated', () => {
    renderHeader()
    fireEvent.click(screen.getByLabelText('Войти'))
    expect(useUIStore.getState().authModalOpen).toBe(true)
    expect(useUIStore.getState().authModalMode).toBe('login')
    expect(screen.queryByTestId('profile-dropdown')).toBeNull()
  })

  it('opens the profile dropdown for an authenticated account', () => {
    useAccountStore.setState({
      activeAccountId: 'id1',
      accounts: {
        id1: { account: { id: 'id1', email: 'a@b.com', username: 'demo', displayName: 'Demo', avatar: '', createdAt: 1 },
          password: { salt: 'salt', hash: 'hash' } },
      },
    })
    renderHeader()
    fireEvent.click(screen.getByLabelText('Профиль'))
    expect(screen.getByTestId('profile-dropdown')).toBeTruthy()
  })

  it('shows the server cart count', async () => {
    useAccountStore.setState({ activeAccountId: 'id1', accounts: { id1: { account: { id: 'id1', email: 'a@b.com', username: 'demo', displayName: 'Demo', avatar: '', createdAt: 1 } } } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 1, items: [], subtotal: '0.00', item_count: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    renderHeader()
    expect(await screen.findByText('1')).toBeTruthy()
    vi.unstubAllGlobals()
  })

  it('shows and closes the search dropdown', () => {
    renderHeader()
    const search = screen.getByPlaceholderText(/поиск комплектующих/i)
    fireEvent.focus(search)
    fireEvent.change(search, { target: { value: 'rtx' } })
    expect(screen.getByTestId('search-dropdown')).toBeTruthy()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByTestId('search-dropdown')).toBeNull()
  })

  it('renders the light logo in light theme', () => {
    renderHeader()
    expect(logoImage().getAttribute('src')).toBe('mock-logo-light.png')
    expect(logoImage().getAttribute('alt')).toBe('PC Builder')
    expect(logoImage().className).toBe('absolute left-0 top-0 h-9 w-auto max-w-none')
    // The light PNG needs no correction at all.
    expect(logoImage().style.transform).toBe('')
    expect(logoImage().style.transformOrigin).toBe('')
  })

  it('gives the logo a fixed 108x36 box that clips only its transparent padding', () => {
    renderHeader()
    const box = logoImage().parentElement as HTMLElement
    expect(box.tagName).toBe('SPAN')
    expect(box.className).toContain('h-9')
    expect(box.className).toContain('w-[108px]')
    expect(box.className).toContain('overflow-hidden')
    expect(box.className).toContain('relative')
  })

  it('renders the dark logo in dark theme', () => {
    useThemeStore.setState({ isDark: true })
    renderHeader()
    expect(logoImage().getAttribute('src')).toBe('mock-logo-dark.png')
  })

  it('applies the measured dark-only correction for the dark logo', () => {
    useThemeStore.setState({ isDark: true })
    renderHeader()
    // The two PNGs carry different transparent padding, so the dark artwork is
    // scaled and shifted to land on the light artwork's visible pixels.
    expect(logoImage().style.transform).toBe('translate(1.931979px, -0.930461px) scale(1.10782941)')
    expect(logoImage().style.transformOrigin).toBe('left center')
    expect(logoImage().className).toBe('absolute left-0 top-0 h-9 w-auto max-w-none')
  })

  it('swaps the logo as soon as the theme store changes, without remounting', () => {
    renderHeader()
    const before = logoImage()
    expect(before.getAttribute('src')).toBe('mock-logo-light.png')
    expect(before.style.transform).toBe('')
    act(() => { useThemeStore.getState().toggle() })
    expect(useThemeStore.getState().isDark).toBe(true)
    expect(logoImage().getAttribute('src')).toBe('mock-logo-dark.png')
    // Same DOM node: the header is updated in place, not re-rendered from scratch.
    expect(logoImage()).toBe(before)
    expect(logoImage().style.transform).toBe('translate(1.931979px, -0.930461px) scale(1.10782941)')
    act(() => { useThemeStore.getState().toggle() })
    expect(logoImage().getAttribute('src')).toBe('mock-logo-light.png')
    // The correction belongs to the dark artwork only; it is removed again.
    expect(logoImage().style.transform).toBe('')
  })

  it('keeps the logo linked to the home page', () => {
    render(
      <MemoryRouter initialEntries={['/catalog']}>
        <Header />
        <LocationProbe />
      </MemoryRouter>
    )
    expect(screen.getByTestId('location').textContent).toBe('/catalog')
    fireEvent.click(logoImage())
    expect(screen.getByTestId('location').textContent).toBe('/')
  })

  describe('profile avatar', () => {
    /** A confirmed guest: the control is named by its visible sign-in label. */
    const guestControl = () => screen.getByLabelText('Войти') as HTMLButtonElement
    /** An unresolved or authenticated session: the control keeps the profile name. */
    const avatar = () => screen.getByLabelText('Профиль') as HTMLButtonElement
    /** The 32px circle inside one control (photo, initials, guest icon or placeholder). */
    const circleIn = (control: HTMLButtonElement) => control.querySelector('span.rounded-full') as HTMLElement
    /** The circle of whichever control is currently rendered. */
    const circle = () => circleIn(screen.queryByLabelText('Войти') ? guestControl() : avatar())
    const silhouette = () => circle().querySelector('svg')
    /** The guest sign-in label — rendered only for a confirmed guest session. */
    const label = () => screen.queryByText('Войти')

    // The suite starts in the interface's default language; a test may change it.
    afterEach(async () => { await i18n.changeLanguage('ru') })

    const signIn = () => useAccountStore.setState({
      activeAccountId: 'id1',
      accounts: {
        id1: { account: { id: 'id1', email: 'a@b.com', username: 'demo', displayName: 'Demo', avatar: '', createdAt: 1 },
          password: { salt: 'salt', hash: 'hash' } },
      },
    })

    it('shows the filled guest silhouette while nobody is signed in', () => {
      renderHeader()

      const svg = silhouette()
      expect(svg).toBeTruthy()
      expect(svg!.getAttribute('viewBox')).toBe('0 0 100 100')
      expect(svg!.getAttribute('aria-hidden')).toBe('true')
      expect(svg!.getAttribute('focusable')).toBe('false')
      expect(svg!.querySelector('circle')?.getAttribute('r')).toBe('18')
      expect(svg!.querySelector('path')?.getAttribute('fill')).toBe('currentColor')
      // No initials and no photo: the identity slots stay empty …
      expect(circle().textContent).toBe('')
      expect(circle().querySelector('img')).toBeNull()
      // …and the only text is the localized sign-in label below the circle.
      expect(label()?.textContent).toBe('Войти')
    })

    it('keeps the guest avatar on the existing 32px circle and theme tokens', () => {
      renderHeader()

      const box = circle()
      expect(box.className).toContain('h-8 w-8')
      expect(box.className).toContain('rounded-full')
      expect(box.className).toContain('overflow-hidden')
      expect(box.className).toContain('bg-primary-light')
      expect(box.className).toContain('text-primary')
      // The control is the approved 52px column, never a 40px button that would
      // clip or compress the label; the circle inside it stays 32px.
      expect(guestControl().className).toContain('flex-col')
      expect(guestControl().className).not.toContain('h-10')
    })

    it('lays the guest control out as a 52px column with a 6px gap and a 14px label line', () => {
      renderHeader()

      const control = guestControl()
      // 32px circle + 6px gap + 14px label line = 52px, centred in the 64px header,
      // which leaves 6px above and 6px below.
      for (const utility of ['h-[52px]', 'w-[52px]', 'flex-col', 'items-center', 'justify-center', 'gap-[6px]']) {
        expect(control.className).toContain(utility)
      }
      // The wider control takes its space from the existing 12px gap instead of
      // shrinking the search field or moving the cart and selectors.
      expect(control.className).toContain('-mx-1.5')
      expect(control.className).not.toContain('overflow-hidden')
      // Both the circle and the label are direct children of the one control, so
      // they share its centre axis and the whole group is one target.
      expect(control.children).toHaveLength(2)
      expect(control.children[0].querySelector('svg')).toBeTruthy()
      expect((control.children[1] as HTMLElement).textContent).toBe('Войти')
      expect(control.children[1].className).toContain('text-[12px]')
      expect(control.children[1].className).toContain('leading-[14px]')
      expect(control.children[1].className).toContain('font-medium')
      expect(control.children[1].className).toContain('whitespace-nowrap')
      expect(control.children[1].className).toContain('text-text-secondary')
    })

    it('reserves the same control box while the session is unresolved, confirmed and signed in', () => {
      useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'restoring' })
      renderHeader()

      // The box that reserves the layout space is independent of the session
      // state, so resolving the session cannot move the header.
      const unresolved = avatar().className
      act(() => { useAccountStore.setState({ sessionPhase: 'unavailable' }) })
      expect(avatar().className).toBe(unresolved)
      act(() => { useAccountStore.setState({ sessionPhase: 'guest' }) })
      expect(guestControl().className).toBe(unresolved)
      act(() => { signIn() })
      expect(avatar().className).toBe(unresolved)
    })

    it('still opens the login modal when a guest activates the profile control', () => {
      renderHeader()
      fireEvent.click(guestControl())

      expect(useUIStore.getState().authModalOpen).toBe(true)
      expect(useUIStore.getState().authModalMode).toBe('login')
      expect(screen.queryByTestId('profile-dropdown')).toBeNull()
      // The guest stays a guest: the click does not change the avatar.
      expect(silhouette()).toBeTruthy()
    })

    it('shows the initials of a signed-in user without a photo, not the guest icon', () => {
      signIn()
      renderHeader()

      expect(silhouette()).toBeNull()
      expect(circle().textContent).toBe('D')
    })

    it('shows the uploaded photo of a signed-in user', () => {
      useAccountStore.setState({
        activeAccountId: 'id1',
        accounts: {
          id1: { account: { id: 'id1', email: 'a@b.com', username: 'demo', displayName: 'Demo', avatar: '/photo.png', createdAt: 1 },
            password: { salt: 'salt', hash: 'hash' } },
        },
      })
      renderHeader()

      expect(silhouette()).toBeNull()
      expect((circle().querySelector('img') as HTMLImageElement).getAttribute('src')).toBe('/photo.png')
    })

    it('falls back to initials when the uploaded photo fails to load', () => {
      useAccountStore.setState({
        activeAccountId: 'id1',
        accounts: {
          id1: { account: { id: 'id1', email: 'a@b.com', username: 'demo', displayName: 'Demo', avatar: '/broken.png', createdAt: 1 },
            password: { salt: 'salt', hash: 'hash' } },
        },
      })
      renderHeader()

      fireEvent.error(circle().querySelector('img') as HTMLImageElement)

      expect(circle().textContent).toBe('D')
      expect(circle().querySelector('img')).toBeNull()
      expect(silhouette()).toBeNull()
    })

    it('always opens the profile dropdown for an authenticated account', () => {
      signIn()
      renderHeader()
      fireEvent.click(avatar())

      expect(screen.getByTestId('profile-dropdown')).toBeTruthy()
      expect(useUIStore.getState().authModalOpen).toBe(false)
    })

    it('renders the guest icon from theme tokens in both themes', () => {
      const { rerender } = renderHeader()
      expect(silhouette()).toBeTruthy()
      expect(circle().className).toContain('text-primary')

      act(() => { useThemeStore.getState().toggle() })
      rerender(<MemoryRouter><Header /></MemoryRouter>)

      // Same markup in dark mode: the tokens supply the colours, not the icon.
      expect(silhouette()).toBeTruthy()
      expect(circle().className).toContain('bg-primary-light')
      expect(circle().className).toContain('text-primary')
      expect(circle().textContent).toBe('')
    })

    it('shows a neutral circle and no guest icon while the session is unresolved', () => {
      useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'restoring' })
      renderHeader()

      const box = circle()
      expect(box.className).toContain('h-8 w-8')
      expect(box.className).toContain('rounded-full')
      // Nothing is known yet: no silhouette, no photo, no initials, no label.
      expect(box.querySelector('svg')).toBeNull()
      expect(box.querySelector('img')).toBeNull()
      expect(box.textContent).toBe('')
      expect(screen.queryByText('Войти')).toBeNull()
      expect(screen.queryByText('Sign in')).toBeNull()
      // Unresolved is not a guest: the control keeps the profile name.
      expect(avatar()).toBeTruthy()
      // The rest of the header is visible immediately.
      expect(screen.getByLabelText('Открыть меню')).toBeTruthy()
      expect(screen.getByLabelText('Корзина')).toBeTruthy()
      expect(screen.getByPlaceholderText(/поиск комплектующих/i)).toBeTruthy()
    })

    it('goes straight from the neutral circle to the restored account, never through the guest icon', () => {
      useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'restoring' })
      renderHeader()
      expect(silhouette()).toBeNull()

      // The restore answer arrives: the same control now shows the real identity.
      act(() => { signIn() })

      expect(silhouette()).toBeNull()
      expect(circle().textContent).toBe('D')
      expect(screen.queryByText('Войти')).toBeNull()
    })

    it('does not present an unavailable session as a confirmed guest', () => {
      useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'unavailable' })
      renderHeader()

      expect(circle().querySelector('svg')).toBeNull()
      expect(circle().textContent).toBe('')
      expect(screen.queryByText('Войти')).toBeNull()
      expect(avatar()).toBeTruthy()
    })

    it('renders the sign-in label below the circle as part of one clickable control', () => {
      renderHeader()

      const text = label()
      expect(text).toBeTruthy()
      expect(text!.tagName).toBe('SPAN')
      // The label is inside the guest button, so the whole group is one target.
      expect(text!.closest('button')).toBe(guestControl())
      fireEvent.click(text!)
      expect(useUIStore.getState().authModalOpen).toBe(true)
      expect(useUIStore.getState().authModalMode).toBe('login')
    })

    it('opens the login modal from the keyboard', async () => {
      const user = userEvent.setup()
      renderHeader()

      act(() => { guestControl().focus() })
      await user.keyboard('{Enter}')

      expect(useUIStore.getState().authModalOpen).toBe(true)
      expect(useUIStore.getState().authModalMode).toBe('login')
      // The guest stays a guest: the activation does not change the avatar.
      expect(silhouette()).toBeTruthy()
    })

    it('shows the guest control when the restore confirms there is no session', () => {
      useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'restoring' })
      renderHeader()
      expect(silhouette()).toBeNull()
      expect(label()).toBeNull()

      act(() => { useAccountStore.setState({ sessionPhase: 'guest' }) })

      expect(silhouette()).toBeTruthy()
      expect(label()?.textContent).toBe('Войти')
    })

    it('keeps the neutral circle when the restore cannot confirm the session', () => {
      useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'restoring' })
      renderHeader()

      act(() => { useAccountStore.setState({ sessionPhase: 'unavailable' }) })

      expect(circle().querySelector('svg')).toBeNull()
      expect(circle().querySelector('img')).toBeNull()
      expect(circle().textContent).toBe('')
      expect(label()).toBeNull()
      expect(screen.queryByText('Sign in')).toBeNull()
      expect(avatar()).toBeTruthy()
    })

    it('shows no sign-in label for an authenticated account', () => {
      signIn()
      renderHeader()

      expect(screen.queryByText('Войти')).toBeNull()
      expect(screen.queryByText('Sign in')).toBeNull()
      expect(circle().textContent).toBe('D')
    })

    it('localizes the guest label in Russian and English', async () => {
      await i18n.changeLanguage('ru')
      const { unmount } = renderHeader()
      expect(screen.getByText('Войти')).toBeTruthy()
      unmount()

      await i18n.changeLanguage('en')
      renderHeader()
      expect(screen.getByText('Sign in')).toBeTruthy()
      expect(screen.queryByText('Войти')).toBeNull()
    })

    it('renders exactly one guest circle and one label under React StrictMode', () => {
      render(
        <StrictMode>
          <MemoryRouter><Header /></MemoryRouter>
        </StrictMode>,
      )

      expect(screen.getAllByText('Войти')).toHaveLength(1)
      expect(guestControl().querySelectorAll('span.rounded-full')).toHaveLength(1)
      expect(guestControl().querySelector('svg')).toBeTruthy()
    })
  })
})

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>
}
