import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, act, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { render } from '../test-utils'
import { useServerCart } from './useServerCart'
import { notifications } from '../lib/notifications'
import { useAccountStore } from '../stores/accountStore'

/**
 * Cart notification boundary.
 *
 * `useServerCart` is the single place every storefront page adds a product
 * through, so it is also the single place that reports the result: the cards,
 * the catalog, the favorites page and the product page must never emit a second
 * message for the same action.
 */

type CartHook = ReturnType<typeof useServerCart>

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

const date = '2026-01-01T00:00:00Z'
const cartBody = {
  id: 1,
  items: [{
    id: 11, kind: 'product', product_id: 4, product: { id: 4, name: 'Server item' },
    quantity: 1, unit_price: '5990.00', line_total: '5990.00', created_at: date, updated_at: date,
  }],
  subtotal: '5990.00', item_count: 1, created_at: date, updated_at: date,
}

/** The rendered hook, captured after mount so the test body can drive it. */
const captured: { current: CartHook | null } = { current: null }

function Probe() {
  const value = useServerCart()
  useEffect(() => { captured.current = value })
  return null
}

const hookOf = (): CartHook => {
  if (!captured.current) throw new Error('cart hook is not rendered yet')
  return captured.current
}

const signIn = () => useAccountStore.setState({
  accounts: { '42': { account: { id: '42', email: 'a@example.test', username: 'a', displayName: 'A', avatar: '', createdAt: 0 } } },
  activeAccountId: '42',
})

const messages = () => notifications.getVisible().map((item) => item.messageKey)

const renderProbe = () => render(<Probe />)

afterEach(() => {
  cleanup()
  notifications.reset()
  captured.current = null
  vi.unstubAllGlobals()
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
})

describe('useServerCart notifications', () => {
  it('confirms a product only after the server accepted it', async () => {
    signIn()
    let resolveAdd: ((response: Response) => void) | null = null
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/cart/products') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => { resolveAdd = resolve })
      }
      return json(cartBody)
    }))
    renderProbe()
    act(() => { hookOf().addProduct(7, 2) })

    // Nothing is claimed while the request is still open.
    await waitFor(() => expect(resolveAdd).not.toBeNull())
    expect(messages()).toHaveLength(0)

    await act(async () => { resolveAdd?.(json(cartBody, 201)) })
    await waitFor(() => expect(messages()).toEqual(['notifications.cart.product_added']))
  })

  it('reports a rejected addition and never a success', async () => {
    signIn()
    vi.stubGlobal('fetch', vi.fn(async () => json({ detail: 'out of stock' }, 409)))
    renderProbe()
    act(() => { hookOf().addProduct(7) })
    await waitFor(() => expect(messages()).toEqual(['notifications.cart.product_add_failed']))
  })

  it('reports a failed quantity change but stays silent about a successful one', async () => {
    signIn()
    let fail = false
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/cart/11') && init?.method === 'PATCH') {
        return fail ? json({ detail: 'no stock' }, 409) : json(cartBody)
      }
      return json(cartBody)
    }))
    renderProbe()

    await act(async () => { await hookOf().update.mutateAsync({ id: 11, quantity: 3 }) })
    expect(messages()).toHaveLength(0)

    fail = true
    await act(async () => { await hookOf().update.mutateAsync({ id: 11, quantity: 9 }).catch(() => undefined) })
    await waitFor(() => expect(messages()).toEqual(['notifications.cart.quantity_failed']))
  })

  it('distinguishes a product removal from a build removal', async () => {
    signIn()
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/cart/') && init?.method === 'DELETE') return new Response(null, { status: 204 })
      return json(cartBody)
    }))
    renderProbe()

    await act(async () => { await hookOf().remove.mutateAsync({ id: 11, kind: 'product' }) })
    await waitFor(() => expect(messages()).toEqual(['notifications.cart.item_removed']))

    notifications.reset()
    await act(async () => { await hookOf().remove.mutateAsync({ id: 12, kind: 'build' }) })
    await waitFor(() => expect(messages()).toEqual(['notifications.cart.build_removed']))
  })

  it('reports a failed build removal with the build wording', async () => {
    signIn()
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/cart/') && init?.method === 'DELETE') return json({ detail: 'boom' }, 500)
      return json(cartBody)
    }))
    renderProbe()
    await act(async () => { await hookOf().remove.mutateAsync({ id: 12, kind: 'build' }).catch(() => undefined) })
    await waitFor(() => expect(messages()).toEqual(['notifications.cart.build_remove_failed']))
  })

  it('does not deliver a slow cart answer to another session', async () => {
    signIn()
    let resolveAdd: ((response: Response) => void) | null = null
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/cart/products') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => { resolveAdd = resolve })
      }
      return json(cartBody)
    }))
    const stop = notifications.watchEnvironment()
    renderProbe()
    act(() => { hookOf().addProduct(7) })
    await waitFor(() => expect(resolveAdd).not.toBeNull())

    act(() => { useAccountStore.setState({ accounts: {}, activeAccountId: null }) })
    await act(async () => { resolveAdd?.(json(cartBody, 201)) })
    await act(async () => { await Promise.resolve() })
    expect(messages()).toHaveLength(0)
    stop()
  })

  it('asks a guest to sign in instead of reporting a cart result', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(cartBody)))
    renderProbe()
    act(() => { hookOf().addProduct(7) })
    expect(messages()).toHaveLength(0)
  })
})
