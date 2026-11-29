import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { render } from '../../test-utils'
import { FavoritesFilterDrawer } from './FavoritesFilterDrawer'
import { DEFAULT_FILTERS, type FilterState } from '../../data/catalogModel'
import type { FilterOptionsOut } from '../../api/generated/model'

afterEach(cleanup)

const options: FilterOptionsOut = {
  categories: [{ id: 1, slug: 'gpu', name: 'Видеокарты', sort_order: 1 }],
  types: [{ id: 2, category_id: 1, slug: 'gaming', name: 'Игровая' }],
  colors: ['Чёрный'],
  manufacturers: [{ id: 3, slug: 'gainward', name: 'Gainward' }],
}

function renderDrawer(props: Partial<Parameters<typeof FavoritesFilterDrawer>[0]> = {}) {
  const onFiltersChange = vi.fn()
  const onApply = vi.fn()
  const onClose = vi.fn()
  render(
    <FavoritesFilterDrawer
      open
      filters={DEFAULT_FILTERS}
      onFiltersChange={onFiltersChange}
      onApply={onApply}
      onClose={onClose}
      options={options}
      {...props}
    />,
  )
  return { onFiltersChange, onApply, onClose }
}

describe('FavoritesFilterDrawer', () => {
  it('renders nothing while closed', () => {
    const { container } = render(
      <FavoritesFilterDrawer open={false} filters={DEFAULT_FILTERS} onFiltersChange={() => {}} onApply={() => {}} onClose={() => {}} options={options} />,
    )
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('shows the sort, category, type, color and manufacturer groups of the favorites', () => {
    renderDrawer()
    const dialog = screen.getByRole('dialog', { name: 'Фильтры' })
    expect(within(dialog).getByText('Сортировка')).toBeTruthy()
    expect(within(dialog).getByRole('checkbox', { name: 'Видеокарты' })).toBeTruthy()
    expect(within(dialog).getByRole('checkbox', { name: 'Gainward' })).toBeTruthy()
    expect(within(dialog).getByRole('checkbox', { name: 'Чёрный' })).toBeTruthy()
    // Detail groups stay disabled until a parent is chosen, like the catalog.
    expect((within(dialog).getByRole('checkbox', { name: 'Игровая' }) as HTMLInputElement).disabled).toBe(true)
  })

  it('keeps its sort radio group separate from the catalog drawer', () => {
    renderDrawer()
    const radio = screen.getByRole('radio', { name: 'Сначала старые' }) as HTMLInputElement
    expect(radio.name).toBe('favorites-sort')
  })

  it('keeps every available category selectable while dependent groups narrow', () => {
    const nested: FilterOptionsOut = {
      categories: [
        { id: 1, slug: 'gpu', name: 'Видеокарты', sort_order: 1 },
        { id: 4, slug: 'cpu', name: 'Процессоры', sort_order: 2 },
      ],
      types: [{ id: 2, category_id: 1, slug: 'gaming', name: 'Игровая' }],
      colors: ['Чёрный'],
      manufacturers: [{ id: 3, slug: 'gainward', name: 'Gainward' }],
    }
    // One category is already chosen: the whole point of the full category pool is
    // that a second favourite category can still be added to the same draft.
    renderDrawer({ options: nested, filters: { ...DEFAULT_FILTERS, categories: ['Видеокарты'] } })
    const dialog = screen.getByRole('dialog', { name: 'Фильтры' })
    const cpu = within(dialog).getByRole('checkbox', { name: 'Процессоры' }) as HTMLInputElement
    expect(cpu.checked).toBe(false)
    expect(cpu.disabled).toBe(false)
    expect((within(dialog).getByRole('checkbox', { name: 'Видеокарты' }) as HTMLInputElement).checked).toBe(true)
  })

  it('resets dependent selections when a parent filter changes', () => {
    const filters: FilterState = { ...DEFAULT_FILTERS, types: ['Игровая'], colors: ['Чёрный'], manufacturers: ['Gainward'] }
    const { onFiltersChange } = renderDrawer({ filters })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Видеокарты' }))
    expect(onFiltersChange).toHaveBeenCalledWith({
      ...filters, categories: ['Видеокарты'], types: [], colors: [], manufacturers: [],
    })
  })

  it('applies and resets through the approved actions', () => {
    const { onApply, onFiltersChange } = renderDrawer({ filters: { ...DEFAULT_FILTERS, colors: ['Чёрный'] } })
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(onApply).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }))
    expect(onFiltersChange).toHaveBeenCalledWith({ ...DEFAULT_FILTERS, categories: [], types: [], colors: [], manufacturers: [] })
  })

  it('closes on Escape and on the close button', () => {
    const { onClose } = renderDrawer()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть фильтры' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('offers a retry instead of hiding a failed metadata request', () => {
    const onRetryOptions = vi.fn()
    renderDrawer({ options: undefined, optionsError: true, onRetryOptions })
    expect(screen.getByRole('alert').textContent).toContain('Фильтры недоступны')
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(onRetryOptions).toHaveBeenCalledTimes(1)
  })
})
