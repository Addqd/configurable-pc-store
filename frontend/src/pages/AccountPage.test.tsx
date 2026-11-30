import { render } from '../test-utils'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { AccountPage } from './AccountPage'
import { useAccountStore } from '../stores/accountStore'
import { useCartStore } from '../stores/cartStore'
import { useUIStore } from '../stores/uiStore'
import { notifications } from '../lib/notifications'

vi.mock('../components/Header', () => ({ Header: () => <div data-testid="header" /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div data-testid="footer" /> }))

afterEach(() => { cleanup(); vi.unstubAllGlobals(); notifications.reset(); document.cookie = 'csrf_token=; Max-Age=0; path=/' })
beforeEach(() => {
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
  useCartStore.setState({ activeAccountId: null, items: [], orders: [], favorites: [], nextOrderId: 1 })
})

describe('account page session isolation', () => {
  it('updates the profile form when the server account changes', () => {
    const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    render(<MemoryRouter><AccountPage /></MemoryRouter>)
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Unsaved' } })
    act(() => useAccountStore.setState({ accounts: { '1': { account: { ...account, displayName: 'Updated User' } } } }))
    expect((screen.getByLabelText('Имя') as HTMLInputElement).value).toBe('Updated User')
  })

  it('discards unsaved personal data, passwords and delete confirmation on account switch', async () => {
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account: { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 } } } }))
    render(<MemoryRouter><AccountPage /></MemoryRouter>)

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
    render(<MemoryRouter><AccountPage /></MemoryRouter>)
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
    render(<MemoryRouter><AccountPage /></MemoryRouter>)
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

describe('account page session restore', () => {
  const account = { id: '1', email: 'first@example.test', username: 'first', displayName: 'First User', avatar: '', createdAt: 0 }

  it('does not request a session refresh when an account is already known', async () => {
    document.cookie = 'csrf_token=valid; path=/'
    act(() => useAccountStore.setState({ activeAccountId: '1', accounts: { '1': { account } } }))
    const mock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify({ detail: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', mock)

    render(<MemoryRouter><AccountPage /></MemoryRouter>)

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

    render(<MemoryRouter><AccountPage /></MemoryRouter>)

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
