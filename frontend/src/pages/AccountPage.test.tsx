import { render } from '../test-utils'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { useState, type ReactNode } from 'react'
import { AccountPage } from './AccountPage'
import { i18n } from '../i18n'
import { useAccountStore } from '../stores/accountStore'
import { useCartStore } from '../stores/cartStore'
import { useUIStore } from '../stores/uiStore'
import { notifications } from '../lib/notifications'

vi.mock('../components/Header', () => ({ Header: () => <div data-testid="header" /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div data-testid="footer" /> }))

/**
 * A **data** router: the account page guards unsaved profile/password drafts with
 * `useBlocker`, which throws outside a data router (spec §28.9).
 */
function DataRouterHost({ children }: { children: ReactNode }) {
  const [router] = useState(() => createMemoryRouter([{ path: '*', element: <>{children}</> }]))
  return <RouterProvider router={router} />
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); notifications.reset(); document.cookie = 'csrf_token=; Max-Age=0; path=/' })
beforeEach(() => {
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
  useCartStore.setState({ activeAccountId: null, items: [], orders: [], favorites: [], nextOrderId: 1 })
})

describe('account page session isolation', () => {
  it('#10 guards internal navigation while the profile draft differs', async () => {
    const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    render(<DataRouterHost><AccountPage /></DataRouterHost>)

    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Несохранённое имя' } })
    fireEvent.click(screen.getByRole('link', { name: /Покупок/ }))

    // The page guard asks before dropping the draft.
    expect(await screen.findByText('Покинуть страницу?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Остаться' }))
    await waitFor(() => expect(screen.queryByText('Покинуть страницу?')).toBeNull())
    // «Stay» keeps exactly what was typed.
    expect((screen.getByLabelText('Имя') as HTMLInputElement).value).toBe('Несохранённое имя')
  })

  it('#10 stops warning once the profile draft is reverted', async () => {
    const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    render(<DataRouterHost><AccountPage /></DataRouterHost>)

    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Несохранённое имя' } })
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'First User' } })
    fireEvent.click(screen.getByRole('link', { name: /Покупок/ }))

    // Nothing was lost, so no confirmation appears.
    expect(screen.queryByText('Покинуть страницу?')).toBeNull()
  })

  it('#10 treats filled password inputs as unsaved work', async () => {
    const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    render(<DataRouterHost><AccountPage /></DataRouterHost>)

    fireEvent.change(screen.getByLabelText('Текущий пароль'), { target: { value: 'secret-value' } })
    fireEvent.click(screen.getByRole('link', { name: /Покупок/ }))

    expect(await screen.findByText('Покинуть страницу?')).toBeTruthy()
  })

  it('updates the profile form when the server account changes', () => {
    const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    render(<DataRouterHost><AccountPage /></DataRouterHost>)
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Unsaved' } })
    act(() => useAccountStore.setState({ accounts: { '1': { account: { ...account, displayName: 'Updated User' } } } }))
    expect((screen.getByLabelText('Имя') as HTMLInputElement).value).toBe('Updated User')
  })

  it('discards unsaved personal data, passwords and delete confirmation on account switch', async () => {
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account: { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 } } } }))
    render(<DataRouterHost><AccountPage /></DataRouterHost>)

    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Unsaved secret name' } })
    fireEvent.change(screen.getByLabelText('Текущий пароль'), { target: { value: 'old-secret' } })
    fireEvent.click(screen.getByRole('button', { name: 'Удалить профиль' }))
    expect(screen.getByRole('button', { name: 'Да, удалить' })).toBeTruthy()

    act(() => useAccountStore.setState({ activeAccountId: '2', accounts: { '2': { account: { id: '2', email: 'second@example.test', username: 'second', displayName: 'Second User', avatar: '', createdAt: 0 } } } }))

    expect((screen.getByLabelText('Имя') as HTMLInputElement).value).toBe('Second User')
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('second@example.test')
    expect((screen.getByLabelText('Текущий пароль') as HTMLInputElement).value).toBe('')
    expect(screen.queryByRole('button', { name: 'Да, удалить' })).toBeNull()
    expect(screen.queryByDisplayValue('Unsaved secret name')).toBeNull()
  })
})

describe('account password field accessibility', () => {
  const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }
  beforeEach(() => {
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
  })
  afterEach(async () => { await act(async () => { await i18n.changeLanguage('ru') }) })

  it('labels the visibility toggle in Russian', () => {
    render(<DataRouterHost><AccountPage /></DataRouterHost>)

    fireEvent.click(screen.getByRole('button', { name: 'Показать: Текущий пароль' }))
    expect(screen.getByRole('button', { name: 'Скрыть: Текущий пароль' })).toBeTruthy()
  })

  it('labels the visibility toggle in English', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    render(<DataRouterHost><AccountPage /></DataRouterHost>)

    fireEvent.click(screen.getByRole('button', { name: 'Show: Current password' }))
    expect(screen.getByRole('button', { name: 'Hide: Current password' })).toBeTruthy()
    // No Russian accessibility label survives the switch.
    expect(screen.queryByRole('button', { name: /Показать|Скрыть/ })).toBeNull()
  })
})

describe('account page statistics cards', () => {
  const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }

  const renderWithServer = (stats: Record<string, number> | null) => {
    const mock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
      if (url.includes('/api/v1/profile')) {
        return stats ? json({ ...account, ...stats }) : json({ detail: 'boom' }, 500)
      }
      if (url.includes('/api/v1/cart/orders')) return json([])
      if (url.includes('/api/v1/cart')) return json({ id: 1, items: [], item_count: 0 })
      return json({ detail: 'Not found' }, 404)
    })
    vi.stubGlobal('fetch', mock)
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    render(<DataRouterHost><AccountPage /></DataRouterHost>)
    return mock
  }

  it('orders the statistics as Favorites, Purchases, Reviews', async () => {
    renderWithServer({ order_count: 4, review_count: 6, favorite_count: 51 })
    const favorites = await screen.findByRole('link', { name: /Избранное/ })
    const purchases = screen.getByRole('link', { name: /Покупок/ })
    const reviews = screen.getByRole('link', { name: /Отзывов/ })
    expect(favorites.getAttribute('href')).toBe('/account/favorites')
    expect(purchases.getAttribute('href')).toBe('/account/orders')
    // The reviews card now opens the own-reviews page, like the other two cards.
    expect(reviews.getAttribute('href')).toBe('/account/reviews')
    expect(favorites.compareDocumentPosition(purchases) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(purchases.compareDocumentPosition(reviews) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps the reviews count and the clickable card design', async () => {
    renderWithServer({ order_count: 4, review_count: 6, favorite_count: 51 })
    const reviews = await screen.findByRole('link', { name: /Отзывов/ })
    await waitFor(() => expect(reviews.textContent).toContain('6'))
    // Same card recipe as the favourites and purchases cards.
    expect(reviews.className).toContain('rounded-xl')
    expect(reviews.className).toContain('border-border')
    expect(reviews.className).toContain('bg-surface-2')
    expect(reviews.className).toContain('hover:border-primary')
    expect(reviews.querySelector('svg')).toBeTruthy()
  })

  it('shows the favorites count served by the backend profile endpoint', async () => {
    const mock = renderWithServer({ order_count: 4, review_count: 6, favorite_count: 51 })
    const favorites = await screen.findByRole('link', { name: /Избранное/ })
    await waitFor(() => expect(favorites.textContent).toContain('51'))
    expect(mock.mock.calls.some(([url]) => String(url).includes('/api/v1/profile'))).toBe(true)
  })

  it('does not invent a favorites count when the profile request fails', async () => {
    renderWithServer(null)
    const favorites = await screen.findByRole('link', { name: /Избранное/ })
    await waitFor(() => expect(favorites.textContent).toContain('—'))
    expect(favorites.textContent).not.toMatch(/\d/)
  })
})

describe('account page notifications', () => {
  const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }

  const stubProfileWrites = (options: { passwordStatus?: number } = {}) => {
    const userOut = {
      id: 1, email: account.email, username: account.username,
      display_name: account.displayName, avatar_url: null, created_at: '2026-01-01T00:00:00Z',
    }
    const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
      if (url.includes('/api/v1/auth/password') && init?.method === 'PATCH') {
        return options.passwordStatus && options.passwordStatus >= 400
          ? json({ detail: 'bad password' }, options.passwordStatus)
          : json({ detail: 'changed' })
      }
      if (url.includes('/api/v1/auth/profile') && init?.method === 'PATCH') return json(userOut)
      if (url.includes('/api/v1/profile')) return json({ order_count: 0, review_count: 0, favorite_count: 0 })
      if (url.includes('/api/v1/cart/orders')) return json([])
      if (url.includes('/api/v1/cart')) return json({ id: 1, items: [], item_count: 0 })
      return json({ detail: 'Not found' }, 404)
    })
    vi.stubGlobal('fetch', mock)
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    render(<DataRouterHost><AccountPage /></DataRouterHost>)
    return mock
  }

  const keys = () => notifications.getVisible().map((item) => item.messageKey)

  it('confirms a saved profile through the shared notification', async () => {
    stubProfileWrites()
    fireEvent.click(await screen.findByRole('button', { name: 'Сохранить изменения' }))
    await waitFor(() => expect(keys()).toContain('notifications.account.saved'))
  })

  it('confirms a password change and keeps the reauthentication requirement', async () => {
    stubProfileWrites()
    fireEvent.change(await screen.findByLabelText('Текущий пароль'), { target: { value: 'old-password' } })
    fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: 'new-password' } })
    fireEvent.change(screen.getByLabelText('Повтор нового пароля'), { target: { value: 'new-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Изменить пароль' }))

    await waitFor(() => expect(keys()).toContain('notifications.account.password_changed'))
    // The session is gone by design, so the login modal keeps asking for it and the
    // page falls back to its guest panel instead of keeping the password fields.
    await waitFor(() => expect(useUIStore.getState().authModalOpen).toBe(true))
    expect(screen.queryByLabelText('Текущий пароль')).toBeNull()
    expect(screen.getByText('Войдите в аккаунт, чтобы управлять профилем и заказами.')).toBeTruthy()
  })

  it('keeps a rejected password change as an inline form error without a success message', async () => {
    stubProfileWrites({ passwordStatus: 401 })
    fireEvent.change(await screen.findByLabelText('Текущий пароль'), { target: { value: 'wrong' } })
    fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: 'new-password' } })
    fireEvent.change(screen.getByLabelText('Повтор нового пароля'), { target: { value: 'new-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Изменить пароль' }))

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    expect(keys()).not.toContain('notifications.account.password_changed')
  })
})

describe('account avatar session ownership', () => {
  const account = { id: '7', email: 'seven@example.test', username: 'seven', displayName: 'Seven', avatar: '', createdAt: 0 }
  const keys = () => notifications.getVisible().map((item) => item.messageKey)

  /**
   * Controllable decoder and canvas for the avatar helper.
   *
   * jsdom neither decodes images nor paints a canvas, so the pipeline is replaced
   * by a decoder the test resolves itself: that is what makes the interval between
   * "the file was selected" and "the profile request may start" controllable.
   */
  function stubAvatarPipeline() {
    let decode: (() => void) | null = null
    class DeferredImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      naturalWidth = 200
      naturalHeight = 200
      set src(_value: string) { decode = () => this.onload?.() }
    }
    vi.stubGlobal('Image', DeferredImage)
    Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:avatar'), configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,avatar')
    return { decode: () => decode?.() }
  }

  const stubAccountRequests = () => {
    const patches: string[] = []
    const userOut = {
      id: Number(account.id), email: account.email, username: account.username,
      display_name: account.displayName, avatar_url: 'data:image/png;base64,avatar',
      created_at: '2026-01-01T00:00:00Z',
    }
    const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
      if (url.includes('/api/v1/auth/profile') && init?.method === 'PATCH') {
        patches.push(String(init.body))
        return json(userOut)
      }
      if (url.includes('/api/v1/profile')) return json({ order_count: 0, review_count: 0, favorite_count: 0 })
      if (url.includes('/api/v1/cart/orders')) return json([])
      if (url.includes('/api/v1/cart')) return json({ id: 1, items: [], item_count: 0 })
      return json({ detail: 'Not found' }, 404)
    })
    vi.stubGlobal('fetch', mock)
    return { mock, patches }
  }

  const selectAvatar = () => {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([1, 2, 3])], 'avatar.png', { type: 'image/png' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    fireEvent.change(input)
  }

  const renderAccount = () => {
    act(() => useAccountStore.setState({ activeAccountId: account.id, accounts: { [account.id]: { account } } }))
    render(<DataRouterHost><AccountPage /></DataRouterHost>)
  }

  afterEach(() => { vi.restoreAllMocks() })

  it('uploads the avatar and confirms it within the unchanged session', async () => {
    const avatar = stubAvatarPipeline()
    const { patches } = stubAccountRequests()
    renderAccount()
    selectAvatar()

    await act(async () => { avatar.decode() })

    await waitFor(() => expect(keys()).toEqual(['notifications.account.avatar_updated']))
    expect(patches).toHaveLength(1)
    expect(patches[0]).toContain('data:image/png;base64,avatar')
  })

  it('never submits an avatar selected in a session that already ended', async () => {
    const avatar = stubAvatarPipeline()
    const { patches } = stubAccountRequests()
    renderAccount()
    selectAvatar()

    // Logout and login into the same account while the selected file is still
    // being decoded: same account id, different session.
    const pageFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'Logged out' }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    await act(async () => { await useAccountStore.getState().logout() })
    vi.stubGlobal('fetch', pageFetch)
    act(() => useAccountStore.setState({ activeAccountId: account.id, accounts: { [account.id]: { account } } }))

    await act(async () => { avatar.decode() })

    expect(patches).toHaveLength(0)
    expect(keys()).toHaveLength(0)
  })
})

describe('account page session restore', () => {
  const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }

  it('does not request a session refresh when an account is already known', async () => {
    document.cookie = 'csrf_token=valid; path=/'
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    const mock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify({ detail: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', mock)

    render(<DataRouterHost><AccountPage /></DataRouterHost>)

    expect(await screen.findByLabelText('Имя')).toBeTruthy()
    expect(mock.mock.calls.some(([url]) => String(url).includes('/auth/refresh'))).toBe(false)
  })

  it('shows an explicit retry instead of the guest panel when the first check fails, then the guest panel', async () => {
    document.cookie = 'csrf_token=valid; path=/'
    let fail = true
    const mock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/auth/refresh')) {
        return fail
          ? new Response(JSON.stringify({ detail: 'unavailable' }), { status: 503, headers: { 'Content-Type': 'application/json' } })
          : new Response(JSON.stringify({ detail: 'no session' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({ detail: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', mock)

    render(<DataRouterHost><AccountPage /></DataRouterHost>)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Не удалось загрузить')
    // Neither a permanent skeleton nor a guest panel that hides the failure.
    expect(screen.queryByTestId('account-skeleton')).toBeNull()
    expect(screen.queryByText('Войдите в аккаунт, чтобы управлять профилем и заказами.')).toBeNull()

    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))

    expect(await screen.findByText('Войдите в аккаунт, чтобы управлять профилем и заказами.')).toBeTruthy()
    expect(screen.queryByTestId('account-skeleton')).toBeNull()
  })
})

describe('account errors follow the interface language', () => {
  const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

  /**
   * Renders the signed-in page with an owned profile response and an owned profile
   * PATCH answer. Returns the number of profile requests actually sent.
   */
  const renderPage = (patchAnswer: (attempt: number) => Response) => {
    let patches = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/v1/auth/profile') && init?.method === 'PATCH') {
        patches += 1
        return patchAnswer(patches)
      }
      if (url.includes('/api/v1/profile')) {
        return json({ ...account, order_count: 1, review_count: 2, favorite_count: 3 })
      }
      if (url.includes('/api/v1/cart/orders')) return json([])
      if (url.includes('/api/v1/cart')) return json({ id: 1, items: [], item_count: 0 })
      return json({ detail: 'not found' }, 404)
    }))
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    render(<DataRouterHost><AccountPage /></DataRouterHost>)
    return () => patches
  }

  const submitProfile = async (name: string) => {
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: name } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
  }

  afterEach(async () => { await act(async () => { await i18n.changeLanguage('ru') }) })

  it('re-localizes an already visible known error on every language change', async () => {
    // 409 is the store's known "identifier taken" failure.
    const patches = renderPage(() => json({ detail: 'taken' }, 409))

    await submitProfile('Renamed User')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Email или имя пользователя уже заняты')

    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('alert').textContent).toBe('Email or username is already taken')

    await act(async () => { await i18n.changeLanguage('ru') })
    expect(screen.getByRole('alert').textContent).toBe('Email или имя пользователя уже заняты')

    // Switching the language re-renders; it never repeats the profile request.
    expect(patches()).toBe(1)
  })

  it('clears the stored error on the next attempt and shows the new outcome', async () => {
    const updated = { ...account, display_name: 'Renamed User' }
    const patches = renderPage((attempt) => attempt === 1 ? json({ detail: 'taken' }, 409) : json(updated))

    await submitProfile('Renamed User')
    expect((await screen.findByRole('alert')).textContent).toBe('Email или имя пользователя уже заняты')

    await submitProfile('Renamed User')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(patches()).toBe(2)
  })
})
