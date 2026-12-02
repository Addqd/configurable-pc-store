import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { useAccountStore } from '../stores/accountStore'
import { SavesPage } from './SavesPage'
import { ProductInfo } from '../components/ProductInfo'
import type { EnrichedProduct } from '../data/productDetails'
import { render as renderWithClient } from '../test-utils'

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

const build = {
  id: 42, user_id: 7, name: 'Private build', description: '',
  image_url: null, version: 1,
  created_at: '2026-11-17T14:30:00Z', updated_at: '2026-11-17T14:30:00Z',
  items: [{ slot: 'cpu', product_id: 7, product_name: 'Тестовый процессор', product_slug: 'cpu-1', price: '100.00' }],
}

const accountRecord = (id: string) => ({
  account: { id, username: id, email: `${id}@example.test`, displayName: id, avatar: '', createdAt: 0 },
})

beforeEach(() => {
  useAccountStore.setState({ activeAccountId: '7', accounts: { '7': accountRecord('7') } })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** Saved builds page with the list served; every mutation is controlled per test. */
function renderSaves(onAdd: () => Response, onDelete: () => Response) {
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    if (url.endsWith('/compatibility')) return json({ build_id: 42, overall_status: 'compatible', items: [] })
    if (url.endsWith('/api/v1/cart/builds') && method === 'POST') return onAdd()
    if (/\/api\/v1\/builds\/42$/.test(url) && method === 'DELETE') return onDelete()
    if (url.endsWith('/api/v1/builds') && method === 'GET') return json([build])
    return json({ detail: 'Not found' }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
  renderWithClient(<MemoryRouter><SavesPage /></MemoryRouter>)
  return fetchMock
}

const posts = (mock: ReturnType<typeof vi.fn>) =>
  mock.mock.calls.filter(([url, init]) => String(url).endsWith('/api/v1/cart/builds') && (init as RequestInit)?.method === 'POST')

const deletes = (mock: ReturnType<typeof vi.fn>) =>
  mock.mock.calls.filter(([url, init]) => /\/api\/v1\/builds\/42$/.test(String(url)) && (init as RequestInit)?.method === 'DELETE')

describe('#18 one click on Add-to-cart is one request', () => {
  it('sends exactly one POST for two clicks in the same tick', async () => {
    const mock = renderSaves(
      () => json({ id: 1, items: [], subtotal: '100.00', item_count: 1, created_at: '2026-11-17T14:30:00Z', updated_at: '2026-11-17T14:30:00Z' }),
      () => json({}, 204),
    )
    const button = await screen.findByRole('button', { name: /В корзину/ }) as HTMLButtonElement
    // The action unlocks only after the compatibility check answered.
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    fireEvent.click(button)

    await waitFor(() => expect(posts(mock)).toHaveLength(1))
  })

  it('unlocks the button after a failed add so it can be retried', async () => {
    const mock = renderSaves(() => json({ detail: 'boom' }, 500), () => json({}, 204))
    const button = await screen.findByRole('button', { name: /В корзину/ }) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)

    await waitFor(() => expect(posts(mock)).toHaveLength(1))
    await waitFor(() => expect((screen.getByRole('button', { name: /В корзину/ }) as HTMLButtonElement).disabled).toBe(false))
  })
})

describe('#19 a failed delete keeps the confirmation open', () => {
  it('shows the error inside the dialog and allows a retry', async () => {
    const mock = renderSaves(() => json({ detail: 'boom' }, 500), () => json({ detail: 'boom' }, 500))
    fireEvent.click(await screen.findByRole('button', { name: /Удалить сборку Private build/ }))
    const dialog = await screen.findByRole('alertdialog')

    fireEvent.click(within(dialog).getByRole('button', { name: /Удалить/ }))

    await waitFor(() => expect(deletes(mock)).toHaveLength(1))
    // The dialog is still open with an inline error, and the target is kept.
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Удалить/ }))
    await waitFor(() => expect(deletes(mock)).toHaveLength(2))
  })

  it('sends one DELETE for two confirms in the same tick', async () => {
    const mock = renderSaves(() => json({ detail: 'boom' }, 500), () => json({}, 204))
    fireEvent.click(await screen.findByRole('button', { name: /Удалить сборку Private build/ }))
    await screen.findByRole('alertdialog')

    const dialog = screen.getByRole('alertdialog')
    const confirm = within(dialog).getByRole('button', { name: /Удалить/ })
    fireEvent.click(confirm)
    fireEvent.click(confirm)

    await waitFor(() => expect(deletes(mock)).toHaveLength(1))
  })
})

describe('#22 the product quantity never exceeds the live stock', () => {
  const product = {
    id: 7, name: 'Видеокарта', category: 'Видеокарты', type: 'Дискретная', color: 'Чёрный',
    rating: 4.5, reviewCount: 2, addedAt: '2026-01-01', manufacturer: 'MSI',
    specs: [], price: 1000, image: '/p.png', slug: 'gpu-1',
    article: 'GPU-1', description: '', reviews: [], gallery: [], detailedSpecs: [],
    stockQuantity: 2,
  } as unknown as EnrichedProduct

  function renderInfo(quantity: number, onChange: (value: number) => void) {
    renderWithClient(
      <ProductInfo
        product={product}
        quantity={quantity}
        isFavorite={false}
        onQuantityChange={onChange}
        onAddToCart={() => {}}
        onBuyNow={() => {}}
        onToggleFavorite={() => {}}
        onShare={() => {}}
      />,
    )
  }

  it('disables the increment at the stock limit', () => {
    renderInfo(2, () => {})
    expect((screen.getByRole('button', { name: /Увеличить количество/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('clamps a requested quantity to the stock', () => {
    const changes: number[] = []
    renderInfo(1, (value) => changes.push(value))
    fireEvent.click(screen.getByRole('button', { name: /Увеличить количество/ }))
    expect(changes).toEqual([2])
  })
})
