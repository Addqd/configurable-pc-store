import { getProductsForCategory } from '../test-api'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { QueryClient } from '@tanstack/react-query'
import { render, createTestQueryClient } from '../test-utils'
import { BuilderPage } from './BuilderPage'
import { useBuilderStore, emptyBuilderSelections, selectionSignature, BUILDER_CATEGORIES, type BuilderSelections } from '../stores/builderStore'
import { useAccountStore } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import { i18n } from '../i18n'
import { Toaster } from '../components/ui/sonner'
import { notifications } from '../lib/notifications'

vi.mock('../components/Header', () => ({ Header: () => <div /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div /> }))
vi.mock('../components/BackButton', () => ({ BackButton: () => <div /> }))
vi.mock('../components/BuilderComponentRow', () => ({ BuilderComponentRow: () => <div /> }))
vi.mock('../components/BuilderSpecsTable', () => ({ BuilderSpecsTable: () => <div /> }))

beforeEach(() => {
  useBuilderStore.getState().startNewBuild()
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
  useUIStore.setState({ authModalOpen: false })
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await act(async () => { await i18n.changeLanguage('ru') })
})

const jsonResponse = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

const complete = (): BuilderSelections => ({
  cpu: getProductsForCategory('cpu')[0],
  mobo: getProductsForCategory('mobo')[0],
  gpu: getProductsForCategory('gpu')[0],
  ram: getProductsForCategory('ram')[0],
  storage: getProductsForCategory('storage')[0],
  psu: getProductsForCategory('psu')[0],
  case: getProductsForCategory('case')[0],
  cooling: getProductsForCategory('cooling')[0],
})
const selectAll = () => act(() => useBuilderStore.setState({ selections: complete() }))
const createButton = (name: RegExp = /Создать сборку/i) => screen.getByRole('button', { name }) as HTMLButtonElement
const cartButton = () => screen.getByRole('button', { name: /Добавить сборку в корзину/i }) as HTMLButtonElement
/** The page together with the one global notification surface it reports through. */
const renderBuilder = () => render(<MemoryRouter><BuilderPage /><Toaster /></MemoryRouter>)
/** Same page and notification surface, with an existing cache for cache assertions. */
const renderBuilderWith = (client: QueryClient) => render(<MemoryRouter><BuilderPage /><Toaster /></MemoryRouter>, { client })

const socketConflict = {
  build_id: 0,
  overall_status: 'incompatible',
  items: [
    {
      product_id: 0, product_name: '', slot: 'cpu+mobo_socket', status: 'incompatible',
      message: 'cpu.socket must equal mobo.socket',
      details: [
        { slot: 'cpu', product_id: 11, product_name: 'AMD Ryzen 5 7600X', code: 'socket', name: 'Сокет', data_type: 'string', unit: null, value: 'am5', display_value: 'am5' },
        { slot: 'mobo', product_id: 22, product_name: 'ASRock B650M Pro RS', code: 'socket', name: 'Сокет', data_type: 'string', unit: null, value: 'lga1700', display_value: 'lga1700' },
      ],
    },
  ],
}
const verdict = (status: 'compatible' | 'incompatible' | 'unknown', items: unknown[] = []) =>
  jsonResponse({ build_id: 0, overall_status: status, items })

/** Answers only the explicit compatibility endpoint; every other call fails loudly. */
function stubCompatibility(answer: (body: { items: { slot: string; product_id: number }[] }) => Promise<Response> | Response) {
  return vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/v1/builds/compatibility') return answer(JSON.parse(String(init.body)))
    if (url.startsWith('/api/v1/builds/')) return jsonResponse({ detail: 'Not found' }, 404)
    return jsonResponse({ detail: 'unexpected request' }, 500)
  })
}

interface PendingCheck {
  resolve: (response: Response) => void
  items: { slot: string; product_id: number }[]
}

/** Compatibility requests stay pending until the test releases exactly that one. */
function controlledCompatibility() {
  const pending: PendingCheck[] = []
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (url !== '/api/v1/builds/compatibility') return jsonResponse({ detail: 'unexpected request' }, 500)
    return await new Promise<Response>(resolve => {
      pending.push({ resolve, items: JSON.parse(String(init.body)).items })
    })
  })
  return { fetchMock, pending }
}

const cartBody = { id: 1, items: [], subtotal: '0.00', item_count: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }

interface PendingCart {
  resolve: (response: Response) => void
  items: { slot: string; product_id: number }[]
}

/** Every cart submission stays pending until the test releases exactly that one. */
function controlledCart() {
  const requests: PendingCart[] = []
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/v1/builds/compatibility') return verdict('compatible')
    if (url === '/api/v1/cart/builds' && init.method === 'POST') {
      return await new Promise<Response>(resolve => {
        requests.push({ resolve, items: JSON.parse(String(init.body)).items })
      })
    }
    return jsonResponse({ detail: 'unexpected request' }, 500)
  })
  return { fetchMock, requests }
}

describe('explicit compatibility check', () => {
  it('never requests compatibility on mount or when components are selected', async () => {
    const fetchMock = stubCompatibility(() => verdict('compatible'))
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    await act(async () => { await Promise.resolve() })
    selectAll()
    await act(async () => { await Promise.resolve() })
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/v1/builds/compatibility')).toHaveLength(0)
    expect(screen.getByText('Не проверена')).toBeTruthy()
    expect(cartButton().disabled).toBe(true)
  })

  it('keeps Create disabled until all eight components are selected', () => {
    vi.stubGlobal('fetch', stubCompatibility(() => verdict('compatible')))
    renderBuilder()
    expect(createButton().disabled).toBe(true)
    act(() => useBuilderStore.setState({ selections: { ...emptyBuilderSelections(), cpu: getProductsForCategory('cpu')[0] } }))
    expect(createButton().disabled).toBe(true)
    expect(document.getElementById('builder-create-validation')?.textContent).toMatch(/Выберите комплектующие/i)
  })

  it('enables Create for eight selections before any verification and sends one request per action', async () => {
    let release!: (response: Response) => void
    const fetchMock = stubCompatibility(() => new Promise<Response>(resolve => { release = resolve }))
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    expect(createButton().disabled).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.click(createButton())
    await waitFor(() => expect(screen.getByTestId('builder-compatibility-skeleton')).toBeTruthy())
    // While the check is pending a second submission is rejected.
    expect(createButton().disabled).toBe(true)
    fireEvent.click(createButton())
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/v1/builds/compatibility')).toHaveLength(1)

    await act(async () => { release(verdict('compatible')) })
    await waitFor(() => expect(screen.getByText('Всё совместимо')).toBeTruthy())
    expect(cartButton().disabled).toBe(false)
    expect(screen.getByText(/Сборка готова/i)).toBeTruthy()
  })

  it('opens a detailed conflict modal and a red notification for incompatibilities', async () => {
    vi.stubGlobal('fetch', stubCompatibility(() => verdict('incompatible', socketConflict.items)))
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Обнаружены несовместимости')).toBeTruthy()
    // Component categories, selected product names and the compared values.
    expect(within(dialog).getByText('Процессор')).toBeTruthy()
    expect(within(dialog).getByText('Материнская плата')).toBeTruthy()
    expect(within(dialog).getByText('AMD Ryzen 5 7600X')).toBeTruthy()
    expect(within(dialog).getByText('ASRock B650M Pro RS')).toBeTruthy()
    expect(within(dialog).getAllByText(/Сокет:/)).toHaveLength(2)
    expect(within(dialog).getByText('am5')).toBeTruthy()
    expect(within(dialog).getByText('lga1700')).toBeTruthy()
    expect(within(dialog).getByText('Сокет процессора должен совпадать с сокетом материнской платы.')).toBeTruthy()

    // The modal can be closed while the notification and the blocked cart stay.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Понятно' }))
    // The approved exit animation keeps the modal mounted until it has faded out.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByText(/Найдены несовместимости: 1/i)).toBeTruthy()
    expect(cartButton().disabled).toBe(true)
  })

  it('describes unknown verification as missing data, not as a conflict', async () => {
    const unknown = [{
      product_id: 0, product_name: '', slot: 'cpu+cooling_socket', status: 'unknown', message: 'cpu.socket must be listed in cooling.supported_sockets',
      details: [
        { slot: 'cpu', product_id: 11, product_name: 'AMD Ryzen 5 7600X', code: 'socket', name: 'Сокет', data_type: 'string', unit: null, value: 'am5', display_value: 'am5' },
        { slot: 'cooling', product_id: 33, product_name: 'DeepCool AK620', code: 'supported_sockets', name: 'Совместимые сокеты', data_type: 'string_list', unit: null, value: null, display_value: null },
      ],
    }]
    vi.stubGlobal('fetch', stubCompatibility(() => verdict('unknown', unknown)))
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())

    await screen.findByText(/Недостаточно данных для проверки: 1/i)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByText('Недостаточно данных')).toBeTruthy()
    expect(cartButton().disabled).toBe(true)
  })

  it('reports a failed request and allows retrying through Create', async () => {
    let failing = true
    vi.stubGlobal('fetch', stubCompatibility(() => failing ? Promise.resolve(jsonResponse({ detail: 'boom' }, 500)) : verdict('compatible')))
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())

    await screen.findByText(/Не удалось проверить совместимость/i)
    expect(cartButton().disabled).toBe(true)

    failing = false
    fireEvent.click(createButton())
    await waitFor(() => expect(screen.getByText('Всё совместимо')).toBeTruthy())
    expect(cartButton().disabled).toBe(false)
  })

  it('invalidates the verdict on any component change and never restores it', async () => {
    vi.stubGlobal('fetch', stubCompatibility(() => verdict('compatible')))
    renderBuilder()
    selectAll()
    const [first, second] = getProductsForCategory('cpu')
    act(() => useBuilderStore.getState().setProduct('cpu', first))
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))

    act(() => useBuilderStore.getState().setProduct('cpu', second))
    expect(cartButton().disabled).toBe(true)
    expect(screen.getByText('Не проверена')).toBeTruthy()

    // Switching back to the previously verified part does not restore its verdict.
    act(() => useBuilderStore.getState().setProduct('cpu', first))
    expect(cartButton().disabled).toBe(true)
    expect(screen.getByText('Не проверена')).toBeTruthy()
  })

  it('ignores a response that arrives after the selections changed', async () => {
    let release!: (response: Response) => void
    vi.stubGlobal('fetch', stubCompatibility(() => new Promise<Response>(resolve => { release = resolve })))
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(screen.getByTestId('builder-compatibility-skeleton')).toBeTruthy())

    act(() => useBuilderStore.getState().setProduct('cpu', getProductsForCategory('cpu')[1]))
    await act(async () => { release(verdict('compatible')) })

    expect(screen.queryByText('Всё совместимо')).toBeNull()
    expect(cartButton().disabled).toBe(true)
    expect(screen.getByText('Не проверена')).toBeTruthy()
  })
})

describe('verification attempt identity', () => {
  it('cannot settle a newer request of the identical configuration with an older response', async () => {
    const { fetchMock, pending } = controlledCompatibility()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    const [firstCpu, secondCpu] = getProductsForCategory('cpu')
    const signatureA = selectionSignature(useBuilderStore.getState().selections)

    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(1))

    // A → B → A: the second attempt carries the same configuration signature.
    act(() => useBuilderStore.getState().setProduct('cpu', secondCpu))
    act(() => useBuilderStore.getState().setProduct('cpu', firstCpu))
    expect(selectionSignature(useBuilderStore.getState().selections)).toBe(signatureA)
    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(2))

    // The outdated compatible answer of attempt 1 settles nothing.
    await act(async () => { pending[0].resolve(verdict('compatible')) })
    expect(screen.queryByText('Всё совместимо')).toBeNull()
    expect(screen.getByTestId('builder-compatibility-skeleton')).toBeTruthy()
    expect(cartButton().disabled).toBe(true)

    // Attempt 2 settles only its own response.
    await act(async () => { pending[1].resolve(verdict('compatible')) })
    await waitFor(() => expect(screen.getByText('Всё совместимо')).toBeTruthy())
    expect(cartButton().disabled).toBe(false)
  })

  it('cannot open the conflict modal with an outdated incompatible response', async () => {
    const { fetchMock, pending } = controlledCompatibility()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(1))

    act(() => useBuilderStore.getState().setProduct('cpu', getProductsForCategory('cpu')[1]))
    await act(async () => { pending[0].resolve(verdict('incompatible', socketConflict.items)) })

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryByText(/Найдены несовместимости/i)).toBeNull()
    expect(screen.getByText('Не проверена')).toBeTruthy()
    expect(cartButton().disabled).toBe(true)
  })

  it('cannot replace a valid newer verdict with an older incompatible answer', async () => {
    const { fetchMock, pending } = controlledCompatibility()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    const [firstCpu, secondCpu] = getProductsForCategory('cpu')

    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(1))
    act(() => useBuilderStore.getState().setProduct('cpu', secondCpu))
    act(() => useBuilderStore.getState().setProduct('cpu', firstCpu))
    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(2))

    await act(async () => { pending[1].resolve(verdict('incompatible', socketConflict.items)) })
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Понятно' }))
    expect(screen.getByText(/Найдены несовместимости: 1/i)).toBeTruthy()

    // The late answer of the first attempt must not overwrite the newer verdict.
    await act(async () => { pending[0].resolve(verdict('compatible')) })
    expect(screen.queryByText('Всё совместимо')).toBeNull()
    // The approved exit animation keeps the modal mounted until it has faded out.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByText(/Найдены несовместимости: 1/i)).toBeTruthy()
    expect(cartButton().disabled).toBe(true)
  })

  it('cannot replace the current verification state with an outdated failed request', async () => {
    const { fetchMock, pending } = controlledCompatibility()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    const secondCpu = getProductsForCategory('cpu')[1]

    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(1))
    act(() => useBuilderStore.getState().setProduct('cpu', secondCpu))
    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(2))

    // Attempt 2 succeeds, then attempt 1 fails: the failure is outdated.
    await act(async () => { pending[1].resolve(verdict('compatible')) })
    await waitFor(() => expect(screen.getByText('Всё совместимо')).toBeTruthy())
    await act(async () => { pending[0].resolve(jsonResponse({ detail: 'boom' }, 500)) })

    expect(screen.queryByText(/Не удалось проверить совместимость/i)).toBeNull()
    expect(screen.getByText('Всё совместимо')).toBeTruthy()
    expect(cartButton().disabled).toBe(false)
  })

  it('invalidates a pending attempt when the configurator is cleared, even for an identical signature', async () => {
    const { fetchMock, pending } = controlledCompatibility()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    const signatureA = selectionSignature(useBuilderStore.getState().selections)
    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: /^Очистить$/i }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Очистить/i }))
    selectAll()
    expect(selectionSignature(useBuilderStore.getState().selections)).toBe(signatureA)

    await act(async () => { pending[0].resolve(verdict('compatible')) })
    expect(screen.queryByText('Всё совместимо')).toBeNull()
    expect(screen.getByText('Не проверена')).toBeTruthy()
    expect(cartButton().disabled).toBe(true)

    // A new click starts a new request instead of reviving the outdated answer.
    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(2))
    await act(async () => { pending[1].resolve(verdict('compatible')) })
    await waitFor(() => expect(cartButton().disabled).toBe(false))
  })

  it('invalidates a pending attempt when a saved configuration with the same signature is opened', async () => {
    const { fetchMock, pending } = controlledCompatibility()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(pending).toHaveLength(1))

    act(() => useBuilderStore.getState().openSavedBuild(useBuilderStore.getState().selections, 42))
    await act(async () => { pending[0].resolve(verdict('compatible')) })

    expect(screen.queryByText('Всё совместимо')).toBeNull()
    expect(screen.getByText('Не проверена')).toBeTruthy()
    expect(cartButton().disabled).toBe(true)
  })
})

describe('cart integration', () => {
  it('adds a verified configuration to the cart without saving it first', async () => {
    signedIn()
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      if (url === '/api/v1/cart/builds' && init.method === 'POST') {
        return jsonResponse({ id: 1, items: [], subtotal: '0.00', item_count: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' })
      }
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Сборка добавлена в корзину/i)
    const cartPost = fetchMock.mock.calls.find(([url]) => url === '/api/v1/cart/builds')!
    const body = JSON.parse(String(cartPost[1].body))
    expect(body.saved_build_id).toBeUndefined()
    expect(body.items).toHaveLength(8)
    expect(body.quantity).toBe(1)
    // No saved-build record was created by the purchase.
    expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/v1/builds' && init.method === 'POST')).toBe(false)
  })

  it('requires authentication before adding a verified build to the cart', async () => {
    vi.stubGlobal('fetch', stubCompatibility(() => verdict('compatible')))
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())
    expect(useUIStore.getState().authModalOpen).toBe(true)
  })

  it('reports a rejected cart addition without enabling a second purchase', async () => {
    signedIn()
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/v1/builds/compatibility'
      ? verdict('compatible')
      : jsonResponse({ detail: 'Insufficient product stock' }, 422)))
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())
    await screen.findByText(/Не удалось добавить сборку в корзину/i)
    expect(screen.queryByText(/Сборка добавлена в корзину/i)).toBeNull()
  })
})

describe('cart submission guard', () => {
  const cartCalls = (fetchMock: { mock: { calls: [string, RequestInit][] } }) =>
    fetchMock.mock.calls.filter(([url, init]) => url === '/api/v1/cart/builds' && init.method === 'POST')

  it('submits one request for repeated immediate clicks and stays disabled until it settles', async () => {
    signedIn()
    const { fetchMock, requests } = controlledCart()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))

    // Three clicks in a row before the first request can answer.
    fireEvent.click(cartButton())
    fireEvent.click(cartButton())
    fireEvent.click(cartButton())
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(cartCalls(fetchMock)).toHaveLength(1)
    expect(cartButton().disabled).toBe(true)

    await act(async () => { requests[0].resolve(jsonResponse(cartBody)) })
    await screen.findByText(/Сборка добавлена в корзину/i)
    expect(cartButton().disabled).toBe(false)

    // The guard is released: an intentional second addition is a new request.
    fireEvent.click(cartButton())
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(cartButton().disabled).toBe(true)
    expect(requests[1].items).toEqual(requests[0].items)
    await act(async () => { requests[1].resolve(jsonResponse(cartBody)) })
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    expect(cartCalls(fetchMock)).toHaveLength(2)
  })

  it('rejects a duplicate click that lands before the pending state is committed', async () => {
    signedIn()
    const { fetchMock, requests } = controlledCart()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))

    // Both clicks are dispatched before React commits the pending state, so the
    // rendered disabled attribute cannot be what rejects the duplicate.
    await act(async () => {
      const button = cartButton()
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/v1/cart/builds')).toHaveLength(1)
    expect(cartButton().disabled).toBe(true)

    await act(async () => { requests[0].resolve(jsonResponse(cartBody)) })
    await screen.findByText(/Сборка добавлена в корзину/i)
  })

  it('releases the guard after a failed submission so a retry is possible', async () => {
    signedIn()
    const { fetchMock, requests } = controlledCart()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))

    fireEvent.click(cartButton())
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(cartButton().disabled).toBe(true)

    await act(async () => { requests[0].resolve(jsonResponse({ detail: 'Insufficient product stock' }, 422)) })
    await screen.findByText(/Не удалось добавить сборку в корзину/i)
    expect(cartButton().disabled).toBe(false)
    expect(screen.queryByText(/Сборка добавлена в корзину/i)).toBeNull()

    // The failure did not block the configuration permanently.
    fireEvent.click(cartButton())
    await waitFor(() => expect(requests).toHaveLength(2))
    await act(async () => { requests[1].resolve(jsonResponse(cartBody)) })
    await screen.findByText(/Сборка добавлена в корзину/i)
    expect(cartCalls(fetchMock)).toHaveLength(2)
  })

  it('never reports a pending submission as the configuration selected afterwards', async () => {
    signedIn()
    const { fetchMock, requests } = controlledCart()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))

    fireEvent.click(cartButton())
    await waitFor(() => expect(requests).toHaveLength(1))
    act(() => useBuilderStore.getState().setProduct('cpu', getProductsForCategory('cpu')[1]))

    await act(async () => { requests[0].resolve(jsonResponse(cartBody)) })
    // The completed submission is reported once; the configuration selected
    // afterwards is still unverified, so it can neither be purchased again nor
    // inherit that confirmation.
    await screen.findByText(/Сборка добавлена в корзину/i)
    expect(cartButton().disabled).toBe(true)
    expect(cartCalls(fetchMock)).toHaveLength(1)
  })

  it('does not deliver cart feedback to another account than the submitting one', async () => {
    signedIn()
    const { fetchMock, requests } = controlledCart()
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))

    fireEvent.click(cartButton())
    await waitFor(() => expect(requests).toHaveLength(1))
    act(() => useAccountStore.setState({ accounts: {}, activeAccountId: null }))

    await act(async () => { requests[0].resolve(jsonResponse(cartBody)) })
    expect(screen.queryByText(/Сборка добавлена в корзину/i)).toBeNull()
  })
})

describe('saved build identity in the cart request', () => {
  const savedItems = (selections: BuilderSelections) =>
    BUILDER_CATEGORIES.flatMap(slot => {
      const product = selections[slot]
      return product
        ? [{ slot, product_id: product.id, product_name: product.name, product_slug: product.slug, price: String(product.price) }]
        : []
    })
  const savedBuild = (selections: BuilderSelections, overrides: { name?: string; updated_at?: string; id?: number } = {}) => ({
    id: overrides.id ?? 42, user_id: 7, name: overrides.name ?? 'Gaming PC 2026', description: 'My own build',
    image_url: null, version: 1, created_at: '2026-01-01T00:00:00Z',
    updated_at: overrides.updated_at ?? '2026-01-01T00:00:00Z', items: savedItems(selections),
  })
  const cartPost = (fetchMock: { mock: { calls: [string, RequestInit][] } }) => {
    const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/v1/cart/builds' && init.method === 'POST')
    return call ? JSON.parse(String(call[1].body)) : null
  }

  it('submits the saved build identity for an unchanged saved configuration', async () => {
    signedIn()
    const products = complete()
    useBuilderStore.setState({ selections: products, editingBuildId: 42 })
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') return jsonResponse(savedBuild(products))
      if (url === '/api/v1/cart/builds' && init.method === 'POST') return jsonResponse(cartBody)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    await waitFor(() => expect(screen.queryByTestId('builder-saved-build-skeleton')).toBeNull())
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Сборка добавлена в корзину/i)
    const body = cartPost(fetchMock)
    expect(body.saved_build_id).toBe(42)
    expect(body.expected_items).toHaveLength(8)
    expect(body.items).toBeUndefined()
  })

  it('sends the verified direct configuration when the saved build no longer matches', async () => {
    signedIn()
    const products = complete()
    useBuilderStore.setState({ selections: products, editingBuildId: 42 })
    const stale = { ...products, cpu: getProductsForCategory('cpu')[1] }
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') return jsonResponse(savedBuild(stale))
      if (url === '/api/v1/cart/builds' && init.method === 'POST') return jsonResponse(cartBody)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    await waitFor(() => expect(screen.queryByTestId('builder-saved-build-skeleton')).toBeNull())
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Сборка добавлена в корзину/i)
    const body = cartPost(fetchMock)
    expect(body.saved_build_id).toBeUndefined()
    expect(body.items).toEqual(Object.entries(products).map(([slot, product]) => ({ slot, product_id: product!.id })))
  })

  it('uses the just-saved build identity while the saved-build query is still stale', async () => {
    signedIn()
    const products = complete()
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds' && init.method === 'POST') return jsonResponse(savedBuild(products, { updated_at: '2026-01-02T00:00:00Z' }), 201)
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      // The refetch still answers the previous version of the build.
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') {
        return jsonResponse(savedBuild({ ...products, cpu: getProductsForCategory('cpu')[1] }))
      }
      if (url === '/api/v1/cart/builds' && init.method === 'POST') return jsonResponse(cartBody)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(screen.getByRole('button', { name: /Сохранить сборку/i }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))
    await waitFor(() => expect(useBuilderStore.getState().editingBuildId).toBe(42))
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Сборка добавлена в корзину/i)
    const body = cartPost(fetchMock)
    expect(body.saved_build_id).toBe(42)
    expect(body.items).toBeUndefined()
  })

  it('reports an unresolved saved build identity instead of buying an unnamed configuration', async () => {
    signedIn()
    useBuilderStore.setState({ selections: complete(), editingBuildId: 42 })
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') return jsonResponse({ detail: 'boom' }, 500)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Не удалось определить сохранённую сборку/i)
    expect(cartPost(fetchMock)).toBeNull()
  })

  it('adds the configuration directly when the saved build was deleted', async () => {
    signedIn()
    const products = complete()
    useBuilderStore.setState({ selections: products, editingBuildId: 42 })
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') return jsonResponse({ detail: 'Build not found' }, 404)
      if (url === '/api/v1/cart/builds' && init.method === 'POST') return jsonResponse(cartBody)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    await waitFor(() => expect(screen.queryByTestId('builder-saved-build-skeleton')).toBeNull())
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Сборка добавлена в корзину/i)
    const body = cartPost(fetchMock)
    expect(body.saved_build_id).toBeUndefined()
    expect(body.items).toHaveLength(8)
  })

  it('ignores cached saved-build data once the server confirms the deletion', async () => {
    signedIn()
    const products = complete()
    useBuilderStore.setState({ selections: products, editingBuildId: 42 })
    const client = createTestQueryClient()
    // TanStack Query keeps this successful row even though the next refetch fails.
    client.setQueryData(['/api/v1/builds/42'], savedBuild(products))
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') return jsonResponse({ detail: 'Build not found' }, 404)
      if (url === '/api/v1/cart/builds' && init.method === 'POST') return jsonResponse(cartBody)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilderWith(client)
    await screen.findByText(/Сохранённая сборка не найдена/i)
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Сборка добавлена в корзину/i)
    const body = cartPost(fetchMock)
    // The deleted identity is not submitted and no expectation references it.
    expect(body.saved_build_id).toBeUndefined()
    expect(body.expected_items).toBeUndefined()
    // The verified configuration itself is submitted, unchanged.
    expect(body.items).toEqual(Object.entries(products).map(([slot, product]) => ({ slot, product_id: product!.id })))
    expect(useBuilderStore.getState().selections).toEqual(products)
    // No saved-build write and no cart request at the deleted id.
    expect(fetchMock.mock.calls.filter(([url, init]) => url === '/api/v1/builds/42' && (init.method ?? 'GET') !== 'GET')).toHaveLength(0)
    expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/v1/builds' && init.method === 'POST')).toBe(false)
  })

  it('ignores the last successful save once the server confirms the deletion', async () => {
    signedIn()
    const products = complete()
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds' && init.method === 'POST') return jsonResponse(savedBuild(products, { updated_at: '2026-01-02T00:00:00Z' }), 201)
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') return jsonResponse({ detail: 'Build not found' }, 404)
      if (url === '/api/v1/cart/builds' && init.method === 'POST') return jsonResponse(cartBody)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(screen.getByRole('button', { name: /Сохранить сборку/i }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))
    await waitFor(() => expect(useBuilderStore.getState().editingBuildId).toBe(42))
    await screen.findByText(/Сохранённая сборка не найдена/i)
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Сборка добавлена в корзину/i)
    const body = cartPost(fetchMock)
    expect(body.saved_build_id).toBeUndefined()
    expect(body.expected_items).toBeUndefined()
    expect(body.items).toHaveLength(8)
  })

  it('never treats a temporary request failure as a deletion', async () => {
    signedIn()
    const products = complete()
    useBuilderStore.setState({ selections: products, editingBuildId: 42 })
    const client = createTestQueryClient()
    client.setQueryData(['/api/v1/builds/42'], savedBuild(products))
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') return jsonResponse({ detail: 'boom' }, 500)
      if (url === '/api/v1/cart/builds' && init.method === 'POST') return jsonResponse(cartBody)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilderWith(client)
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Сборка добавлена в корзину/i)
    // A failed request is not proof of deletion: the known row still identifies the build.
    expect(screen.queryByText(/Сохранённая сборка не найдена/i)).toBeNull()
    expect(cartPost(fetchMock).saved_build_id).toBe(42)
  })

  it('does not reuse cached data that belongs to another build', async () => {
    signedIn()
    const products = complete()
    useBuilderStore.setState({ selections: products, editingBuildId: 42 })
    const client = createTestQueryClient()
    // The cached entry under this key holds a different build than the opened one.
    client.setQueryData(['/api/v1/builds/42'], savedBuild(products, { id: 41 }))
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/compatibility') return verdict('compatible')
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') return jsonResponse({ detail: 'boom' }, 500)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilderWith(client)
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))
    fireEvent.click(cartButton())

    await screen.findByText(/Не удалось определить сохранённую сборку/i)
    expect(cartPost(fetchMock)).toBeNull()
  })
})

describe('saving is independent of compatibility', () => {
  const savedBody = { id: 42, user_id: 7, name: 'My build', description: '', version: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', items: [] }

  it('saves an incomplete, unchecked configuration without checking it', async () => {
    signedIn()
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds' && init.method === 'POST') return jsonResponse(savedBody, 201)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    act(() => useBuilderStore.getState().setProduct('cpu', getProductsForCategory('cpu')[0]))
    fireEvent.click(screen.getByRole('button', { name: /Сохранить сборку/i }))
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'My build' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const post = fetchMock.mock.calls.find(([url, init]) => url === '/api/v1/builds' && init.method === 'POST')!
    expect(JSON.parse(String(post[1].body)).items).toHaveLength(1)
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/v1/builds/compatibility')).toBe(false)
    expect(useBuilderStore.getState().editingBuildId).toBe(42)
    expect(screen.getByText(/сохранена/i)).toBeTruthy()
  })

  it('saves an incompatible configuration without being blocked by the verdict', async () => {
    signedIn()
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/compatibility') return verdict('incompatible', socketConflict.items)
      if (url === '/api/v1/builds' && init.method === 'POST') return jsonResponse(savedBody, 201)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await screen.findByRole('alertdialog')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Понятно' }))

    fireEvent.click(screen.getByRole('button', { name: /Сохранить сборку/i }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/v1/builds' && init.method === 'POST')).toBe(true))
  })

  it('updates the existing saved build instead of creating another record', async () => {
    signedIn()
    const product = getProductsForCategory('cpu')[0]
    useBuilderStore.setState({ selections: { ...emptyBuilderSelections(), cpu: product }, editingBuildId: 42 })
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds/42' && (init.method ?? 'GET') === 'GET') {
        return jsonResponse({ ...savedBody, name: 'Old name', items: [{ slot: 'cpu', product_id: product.id, product_name: 'CPU', product_slug: 'cpu', price: '100.00' }] })
      }
      if (url === '/api/v1/builds/42' && init.method === 'PUT') return jsonResponse(savedBody)
      return jsonResponse({ detail: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderBuilder()
    const saveButton = screen.getByRole('button', { name: /Сохранить сборку/i }) as HTMLButtonElement
    await waitFor(() => expect(saveButton.disabled).toBe(false))
    fireEvent.click(saveButton)
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Updated name' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const writes = fetchMock.mock.calls.filter(([, init]) => init.method === 'PUT' || init.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(writes[0][0]).toBe('/api/v1/builds/42')
    expect(JSON.parse(String(writes[0][1].body))).toMatchObject({ name: 'Updated name', items: [{ slot: 'cpu', product_id: product.id }] })
  })

  it('shows the localized limit error when the fifth saved build is already reached', async () => {
    signedIn()
    useBuilderStore.setState({ selections: { ...emptyBuilderSelections(), cpu: getProductsForCategory('cpu')[0] } })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => url === '/api/v1/builds' && init.method === 'POST'
      ? jsonResponse({ detail: 'Saved build limit of 5 reached' }, 409)
      : jsonResponse({ detail: 'unexpected request' }, 500)))
    renderBuilder()
    fireEvent.click(screen.getByRole('button', { name: /Сохранить сборку/i }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))
    await screen.findByText(/Достигнут лимит сохранённых сборок \(5\)/i)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('keeps any save failure inside the open dialog and allows a retry', async () => {
    signedIn()
    useBuilderStore.setState({ selections: { ...emptyBuilderSelections(), cpu: getProductsForCategory('cpu')[0] } })
    let fail = true
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/v1/builds' && init.method === 'POST') {
        return fail ? jsonResponse({ detail: 'boom' }, 500) : jsonResponse(savedBody, 201)
      }
      return jsonResponse({ detail: 'unexpected request' }, 500)
    }))
    renderBuilder()
    fireEvent.click(screen.getByRole('button', { name: /Сохранить сборку/i }))
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'My build' } })
    fireEvent.change(screen.getByLabelText(/Описание/i), { target: { value: 'Quiet build' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))

    // The dialog stays open and explains the failure next to the fields: the
    // notification alone would be hidden below its scrim and would expire.
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByText('Не удалось сохранить сборку. Проверьте комплектующие и текущий аккаунт.')).toBeTruthy()
    expect(notifications.getVisible().map((item) => item.messageKey)).toEqual(['notifications.builder.save_failed'])
    // The user's own input is preserved for the retry.
    expect((screen.getByLabelText('Название') as HTMLInputElement).value).toBe('My build')
    expect((screen.getByLabelText(/Описание/i) as HTMLTextAreaElement).value).toBe('Quiet build')

    // Correcting the form clears the stale message.
    fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'My build 2' } })
    expect(within(screen.getByRole('dialog')).queryByText('Не удалось сохранить сборку. Проверьте комплектующие и текущий аккаунт.')).toBeNull()

    // A retry reaches the server with the corrected name.
    fail = false
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useBuilderStore.getState().editingBuildId).toBe(42)
  })

  it('offers the saved-builds action on a successful save', async () => {
    signedIn()
    useBuilderStore.setState({ selections: { ...emptyBuilderSelections(), cpu: getProductsForCategory('cpu')[0] } })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => url === '/api/v1/builds' && init.method === 'POST'
      ? jsonResponse(savedBody, 201)
      : jsonResponse({ detail: 'unexpected request' }, 500)))
    renderBuilder()
    fireEvent.click(screen.getByRole('button', { name: /Сохранить сборку/i }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The already-localized saved-builds action, pointing at the builds page.
    const saved = notifications.getVisible().find((item) => item.messageKey === 'notifications.builder.saved')
    expect(saved?.action).toEqual({ labelKey: 'notifications.actions.open_saved_builds', to: '/builds' })
  })
})

describe('builder save session ownership', () => {
  const savedBody = { id: 42, user_id: 7, name: 'My build', description: '', version: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', items: [] }
  const keys = () => notifications.getVisible().map((item) => item.messageKey)

  /** A response promise that stays pending until the test resolves it. */
  const deferred = <T,>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((res) => { resolve = res })
    return { promise, resolve }
  }

  /**
   * Ends the current login and returns to the very same account: the account id is
   * unchanged, but the session generation is not.
   */
  const reloginSameAccount = async () => {
    const pageFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ detail: 'Logged out' })))
    await useAccountStore.getState().logout()
    vi.stubGlobal('fetch', pageFetch)
    signedIn()
  }

  const startSave = async (pending: Promise<Response>) => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => (
      url === '/api/v1/builds' && init.method === 'POST'
        ? pending
        : jsonResponse({ detail: 'unexpected request' }, 500)
    )))
    renderBuilder()
    fireEvent.click(screen.getByRole('button', { name: /Сохранить сборку/i }))
    fireEvent.change(await screen.findByLabelText('Название'), { target: { value: 'My build' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Сохранить сборку' }))
    await waitFor(() => expect((screen.getByRole('dialog') as HTMLElement)).toBeTruthy())
  }

  it('does not apply a successful save of a session that already ended', async () => {
    signedIn()
    useBuilderStore.setState({ selections: { ...emptyBuilderSelections(), cpu: getProductsForCategory('cpu')[0] } })
    const pending = deferred<Response>()
    await startSave(pending.promise)

    await act(async () => { await reloginSameAccount() })
    await act(async () => { pending.resolve(jsonResponse(savedBody, 201)) })

    // The dialog, the builder identity and the confirmations stay with the session
    // that opened them: the stale save changes nothing here.
    expect(useBuilderStore.getState().editingBuildId).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(keys()).toHaveLength(0)
  })

  it('does not show a stale save failure inside the current session', async () => {
    signedIn()
    useBuilderStore.setState({ selections: { ...emptyBuilderSelections(), cpu: getProductsForCategory('cpu')[0] } })
    const pending = deferred<Response>()
    await startSave(pending.promise)

    await act(async () => { await reloginSameAccount() })
    await act(async () => { pending.resolve(jsonResponse({ detail: 'boom' }, 500)) })

    expect(within(screen.getByRole('dialog')).queryByText('Не удалось сохранить сборку. Проверьте комплектующие и текущий аккаунт.')).toBeNull()
    expect(keys()).toHaveLength(0)
    expect(useBuilderStore.getState().editingBuildId).toBeNull()
  })
})

describe('clearing the configurator', () => {
  it('removes selections, the verdict and every notice', async () => {
    vi.stubGlobal('fetch', stubCompatibility(() => verdict('compatible')))
    renderBuilder()
    selectAll()
    fireEvent.click(createButton())
    await waitFor(() => expect(cartButton().disabled).toBe(false))

    fireEvent.click(screen.getByRole('button', { name: /^Очистить$/i }))
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: /Очистить/i }))

    expect(useBuilderStore.getState().selections.cpu).toBeNull()
    expect(useBuilderStore.getState().verification).toBeNull()
    expect(screen.queryByText(/Сборка готова/i)).toBeNull()
    expect(screen.getByText('Не проверена')).toBeTruthy()
    expect(cartButton().disabled).toBe(true)
    expect(createButton().disabled).toBe(true)
  })
})

describe('english interface', () => {
  it('localizes the conflict modal without using server English text', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    vi.stubGlobal('fetch', stubCompatibility(() => verdict('incompatible', socketConflict.items)))
    renderBuilder()
    selectAll()
    fireEvent.click(createButton(/Create build/i))

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Incompatible components')).toBeTruthy()
    expect(within(dialog).getByText('Processor')).toBeTruthy()
    expect(within(dialog).getByText('Motherboard')).toBeTruthy()
    expect(within(dialog).getAllByText(/Socket:/)).toHaveLength(2)
    expect(within(dialog).getByText('The CPU socket must match the motherboard socket.')).toBeTruthy()
    expect(within(dialog).queryByText('cpu.socket must equal mobo.socket')).toBeNull()
  })
})

function signedIn() {
  useAccountStore.setState({
    activeAccountId: '7',
    accounts: { '7': { account: { id: '7', username: 'test', email: 'test@example.com', displayName: 'Test', avatar: '', createdAt: 0 } } },
  })
}

describe('#10 builder save dialog protects its own text draft', () => {
  const saveDialog = () => screen.getByRole('dialog')
  const nameField = () => screen.getByLabelText('Название') as HTMLInputElement

  function rejectEverything() {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ detail: 'unexpected request' }, 500)))
  }

  it('closes an unchanged dialog without asking', async () => {
    signedIn(); selectAll(); rejectEverything()
    renderBuilder()
    fireEvent.click(createButton(/Сохранить сборку/i))
    await screen.findByRole('dialog')

    fireEvent.click(within(saveDialog()).getByRole('button', { name: 'Отмена' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('asks before discarding a changed name and keeps it on «continue editing»', async () => {
    signedIn(); selectAll(); rejectEverything()
    renderBuilder()
    fireEvent.click(createButton(/Сохранить сборку/i))
    await screen.findByRole('dialog')
    fireEvent.change(nameField(), { target: { value: 'Моя сборка' } })

    fireEvent.click(within(saveDialog()).getByRole('button', { name: 'Отмена' }))

    // The confirmation appears above the dialog instead of closing it.
    expect(await screen.findByRole('alertdialog')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Продолжить редактирование' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(nameField().value).toBe('Моя сборка')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('discards once when the discard is confirmed', async () => {
    signedIn(); selectAll(); rejectEverything()
    renderBuilder()
    fireEvent.click(createButton(/Сохранить сборку/i))
    await screen.findByRole('dialog')
    fireEvent.change(nameField(), { target: { value: 'Моя сборка' } })

    fireEvent.click(within(saveDialog()).getByRole('button', { name: 'Отмена' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Закрыть без сохранения' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('captures a fresh baseline each time the dialog opens', async () => {
    signedIn(); selectAll(); rejectEverything()
    renderBuilder()
    // Change the configuration first: that is not a draft of this text dialog.
    act(() => useBuilderStore.getState().setProduct('cpu', getProductsForCategory('cpu')[1]))
    fireEvent.click(createButton(/Сохранить сборку/i))
    await screen.findByRole('dialog')

    fireEvent.click(within(saveDialog()).getByRole('button', { name: 'Отмена' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})