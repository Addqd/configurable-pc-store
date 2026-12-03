import { useState, StrictMode, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { act } from 'react'
import {
  createMemoryRouter, Link, Route, RouterProvider, Routes,
} from 'react-router'
import { notifications } from '../../lib/notifications'
import { useAccountStore } from '../../stores/accountStore'
import i18n from '../../i18n'
import { render } from '../../test-utils'
import { AdminProductFormPage } from './AdminProductFormPage'
import {
  characteristicDefinitionsFixture, jsonResponse, productDetailFixture,
  productOptionsFixture, stubAdminFetch,
} from '../../test-admin-api'

vi.mock('../../components/Header', () => ({ Header: () => <header data-testid="header" /> }))

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response> | undefined

/**
 * A **data** router in memory.
 *
 * The form protects unsaved work with `useBlocker`, which throws outside a data
 * router, so the existing declarative route tree is nested as the single catch-all
 * element (spec §28.9). Nothing else about the page or its assertions changed.
 */
function DataMemoryRouter({ initialEntries, children }: { initialEntries: string[]; children: ReactNode }) {
  const [router] = useState(() => createMemoryRouter(
    [{ path: '*', element: <>{children}</> }],
    { initialEntries },
  ))
  return <RouterProvider router={router} />
}

/** Version string with microseconds, exactly as PostgreSQL returns it. */
const VERSION = '2026-11-17T14:30:00.123456Z'
const editFixture = { ...productDetailFixture, updated_at: VERSION }

interface SetupOptions {
  /** Edit product 7 (default) or open the create form. */
  create?: boolean
  /** Status returned by the unified save. */
  saveStatus?: number
  /**
   * Successive responses of `GET /admin/products/7`; the last one repeats.
   *
   * A `status: 0` entry simulates a network failure (the request rejects).
   */
  detailResponses?: Array<{ status?: number; body?: Record<string, unknown> }>
  /** Mount the page inside a real `<StrictMode>`, as the application root does. */
  strict?: boolean
}

interface Captured {
  /** Every non-GET request the page issued, as `METHOD path`. */
  writes: string[]
  metadata: () => Record<string, unknown> | null
  files: () => File[]
  /** How many times the product detail was fetched. */
  detailGets: () => number
}

function setup(options: SetupOptions = {}): { fetchMock: ReturnType<typeof vi.fn>; captured: Captured } {
  const writes: string[] = []
  let lastMetadata: Record<string, unknown> | null = null
  let lastFiles: File[] = []
  let detailGets = 0

  const handler: Handler = (url, init) => {
    const method = init.method ?? 'GET'
    if (url.pathname === '/api/v1/admin/product-options') return jsonResponse(productOptionsFixture)
    if (url.pathname === '/api/v1/products/filters') {
      return jsonResponse({ categories: [], types: [], colors: ['Чёрный'], manufacturers: [] })
    }
    if (url.pathname === '/api/v1/admin/categories/8/characteristics') {
      return jsonResponse(characteristicDefinitionsFixture)
    }
    if (url.pathname === '/api/v1/admin/products/7' && method === 'GET') {
      const responses = options.detailResponses ?? []
      const entry = responses[Math.min(detailGets, responses.length - 1)]
      detailGets += 1
      if (entry?.status === 0) throw new TypeError('network request failed')
      if (entry?.status && entry.status >= 400) return jsonResponse({ detail: 'boom' }, entry.status)
      return jsonResponse(entry?.body ?? editFixture)
    }
    if (url.pathname === '/api/v1/admin/products/900' && method === 'GET') {
      return jsonResponse({ ...editFixture, id: 900, name: 'Тестовая видеокарта', images: [] })
    }

    if (method !== 'GET') writes.push(`${method} ${url.pathname}`)
    const readForm = () => {
      const form = init.body as FormData
      lastMetadata = JSON.parse(String(form.get('metadata'))) as Record<string, unknown>
      lastFiles = form.getAll('files') as File[]
    }

    if (url.pathname === '/api/v1/admin/products/full' && method === 'POST') {
      readForm()
      if (options.saveStatus) return jsonResponse({ detail: 'Не удалось создать товар' }, options.saveStatus)
      return jsonResponse({ ...editFixture, id: 900, name: 'Тестовая видеокарта', images: [] }, 201)
    }
    if (url.pathname === '/api/v1/admin/products/7/full' && method === 'PUT') {
      readForm()
      if (options.saveStatus) {
        return jsonResponse({ detail: 'The product was changed by someone else' }, options.saveStatus)
      }
      return jsonResponse({ ...editFixture, description: 'Новое описание' })
    }
    return undefined
  }

  const fetchMock = stubAdminFetch({ handler })
  const page = options.strict
    ? () => <StrictMode><AdminProductFormPage /></StrictMode>
    : () => <AdminProductFormPage />
  const tree = (
    <DataMemoryRouter initialEntries={[options.create ? '/admin/products/new' : '/admin/products/7/edit']}>
      <Routes>
        <Route path="/admin/products/new" element={page()} />
        <Route path="/admin/products/:productId/edit" element={page()} />
        <Route path="/admin/products" element={<div>LIST PAGE</div>} />
      </Routes>
      <Link to="/admin/products">to list</Link>
    </DataMemoryRouter>
  )
  // `main.tsx` mounts the whole tree inside `<StrictMode>`; wrapping the route
  // element keeps the development setup/cleanup cycle that the real app has.
  render(tree)
  return { fetchMock, captured: { writes, metadata: () => lastMetadata, files: () => lastFiles, detailGets: () => detailGets } }
}

function fillRequiredFields() {
  fireEvent.change(screen.getByLabelText('Название товара'), { target: { value: 'Тестовая видеокарта' } })
  fireEvent.change(screen.getByLabelText('Цена, ₽'), { target: { value: '19990' } })
  fireEvent.change(screen.getByLabelText('Количество на складе'), { target: { value: '5' } })
  fireEvent.change(screen.getByLabelText('Категория'), { target: { value: '8' } })
  fireEvent.change(screen.getByLabelText('Тип товара'), { target: { value: '8' } })
  fireEvent.change(screen.getByLabelText('Производитель'), { target: { value: '1' } })
}

const pickOption = (label: string, optionId: number) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value: String(optionId) } })
}

/** Completes the create form up to a submittable state. */
async function fillCreatableProduct() {
  fillRequiredFields()
  await screen.findByLabelText('Объём памяти')
  pickOption('Объём памяти', 12)
  pickOption('Шина памяти', 22)
}

/** Adds one file to the gallery through its hidden file input. */
function addFile(name = 'photo.png', type = 'image/png') {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [new File([new Uint8Array([1, 2, 3])], name, { type })] } })
}

const galleryOf = (metadata: Record<string, unknown> | null) =>
  (metadata?.gallery ?? []) as Array<Record<string, unknown>>

const productOf = (metadata: Record<string, unknown> | null) =>
  (metadata?.product ?? {}) as Record<string, unknown>

/** The move control of the first gallery tile. */
function firstMoveButton() {
  const button = document.querySelector<HTMLButtonElement>('[data-gallery-index="0"] button[data-gallery-move]')
  if (!button) throw new Error('move control not found')
  return button
}

beforeEach(() => {
  Object.defineProperty(URL, 'createObjectURL', { value: vi.fn(() => 'blob:preview'), configurable: true })
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true })
})

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await act(async () => { await i18n.changeLanguage('ru') })
})

describe('#1 gallery edits stay local until Save', () => {
  it('keeps an added file in the draft', async () => {
    const { captured } = setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })

    addFile()

    expect(screen.getByText('3 / 10 изображений')).toBeTruthy()
    expect(captured.writes).toEqual([])
  })

  it('reorders the draft without a request', async () => {
    const { captured } = setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })

    fireEvent.keyDown(firstMoveButton(), { key: 'ArrowRight' })

    expect(captured.writes).toEqual([])
  })

  it('removes a stored photo from the draft only, after the existing confirmation', async () => {
    const { captured } = setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })

    fireEvent.click(screen.getByRole('button', { name: 'Удалить изображение (1)' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить изображение' }))

    expect(screen.getByText('1 / 10 изображений')).toBeTruthy()
    expect(captured.writes).toEqual([])
  })

  it('rejects a wrong file type locally', async () => {
    const { captured } = setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })

    addFile('bad.gif', 'image/gif')

    expect(await screen.findByText('Можно загрузить только JPG, PNG или WebP')).toBeTruthy()
    expect(captured.writes).toEqual([])
  })
})

describe('#2 one atomic multipart save', () => {
  it('creates the product and gallery with a single POST to /products/full', async () => {
    const { captured } = setup({ create: true })
    await screen.findByRole('heading', { name: 'Добавление товара' })

    await fillCreatableProduct()
    addFile('first.png')
    fireEvent.click(screen.getByRole('button', { name: 'Добавить товар' }))

    await waitFor(() => expect(captured.metadata()).not.toBeNull())
    expect(captured.writes).toEqual(['POST /api/v1/admin/products/full'])
    const metadata = captured.metadata() as Record<string, unknown>
    // A create carries no precondition.
    expect(metadata.expected_updated_at).toBeUndefined()
    // The gallery is an indexed reference to the single uploaded file.
    expect(galleryOf(metadata)).toEqual([{ kind: 'new', upload_index: 0, alt_text: null }])
    expect(captured.files()).toHaveLength(1)
    expect(productOf(metadata).name).toBe('Тестовая видеокарта')
    expect(productOf(metadata).price).toBe('19990.00')
    expect(productOf(metadata).characteristics).toHaveLength(2)
  })

  it('navigates to the created product only after the confirmed save', async () => {
    const { captured } = setup({ create: true })
    await screen.findByRole('heading', { name: 'Добавление товара' })
    await fillCreatableProduct()

    fireEvent.click(screen.getByRole('button', { name: 'Добавить товар' }))

    // The save itself must be confirmed first.
    await waitFor(() => expect(captured.writes).toEqual(['POST /api/v1/admin/products/full']))
    // Then the create form is replaced by the editor of the created product: the
    // guard does not block the page's own post-save navigation.
    expect(await screen.findByRole('heading', { name: 'Редактирование товара' })).toBeTruthy()
    expect(screen.queryByText('Покинуть страницу?')).toBeNull()
  })

  it('keeps the whole draft when the save fails', async () => {
    const { captured } = setup({ create: true, saveStatus: 500 })
    await screen.findByRole('heading', { name: 'Добавление товара' })
    await fillCreatableProduct()
    addFile('kept.png')

    fireEvent.click(screen.getByRole('button', { name: 'Добавить товар' }))

    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0)
    // The file is still in the gallery and the form did not navigate away.
    expect(screen.getByText('1 / 10 изображений')).toBeTruthy()
    expect(screen.queryByText('LIST PAGE')).toBeNull()
    expect(captured.writes).toEqual(['POST /api/v1/admin/products/full'])
  })

  it('edits through one PUT carrying the exact version string', async () => {
    const { captured } = setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })

    fireEvent.change(screen.getByLabelText('Полное описание'), { target: { value: 'Новое описание' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))

    await waitFor(() => expect(captured.metadata()).not.toBeNull())
    expect(captured.writes).toEqual(['PUT /api/v1/admin/products/7/full'])
    const metadata = captured.metadata() as Record<string, unknown>
    // #4: the server's own ISO string, microseconds included — never a `Date`.
    expect(metadata.expected_updated_at).toBe(VERSION)
    // Existing photos keep their ids in the current cover order.
    expect(galleryOf(metadata)).toEqual([
      { kind: 'existing', image_id: 71 },
      { kind: 'existing', image_id: 72 },
    ])
  })

  it('mixes kept photos and new uploads in the submitted order', async () => {
    const { captured } = setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })

    addFile('new.png')
    fireEvent.change(screen.getByLabelText(/^Количество на складе/), { target: { value: '9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))

    await waitFor(() => expect(captured.metadata()).not.toBeNull())
    const gallery = galleryOf(captured.metadata())
    expect(gallery[2]).toEqual({ kind: 'new', upload_index: 0, alt_text: null })
    expect(gallery.filter((item) => item.kind === 'existing')).toHaveLength(2)
    expect(captured.files()).toHaveLength(1)
  })
})

describe('#4 a stale version is reported, never overwritten', () => {
  /** The version another administrator produced, with the description they saved. */
  const OTHER_VERSION = '2026-11-18T09:15:30.654321Z'
  const otherAdminProduct = {
    ...productDetailFixture,
    description: 'Changed by another administrator',
    updated_at: OTHER_VERSION,
  }

  const descriptionField = () => screen.getByLabelText('Полное описание') as HTMLTextAreaElement

  /** Edits the draft and gets a 409 from the unified save. */
  async function reachConflict(options: SetupOptions = {}) {
    const harness = setup({ saveStatus: 409, ...options })
    await screen.findByRole('heading', { name: 'Редактирование товара' })
    fireEvent.change(descriptionField(), { target: { value: 'My unsaved draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await screen.findByText('Товар изменён другим администратором')
    return harness
  }

  it('keeps the local draft until the destructive reload is explicitly confirmed', async () => {
    const { captured } = await reachConflict()
    const getsAfterConflict = captured.detailGets()

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    const dialog = await screen.findByRole('dialog')
    // The confirmation explains the consequence instead of silently replacing.
    expect(within(dialog).getByText(/будут потеряны/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Продолжить редактирование' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(descriptionField().value).toBe('My unsaved draft')
    // No replacement happened and no recovery request was started.
    expect(captured.detailGets()).toBe(getsAfterConflict)
    expect(captured.writes).toEqual(['PUT /api/v1/admin/products/7/full'])
  })

  it('applies the freshly fetched version and uses its updated_at for the next save', async () => {
    // First GET: version X. Recovery GET: version Y produced by another admin.
    const { captured } = await reachConflict({ detailResponses: [{ body: editFixture }, { body: otherAdminProduct }] })
    const getsBeforeRecovery = captured.detailGets()

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Загрузить актуальную версию' }))

    // A real second GET happened…
    await waitFor(() => expect(captured.detailGets()).toBe(getsBeforeRecovery + 1))
    // …and its content replaced the draft.
    await waitFor(() => expect(descriptionField().value).toBe('Changed by another administrator'))
    expect(screen.queryByText('Товар изменён другим администратором')).toBeNull()

    // The next save must carry version Y, not the stale X.
    fireEvent.change(descriptionField(), { target: { value: 'Мой новый текст' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await waitFor(() => expect(captured.writes.length).toBe(2))
    const metadata = captured.metadata() as Record<string, unknown>
    expect(metadata.expected_updated_at).toBe(OTHER_VERSION)
    expect(metadata.expected_updated_at).not.toBe(VERSION)
  })

  it('keeps the draft and the conflict when the recovery request fails', async () => {
    const { captured } = await reachConflict({ detailResponses: [{ body: editFixture }, { status: 500 }] })

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Загрузить актуальную версию' }))

    // The recovery really asked the server again…
    await waitFor(() => expect(captured.detailGets()).toBe(2))
    // …and the confirmation stays open with a local error, the draft untouched.
    // The dialog is re-queried: the panel node is replaced on re-render.
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeTruthy())
    expect(descriptionField().value).toBe('My unsaved draft')
    expect(captured.writes).toEqual(['PUT /api/v1/admin/products/7/full'])
  })

  it('keeps the draft when the recovery request fails at the network level', async () => {
    await reachConflict({ detailResponses: [{ body: editFixture }, { status: 0 }] })

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Загрузить актуальную версию' }))

    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert')).toBeTruthy())
    expect(descriptionField().value).toBe('My unsaved draft')
  })

  it('starts exactly one recovery for two rapid confirmations', async () => {
    const { captured } = await reachConflict({ detailResponses: [{ body: editFixture }, { body: otherAdminProduct }] })
    const getsBeforeRecovery = captured.detailGets()

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    const dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: 'Загрузить актуальную версию' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)

    await waitFor(() => expect(descriptionField().value).toBe('Changed by another administrator'))
    expect(captured.detailGets()).toBe(getsBeforeRecovery + 1)
  })

  it('adopts the reloaded version as the clean baseline, and a later edit is dirty again', async () => {
    await reachConflict({ detailResponses: [{ body: editFixture }, { body: otherAdminProduct }] })
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Загрузить актуальную версию' }))
    await waitFor(() => expect(descriptionField().value).toBe('Changed by another administrator'))

    // The reloaded snapshot is the baseline: leaving warns no more.
    fireEvent.click(screen.getByRole('link', { name: 'to list' }))
    expect(await screen.findByText('LIST PAGE')).toBeTruthy()
    expect(screen.queryByText('Покинуть страницу?')).toBeNull()
  })

  it('keeps the draft and offers an explicit reload on 409', async () => {
    const { captured } = setup({ saveStatus: 409 })
    await screen.findByRole('heading', { name: 'Редактирование товара' })

    fireEvent.change(screen.getByLabelText('Полное описание'), { target: { value: 'Мой текст' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))

    expect(await screen.findByText('Товар изменён другим администратором')).toBeTruthy()
    expect((screen.getByLabelText('Полное описание') as HTMLTextAreaElement).value).toBe('Мой текст')
    // One attempt only: no automatic retry.
    expect(captured.writes).toEqual(['PUT /api/v1/admin/products/7/full'])
    expect(screen.getByRole('button', { name: 'Загрузить актуальную версию' })).toBeTruthy()
  })
})

describe('#3 unsaved changes protection', () => {
  it('warns before leaving a create form even when it is empty', async () => {
    setup({ create: true })
    await screen.findByRole('heading', { name: 'Добавление товара' })

    fireEvent.click(screen.getByRole('link', { name: 'to list' }))

    expect(await screen.findByText('Покинуть страницу?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Остаться' }))
    await waitFor(() => expect(screen.queryByText('Покинуть страницу?')).toBeNull())
    expect(screen.queryByText('LIST PAGE')).toBeNull()
  })

  it('leaves the create form when the departure is confirmed', async () => {
    setup({ create: true })
    await screen.findByRole('heading', { name: 'Добавление товара' })

    fireEvent.click(screen.getByRole('link', { name: 'to list' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Покинуть' }))

    expect(await screen.findByText('LIST PAGE')).toBeTruthy()
  })

  it('does not warn for an edit whose draft equals the server baseline', async () => {
    setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })

    fireEvent.click(screen.getByRole('link', { name: 'to list' }))

    expect(await screen.findByText('LIST PAGE')).toBeTruthy()
    expect(screen.queryByText('Покинуть страницу?')).toBeNull()
  })

  it('warns after a real edit and stops warning once the change is reverted', async () => {
    setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })
    const name = screen.getByLabelText(/^Название товара/) as HTMLInputElement
    const original = name.value

    fireEvent.change(name, { target: { value: 'Другой товар' } })
    fireEvent.click(screen.getByRole('link', { name: 'to list' }))
    expect(await screen.findByText('Покинуть страницу?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Остаться' }))
    await waitFor(() => expect(screen.queryByText('Покинуть страницу?')).toBeNull())

    // Reverting the value removes the reason to warn.
    fireEvent.change(screen.getByLabelText(/^Название товара/), { target: { value: original } })
    fireEvent.click(screen.getByRole('link', { name: 'to list' }))

    expect(await screen.findByText('LIST PAGE')).toBeTruthy()
  })

  it('treats a gallery change as unsaved work', async () => {
    setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })

    addFile('new.png')
    fireEvent.click(screen.getByRole('link', { name: 'to list' }))

    expect(await screen.findByText('Покинуть страницу?')).toBeTruthy()
  })

  it('does not warn after a confirmed save', async () => {
    setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })
    fireEvent.change(screen.getByLabelText('Полное описание'), { target: { value: 'Новое описание' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await waitFor(() => expect(
      (screen.getByLabelText('Полное описание') as HTMLTextAreaElement).value,
    ).toBe('Новое описание'))

    fireEvent.click(screen.getByRole('link', { name: 'to list' }))

    expect(await screen.findByText('LIST PAGE')).toBeTruthy()
    expect(screen.queryByText('Покинуть страницу?')).toBeNull()
  })
})

describe('existing form behaviour is preserved', () => {
  it('shows the shared BackButton and no manual SKU field', async () => {
    setup({ create: true })
    expect(await screen.findByRole('heading', { name: 'Добавление товара' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Назад' })).toHaveLength(1)
    expect(screen.queryByLabelText(/SKU/)).toBeNull()
  })

  it('validates required fields before any request', async () => {
    const { captured } = setup({ create: true })
    await screen.findByRole('heading', { name: 'Добавление товара' })

    fireEvent.click(screen.getByRole('button', { name: 'Добавить товар' }))

    expect(await screen.findByText('Введите название товара (минимум 2 символа)')).toBeTruthy()
    expect(captured.writes).toEqual([])
  })

  it('submits a grouped RU price as the canonical decimal', async () => {
    const { captured } = setup({ create: true })
    await screen.findByRole('heading', { name: 'Добавление товара' })
    await fillCreatableProduct()
    fireEvent.change(screen.getByLabelText('Цена, ₽'), { target: { value: '12 345,60' } })

    fireEvent.click(screen.getByRole('button', { name: 'Добавить товар' }))

    await waitFor(() => expect(captured.metadata()).not.toBeNull())
    expect(productOf(captured.metadata()).price).toBe('12345.60')
  })

  it('rejects excess price precision instead of rounding it', async () => {
    const { captured } = setup({ create: true })
    await screen.findByRole('heading', { name: 'Добавление товара' })
    await fillCreatableProduct()
    fireEvent.change(screen.getByLabelText('Цена, ₽'), { target: { value: '100,001' } })

    fireEvent.click(screen.getByRole('button', { name: 'Добавить товар' }))

    expect(await screen.findByText(/не более двух знаков после запятой/i)).toBeTruthy()
    expect(captured.writes).toEqual([])
  })

  it('releases the preview object URL on unmount', async () => {
    setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })
    addFile('preview.png')
    expect(URL.createObjectURL).toHaveBeenCalled()

    cleanup()

    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview')
  })

  it('reports exactly one confirmation for a confirmed save', async () => {
    const success = vi.spyOn(notifications, 'success')
    setup()
    await screen.findByRole('heading', { name: 'Редактирование товара' })
    fireEvent.change(screen.getByLabelText('Полное описание'), { target: { value: 'Новое описание' } })

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))

    await waitFor(() => expect(success).toHaveBeenCalledTimes(1))
    expect(success.mock.calls[0][0]).toBe('notifications.admin.product_saved')
  })
})

describe('StrictMode lifecycle of the product form', () => {
  /** The version another administrator produced, with the description they saved. */
  const OTHER_VERSION = '2026-11-18T09:15:30.654321Z'
  const otherAdminProduct = {
    ...productDetailFixture,
    description: 'Changed by another administrator',
    updated_at: OTHER_VERSION,
  }

  const descriptionField = () => screen.getByLabelText('Полное описание') as HTMLTextAreaElement
  const confirmButton = () => within(screen.getByRole('dialog')).getByRole('button', { name: 'Загрузить актуальную версию' })

  /** Edits the draft and reaches the 409 conflict banner. */
  async function reachConflict(options: SetupOptions = {}) {
    const harness = setup({ saveStatus: 409, ...options })
    await screen.findByRole('heading', { name: 'Редактирование товара' })
    fireEvent.change(descriptionField(), { target: { value: 'My unsaved draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await screen.findByText('Товар изменён другим администратором')
    return harness
  }

  /**
   * Makes the recovery GET hang until the test resolves it.
   *
   * Only the request issued **after** `start()` is intercepted, so the initial
   * mount read still goes through the regular handler.
   */
  function holdRecovery() {
    const original = globalThis.fetch
    let started = false
    let resolveRecovery: ((response: Response) => void) | null = null
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input), 'http://localhost').pathname
      const method = init.method ?? 'GET'
      // Ending the session must really succeed so the generation changes.
      if (path === '/api/v1/auth/logout') return jsonResponse({ detail: 'Logged out' })
      if (started && path === '/api/v1/admin/products/7' && method === 'GET') {
        return new Promise<Response>((resolve) => { resolveRecovery = resolve })
      }
      return (original as typeof fetch)(input, init)
    }))
    return {
      start: () => { started = true },
      settle: async (body: Record<string, unknown>) => {
        await act(async () => { resolveRecovery?.(jsonResponse(body)) })
      },
    }
  }

  it('#A recovery still applies the freshly fetched version under <StrictMode>', async () => {
    // Two real server versions: X on the initial GET, Y on the recovery GET.
    const { captured } = await reachConflict({
      strict: true,
      detailResponses: [{ body: editFixture }, { body: otherAdminProduct }],
    })
    const getsBeforeRecovery = captured.detailGets()

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    fireEvent.click(await confirmButton())

    // A real second GET happens…
    await waitFor(() => expect(captured.detailGets()).toBe(getsBeforeRecovery + 1))
    // …and its body is NOT ignored. With the asymmetric effect this failed: the
    // StrictMode cleanup left `mountedRef.current === false` on a mounted form.
    await waitFor(() => expect(descriptionField().value).toBe('Changed by another administrator'))
    expect(screen.queryByText('Товар изменён другим администратором')).toBeNull()

    // The next save must carry version Y (microseconds preserved), not the stale X.
    fireEvent.change(descriptionField(), { target: { value: 'Мой новый текст' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await waitFor(() => expect(captured.writes.length).toBe(2))
    const metadata = captured.metadata() as Record<string, unknown>
    expect(metadata.expected_updated_at).toBe(OTHER_VERSION)
    expect(metadata.expected_updated_at).not.toBe(VERSION)
  })

  it('#B a response that resolves after unmount is dropped', async () => {
    const { captured } = await reachConflict({ strict: true })
    const recovery = holdRecovery()
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    fireEvent.click(await confirmButton())
    recovery.start()

    // The page is gone before the server answers.
    cleanup()
    await recovery.settle(otherAdminProduct)

    // Nothing thrown, nothing rendered, and no second write was attempted.
    expect(screen.queryByLabelText('Полное описание')).toBeNull()
    expect(captured.writes).toEqual(['PUT /api/v1/admin/products/7/full'])
  })

  it('#C a recovery from an ended session does not modify the draft', async () => {
    const { captured } = await reachConflict({ strict: true })
    const recovery = holdRecovery()
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    fireEvent.click(await confirmButton())
    recovery.start()

    // Ending the session invalidates every captured identity.
    await act(async () => { await useAccountStore.getState().logout() })
    await recovery.settle(otherAdminProduct)

    // The obsolete answer must not replace the draft that is still on screen.
    expect(descriptionField().value).toBe('My unsaved draft')
    expect(captured.writes).toEqual(['PUT /api/v1/admin/products/7/full'])
  })

  it('#D the same flow works without the StrictMode double cycle', async () => {
    const { captured } = await reachConflict({
      detailResponses: [{ body: editFixture }, { body: otherAdminProduct }],
    })
    const getsBeforeRecovery = captured.detailGets()

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить актуальную версию' }))
    fireEvent.click(await confirmButton())

    await waitFor(() => expect(captured.detailGets()).toBe(getsBeforeRecovery + 1))
    await waitFor(() => expect(descriptionField().value).toBe('Changed by another administrator'))
  })
})