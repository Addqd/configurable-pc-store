import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, act, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { render, createTestQueryClient } from '../test-utils'
import { useServerCart } from './useServerCart'
import { notifications } from '../lib/notifications'
import { useAccountStore } from '../stores/accountStore'
import { getGetCartApiV1CartGetQueryKey } from './generated/client'
import type { CartOut } from './generated/model'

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
/**
 * A complete `CartProductInfo` fixture.
 *
 * The response DTO is typed (#15), so a cart line's product must carry every
 * required field — a partial object is rejected by the generated Zod schema.
 */
const cartProduct = (id: number, name: string) => ({
  id, name, slug: `p-${id}`, category: 'Видеокарты', specs: [], short_characteristics: [],
  price: '5990.00', cover_image_url: '/p.jpg', is_active: true, stock_quantity: 10,
})
const cartBody = {
  id: 1,
  items: [{
    id: 11, kind: 'product', product_id: 4, product: cartProduct(4, 'Server item'),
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

  it('offers the open-cart action on a confirmed product addition', async () => {
    signIn()
    vi.stubGlobal('fetch', vi.fn(async () => json(cartBody, 201)))
    renderProbe()
    await act(async () => { await hookOf().add.mutateAsync({ productId: 7, quantity: 1 }) })
    await waitFor(() => expect(messages()).toEqual(['notifications.cart.product_added']))
    // The same approved action is available to every caller of the shared hook.
    expect(notifications.getVisible()[0].action).toEqual({
      labelKey: 'notifications.actions.open_cart',
      to: '/cart',
    })
  })

  it('keeps the mutation pending until the cart has refreshed', async () => {
    signIn()
    const jsonResponse = (data: unknown) => json(data)
    let cartGets = 0
    let releaseRefresh: ((response: Response) => void) | null = null
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/cart/products') && init?.method === 'POST') return jsonResponse(cartBody)
      if (url.endsWith('/cart') || url.includes('/cart?')) {
        cartGets += 1
        // The first read is the initial load; every later one is the refetch this
        // mutation has to wait for.
        if (cartGets === 1) return jsonResponse(cartBody)
        return new Promise<Response>((resolve) => { releaseRefresh = resolve })
      }
      return jsonResponse(cartBody)
    }))
    renderProbe()
    await waitFor(() => expect(cartGets).toBeGreaterThan(0))

    act(() => { hookOf().addProduct(7) })

    // The confirmation is already out, but the mutation is still pending: the
    // affected query has not refreshed, so no control may accept a new operation.
    await waitFor(() => expect(messages()).toEqual(['notifications.cart.product_added']))
    await waitFor(() => expect(releaseRefresh).not.toBeNull())
    expect(hookOf().add.isPending).toBe(true)

    await act(async () => { releaseRefresh?.(jsonResponse(cartBody)) })
    await waitFor(() => expect(hookOf().add.isPending).toBe(false))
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

/**
 * Checkout writes the confirmed empty cart into the shared cache.
 *
 * That write belongs to the account that paid for the order: a checkout that
 * settles after the session changed must not empty the cart of whoever is signed
 * in now, and a failing refresh cannot repair such a write afterwards.
 */
describe('cart checkout cache ownership', () => {
  const cartKey = getGetCartApiV1CartGetQueryKey()
  // #16: checkout now confirms the displayed quote; these tests only exercise the
  // cache-ownership contract, so a minimal, structurally valid quote is enough.
  const quote = { expectedTotal: '0.00', expectedLines: [] }
  const line = (id: number, name: string, quantity = 1) => ({
    id, kind: 'product', product_id: 4, product: cartProduct(4, name), quantity,
    unit_price: '5990.00', line_total: String(5990 * quantity), created_at: date, updated_at: date,
  })
  const cartWith = (items: ReturnType<typeof line>[]) => ({
    id: 1, items, subtotal: '5990.00', item_count: items.length, created_at: date, updated_at: date,
  })
  /** Fresh response per request: a `Response` body can only be read once. */
  const checkoutAnswer = () => json({
    order: { id: 5, user_id: 7, status: 'completed_demo', total_amount: '5990.00', item_count: 1, items: [], created_at: date },
  })
  const accountOf = (id: string) => ({ account: { id, email: `${id}@example.test`, username: id, displayName: id, avatar: '', createdAt: 0 } })

  it('never empties another account cart when a checkout settles after a switch', async () => {
    signIn()
    const client = createTestQueryClient()
    let resolveCheckout: ((response: Response) => void) | null = null
    let cartFails = false
    let checkouts = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/cart/checkout') && init?.method === 'POST') {
        checkouts += 1
        return new Promise<Response>((resolve) => { resolveCheckout = resolve })
      }
      if (url === '/api/v1/cart' || url.startsWith('/api/v1/cart?')) {
        return cartFails ? json({ detail: 'boom' }, 503) : json(cartBody)
      }
      return json({ items: [] })
    }))
    render(<Probe />, { client })
    await waitFor(() => expect(client.getQueryData(cartKey)).toBeTruthy())

    act(() => { hookOf().checkout.mutate(quote) })
    await waitFor(() => expect(resolveCheckout).not.toBeNull())

    // The customer switches accounts — the new account's cart is on screen — and
    // every later cart refresh fails, so only a correct guard can protect it.
    const otherCart = cartWith([line(21, 'Other account item')])
    act(() => {
      useAccountStore.setState({ accounts: { '99': accountOf('99') }, activeAccountId: '99' })
      client.setQueryData(cartKey, otherCart)
    })
    cartFails = true

    await act(async () => { resolveCheckout?.(checkoutAnswer()) })
    await waitFor(() => expect(hookOf().checkout.isPending).toBe(false))

    const cached = client.getQueryData<CartOut>(cartKey)
    expect(cached?.items).toHaveLength(1)
    expect(cached?.items?.[0]).toMatchObject({ id: 21, product: { name: 'Other account item' } })
    expect(cached?.item_count).toBe(1)
    // One purchase, never a second request from the cache write.
    expect(checkouts).toBe(1)
  })

  it('still empties the cart right after a same-session checkout, even when the refresh fails', async () => {
    signIn()
    const client = createTestQueryClient()
    let cartFails = false
    let checkouts = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/cart/checkout') && init?.method === 'POST') {
        checkouts += 1
        return checkoutAnswer()
      }
      if (url === '/api/v1/cart' || url.startsWith('/api/v1/cart?')) {
        return cartFails ? json({ detail: 'boom' }, 503) : json(cartBody)
      }
      return json({ items: [] })
    }))
    render(<Probe />, { client })
    await waitFor(() => expect(client.getQueryData(cartKey)).toBeTruthy())

    // The confirmed empty cart must survive a refresh that never answers with data.
    cartFails = true
    await act(async () => { await hookOf().checkout.mutateAsync(quote) })

    const cached = client.getQueryData<CartOut>(cartKey)
    expect(cached?.items).toEqual([])
    expect(cached?.item_count).toBe(0)
    expect(cached?.subtotal).toBe('0.00')
    expect(checkouts).toBe(1)
  })
})
