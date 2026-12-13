import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { createTestQueryClient, render } from '../test-utils'
import { useAccountStore } from '../stores/accountStore'
import { useBuilderStore } from '../stores/builderStore'
import { notifications } from '../lib/notifications'
import { productDetailFixture } from '../test-admin-api'
import { SavesPage } from './SavesPage'

vi.mock('../components/Header', () => ({ Header: () => <header data-testid="header" /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <footer data-testid="footer" /> }))
vi.mock('../components/BackButton', () => ({ BackButton: () => <div /> }))
const data = { id: 42, user_id: 7, name: 'Private build', description: '', version: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', items: [] }
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
const signedIn = () => useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account: { id: '7', username: 'test', email: 'test@example.com', displayName: 'Test', avatar: '', createdAt: 0 } } } })
beforeEach(() => {
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
  useBuilderStore.getState().clearAll()
  notifications.reset()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  notifications.reset()
  useBuilderStore.getState().clearAll()
})

describe('private saved builds', () => {
  it('does not fetch private builds for a guest', () => {
    const mock = vi.fn(); vi.stubGlobal('fetch', mock)
    render(<MemoryRouter><SavesPage /></MemoryRouter>)
    expect(screen.getByText('Мои сборки')).toBeTruthy()
    expect(mock).not.toHaveBeenCalled()
  })
  it('disables cart for unknown compatibility and deletes only after confirmation', async () => {
    useAccountStore.setState({ activeAccountId: '7', accounts: { '7': { account: { id: '7', username: 'test', email: 'test@example.com', displayName: 'Test', avatar: '', createdAt: 0 } } } })
    let deleted = false
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/compatibility')) return json({ build_id: 42, overall_status: 'unknown', items: [] })
      if (url.endsWith('/42') && init.method === 'DELETE') { deleted = true; return new Response(null, { status: 204 }) }
      return json(deleted ? [] : [data])
    })
    vi.stubGlobal('fetch', mock)
    render(<MemoryRouter><SavesPage /></MemoryRouter>)
    await screen.findByText('Private build')
    await waitFor(() => expect((screen.getByRole('button', { name: /В корзину/i }) as HTMLButtonElement).disabled).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: /Удалить.*Private build/i }))
    const dialog = screen.getByRole('alertdialog')
    expect(deleted).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: /Удалить/i }))
    await waitFor(() => expect(deleted).toBe(true))
    await waitFor(() => expect(screen.queryByText('Private build')).toBeNull())
  })
  it('keeps the confirmation inert and single-flight while the DELETE is in flight', async () => {
    signedIn()
    const pending: { resolve?: () => void } = {}
    let deleteCalls = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/compatibility')) return json({ build_id: 42, overall_status: 'unknown', items: [] })
      if (url.endsWith('/42') && init.method === 'DELETE') {
        deleteCalls += 1
        await new Promise<void>((resolve) => { pending.resolve = resolve })
        return new Response(null, { status: 204 })
      }
      return json(deleteCalls > 0 ? [] : [data])
    }))

    render(<MemoryRouter><SavesPage /></MemoryRouter>)
    await screen.findByText('Private build')
    fireEvent.click(screen.getByRole('button', { name: /Удалить.*Private build/i }))
    const dialog = screen.getByRole('alertdialog')
    const confirm = within(dialog).getByRole('button', { name: /Удалить/i })

    fireEvent.click(confirm)

    // The render-visible blocking state (not a ref read during render) disables the
    // dialog and swallows Escape while the request is still in flight.
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(true))
    fireEvent.click(confirm)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    expect(deleteCalls).toBe(1)

    // Once it settles, the dialog closes and the confirmed deletion is applied.
    await act(async () => { pending.resolve?.() })
    await waitFor(() => expect(screen.queryByText('Private build')).toBeNull())
  })
})

describe('saved builds page-critical errors', () => {
  it.each([403, 404, 429, 500, 503])('replaces the saved builds page with the fullscreen %i page', async (status) => {
    signedIn()
    vi.stubGlobal('fetch', vi.fn(async () => json({ detail: 'boom' }, status)))
    render(<MemoryRouter><SavesPage /></MemoryRouter>)

    expect(await screen.findByText(String(status))).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Приносим извинения')
    expect(screen.queryByTestId('header')).toBeNull()
    expect(screen.queryByTestId('footer')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Мои сборки' })).toBeNull()
  })

  it('keeps an empty successful list as a valid state', async () => {
    signedIn()
    vi.stubGlobal('fetch', vi.fn(async () => json([])))
    render(<MemoryRouter><SavesPage /></MemoryRouter>)

    expect(await screen.findByRole('heading', { name: 'Сборок пока нет' })).toBeTruthy()
    expect(screen.getByTestId('header')).toBeTruthy()
    expect(screen.queryByText('Приносим извинения')).toBeNull()
  })

  it('keeps the saved builds when a background refetch fails', async () => {
    signedIn()
    let failing = false
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/compatibility')) return json({ build_id: 42, overall_status: 'compatible', items: [] })
      return failing ? json({ detail: 'boom' }, 503) : json([data])
    }))
    const client = createTestQueryClient()
    render(<MemoryRouter><SavesPage /></MemoryRouter>, { client })
    await screen.findByText('Private build')

    failing = true
    await act(async () => { await client.invalidateQueries() })

    expect(screen.getByText('Private build')).toBeTruthy()
    expect(screen.queryByText('Приносим извинения')).toBeNull()
  })

  it('keeps a status outside the approved list local', async () => {
    signedIn()
    vi.stubGlobal('fetch', vi.fn(async () => json({ detail: 'unauthorized' }, 401)))
    render(<MemoryRouter><SavesPage /></MemoryRouter>)

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('Приносим извинения')).toBeNull()
  })
})

/** A response promise that stays pending until the test resolves it. */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

const savedBuildWithItem = {
  ...data,
  items: [{
    slot: 'cpu', product_id: productDetailFixture.id, product_name: productDetailFixture.name,
    product_slug: productDetailFixture.slug, price: '100.00',
  }],
}

const accountRecord = (id: string) => ({
  account: { id, username: id, email: `${id}@example.test`, displayName: id, avatar: '', createdAt: 0 },
})

const signedInAs = (id = '7') => useAccountStore.setState({ activeAccountId: id, accounts: { [id]: accountRecord(id) } })

const notified = () => notifications.getVisible().map((item) => item.messageKey)

/**
 * Ends the current login and returns to the very same account.
 *
 * `logout()` is the real session-ending action, so the account is not only
 * cleared but the internal generation is bumped: the new login of account 7 is a
 * different session, which is exactly the case an account-id-only check misses.
 */
const reloginSameAccount = async (id = '7') => {
  const pageFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async () => json({ detail: 'Logged out' })))
  await useAccountStore.getState().logout()
  vi.stubGlobal('fetch', pageFetch)
  signedInAs(id)
}

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname}</output>
}

/** Saved builds page inside real routes, with the product lookup controlled per test. */
const renderSaves = (productResponse: () => Response | Promise<Response>) => {
  const mock = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/compatibility')) return json({ build_id: 42, overall_status: 'compatible', items: [] })
    // #14: the editor endpoint returns every component in one owner-scoped response.
    if (/\/api\/v1\/builds\/42\/editor$/.test(url)) return productResponse()
    if (url.endsWith('/api/v1/builds') && (init.method ?? 'GET') === 'GET') return json([savedBuildWithItem])
    return json({ detail: 'Not found' }, 404)
  })
  vi.stubGlobal('fetch', mock)
  render(
    <MemoryRouter initialEntries={['/builds']}>
      <LocationProbe />
      <Routes>
        <Route path="/builds" element={<SavesPage />} />
        <Route path="/builder" element={<div>BUILDER PAGE</div>} />
      </Routes>
    </MemoryRouter>,
  )
  return mock
}

describe('saved build loading session ownership', () => {
  it('reports an ordinary failed load exactly once', async () => {
    signedInAs()
    renderSaves(() => json({ detail: 'boom' }, 500))

    fireEvent.click(await screen.findByRole('button', { name: /Открыть/i }))

    await waitFor(() => expect(notified()).toEqual(['notifications.saved_builds.load_failed']))
    expect(screen.getByTestId('location').textContent).toBe('/builds')
  })

  it('restores a loaded build and opens the configurator', async () => {
    signedInAs()
    renderSaves(() => json({ build_id: 42, items: [{ slot: 'cpu', product: productDetailFixture }] }))

    fireEvent.click(await screen.findByRole('button', { name: /Открыть/i }))

    expect(await screen.findByText('BUILDER PAGE')).toBeTruthy()
    expect(screen.getByTestId('location').textContent).toBe('/builder')
    const restored = useBuilderStore.getState()
    expect(restored.editingBuildId).toBe(data.id)
    expect(restored.selections.cpu?.id).toBe(productDetailFixture.id)
    expect(notified()).toHaveLength(0)
  })

  it('does not deliver a delayed load failure to another account', async () => {
    signedInAs('7')
    const pendingProduct = deferred<Response>()
    renderSaves(() => pendingProduct.promise)

    fireEvent.click(await screen.findByRole('button', { name: /Открыть/i }))
    await waitFor(() => expect(useAccountStore.getState().activeAccountId).toBe('7'))

    // Another account becomes active while the product requests are still running.
    act(() => signedInAs('8'))
    await act(async () => { pendingProduct.resolve(json({ detail: 'boom' }, 500)) })

    expect(notified()).toHaveLength(0)
    expect(screen.getByTestId('location').textContent).toBe('/builds')
  })

  it('does not deliver a delayed load failure to a later login of the same account', async () => {
    signedInAs('7')
    const pendingProduct = deferred<Response>()
    renderSaves(() => pendingProduct.promise)

    fireEvent.click(await screen.findByRole('button', { name: /Открыть/i }))
    const captured = useAccountStore.getState().accounts
    expect(captured['7']).toBeTruthy()

    // Logout, then login into the same account again: same id, new session.
    await act(async () => { await reloginSameAccount('7') })
    await act(async () => { pendingProduct.resolve(json({ detail: 'boom' }, 500)) })

    expect(notified()).toHaveLength(0)
  })

  it('does not restore a build from a successful response of an invalidated session', async () => {
    signedInAs('7')
    const pendingProduct = deferred<Response>()
    renderSaves(() => pendingProduct.promise)

    fireEvent.click(await screen.findByRole('button', { name: /Открыть/i }))
    await act(async () => { await reloginSameAccount('7') })
    await act(async () => { pendingProduct.resolve(json({ build_id: 42, items: [{ slot: 'cpu', product: productDetailFixture }] })) })

    // A stale success must neither apply the outdated draft nor navigate.
    expect(screen.getByTestId('location').textContent).toBe('/builds')
    expect(screen.queryByText('BUILDER PAGE')).toBeNull()
    expect(useBuilderStore.getState().editingBuildId).toBeNull()
    expect(useBuilderStore.getState().selections.cpu).toBeNull()
    expect(notified()).toHaveLength(0)
  })
})
