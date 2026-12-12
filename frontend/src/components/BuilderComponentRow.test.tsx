import { StrictMode } from 'react'
import { getProductsForCategory } from '../test-api'
import { render } from '../test-utils'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { mockCatalogFetch } from '../test-api'
import { BuilderComponentRow } from './BuilderComponentRow'
import { useBuilderStore, emptyBuilderSelections } from '../stores/builderStore'

beforeEach(() => { useBuilderStore.setState({ selections: emptyBuilderSelections() }); mockCatalogFetch() })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const cpuNamed = (name: string) => {
  const product = getProductsForCategory('cpu').find((item) => item.name === name)
  if (!product) throw new Error(`no cpu fixture named ${name}`)
  return product
}

/**
 * Holds every product-detail response until the test releases its slug.
 *
 * The list request keeps answering immediately, so a test can enter the exact state
 * "the user already picked, the answer is still in flight" without timers. Releasing
 * runs inside `act`, so the late continuation is flushed deterministically.
 */
function gateProductDetailRequests() {
  const baseFetch = mockCatalogFetch()
  const releases = new Map<string, () => void>()
  const waits = new Map<string, Promise<void>>()
  const detailSlug = (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), 'http://localhost')
    const slug = pathname.match(/^\/api\/v1\/products\/([^/]+)$/)?.[1]
    return slug && slug !== 'filters' ? slug : null
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const slug = detailSlug(input)
    if (slug) {
      const wait = waits.get(slug) ?? new Promise<void>((resolve) => { releases.set(slug, resolve) })
      waits.set(slug, wait)
      await wait
    }
    return baseFetch(input)
  }))
  return {
    release: async (slug: string) => { await act(async () => { releases.get(slug)?.() }) },
  }
}

/** Opens the CPU selector and returns the row button of one product. */
async function chooseButton(name: string) {
  const button = (await screen.findByText(name)).closest('button')
  if (!(button instanceof HTMLButtonElement)) throw new Error(`no row button for ${name}`)
  return button
}

describe('BuilderComponentRow', () => {
  it('loads products from the server and selects and removes a product', async () => {
    render(<BuilderComponentRow category="cpu" />)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать Процессор' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    const choose = (await screen.findByText('AMD Ryzen 7 7800X3D')).closest('button')
    expect(choose).not.toBeNull()
    fireEvent.click(choose!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useBuilderStore.getState().selections.cpu?.name).toBe('AMD Ryzen 7 7800X3D')
    fireEvent.click(screen.getByRole('button', { name: 'Удалить Процессор' }))
    expect(useBuilderStore.getState().selections.cpu).toBeNull()
  })

  it('does not claim compatibility based on local product text', () => {
    const cpu = getProductsForCategory('cpu').find((p) => p.name.includes('7800X3D'))!
    const incompatibleMobo = getProductsForCategory('mobo').find((p) => p.name.includes('Z790 AORUS'))!
    const selections = emptyBuilderSelections()
    selections.cpu = cpu
    selections.mobo = incompatibleMobo
    useBuilderStore.setState({ selections })
    render(<BuilderComponentRow category="cpu" />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('closes an empty-slot selector without losing state', async () => {
    render(<BuilderComponentRow category="cpu" />)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать Процессор' }))
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    // The approved exit animation keeps the selector mounted until it has faded out.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useBuilderStore.getState().selections.cpu).toBeNull()
  })

  /**
   * Regression: the selector's effect used to be cleanup-only, so React development
   * StrictMode's extra setup → cleanup → setup cycle left `openRef` on `false` forever
   * and every successful detail response was discarded.
   */
  it('selects a CPU when the row is rendered under StrictMode', async () => {
    render(<StrictMode><BuilderComponentRow category="cpu" /></StrictMode>)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать Процессор' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(await chooseButton('AMD Ryzen 7 7800X3D'))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useBuilderStore.getState().selections.cpu?.name).toBe('AMD Ryzen 7 7800X3D')
    // The slot shows the selection instead of the empty-slot action.
    expect(screen.getByText('AMD Ryzen 7 7800X3D')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Выбрать Процессор' })).toBeNull()
  })

  it('replaces an already selected CPU under StrictMode', async () => {
    render(<StrictMode><BuilderComponentRow category="cpu" /></StrictMode>)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать Процессор' }))
    fireEvent.click(await chooseButton('AMD Ryzen 7 7800X3D'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useBuilderStore.getState().selections.cpu?.name).toBe('AMD Ryzen 7 7800X3D')

    fireEvent.click(screen.getByRole('button', { name: 'Заменить Процессор' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(await chooseButton('Intel Core i7-14700KF'))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useBuilderStore.getState().selections.cpu?.name).toBe('Intel Core i7-14700KF')
    expect(screen.getByText('Intel Core i7-14700KF')).toBeTruthy()
    expect(screen.queryByText('AMD Ryzen 7 7800X3D')).toBeNull()
  })

  it('drops a detail response that arrives after the selector was closed', async () => {
    const gate = gateProductDetailRequests()
    const cpu = cpuNamed('AMD Ryzen 7 7800X3D')
    render(<StrictMode><BuilderComponentRow category="cpu" /></StrictMode>)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать Процессор' }))
    const choose = await chooseButton(cpu.name)
    fireEvent.click(choose)
    // The request is in flight, exactly like a slow detail endpoint.
    expect(choose.disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    // The approved exit animation keeps the selector mounted until it has faded out.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await gate.release(cpu.slug)
    expect(useBuilderStore.getState().selections.cpu).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('drops a detail response that arrives after the row unmounted', async () => {
    const gate = gateProductDetailRequests()
    const cpu = cpuNamed('AMD Ryzen 7 7800X3D')
    const { unmount } = render(<StrictMode><BuilderComponentRow category="cpu" /></StrictMode>)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать Процессор' }))
    const choose = await chooseButton(cpu.name)
    fireEvent.click(choose)
    // The request is in flight when the row goes away.
    expect(choose.disabled).toBe(true)

    unmount()
    await gate.release(cpu.slug)
    expect(useBuilderStore.getState().selections.cpu).toBeNull()
  })

  it('applies only the latest of two overlapping selections', async () => {
    const gate = gateProductDetailRequests()
    const first = cpuNamed('AMD Ryzen 7 7800X3D')
    const second = cpuNamed('Intel Core i7-14700KF')
    render(<StrictMode><BuilderComponentRow category="cpu" /></StrictMode>)
    fireEvent.click(screen.getByRole('button', { name: 'Выбрать Процессор' }))
    fireEvent.click(await chooseButton(first.name))
    fireEvent.click(await chooseButton(second.name))

    // The older answer arrives first and must be dropped.
    await gate.release(first.slug)
    expect(useBuilderStore.getState().selections.cpu).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()

    // Only the answer for the newest choice is applied.
    await gate.release(second.slug)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useBuilderStore.getState().selections.cpu?.name).toBe(second.name)
  })
})
