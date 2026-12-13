import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Select, type SelectOption } from './select'

afterEach(cleanup)

const options: readonly SelectOption[] = [
  { value: 'newest', label: 'Сначала новые' },
  { value: 'oldest', label: 'Сначала старые' },
  { value: 'rating', label: 'По рейтингу' },
]

function renderSelect(overrides: Partial<Parameters<typeof Select>[0]> = {}) {
  const onChange = vi.fn()
  const view = render(
    <Select
      value="newest"
      onChange={onChange}
      options={options}
      aria-label="Сортировка"
      {...overrides}
    />,
  )
  return { ...view, onChange }
}

const trigger = () => screen.getByRole('combobox', { name: 'Сортировка' })
const optionOf = (value: string) =>
  screen.getAllByRole('option').find((node) => node.getAttribute('data-value') === value)

describe('Select', () => {
  it('shows the label of the selected value and stays closed by default', () => {
    renderSelect()
    expect(trigger().textContent).toContain('Сначала новые')
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('opens a listbox with every option and marks the selected one', () => {
    renderSelect()
    fireEvent.click(trigger())

    const rendered = screen.getAllByRole('option')
    expect(rendered.map((node) => node.textContent)).toEqual([
      'Сначала новые',
      'Сначала старые',
      'По рейтингу',
    ])
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('listbox')).toBeTruthy()

    // The selected row carries the accent and the checkmark, right-aligned.
    const selected = optionOf('newest')!
    expect(selected.getAttribute('aria-selected')).toBe('true')
    expect(selected.className).toContain('bg-primary-light')
    expect(selected.className).toContain('text-primary')
    expect(selected.lastElementChild?.tagName.toLowerCase()).toBe('svg')
    expect(optionOf('oldest')!.getAttribute('aria-selected')).toBe('false')
    expect(optionOf('oldest')!.querySelector('svg')).toBeNull()
  })

  it('reports the chosen value and closes the list', () => {
    const { onChange } = renderSelect()
    fireEvent.click(trigger())
    fireEvent.click(optionOf('rating')!)

    expect(onChange).toHaveBeenCalledWith('rating')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
  })

  it('does not report a value that is already selected', () => {
    const { onChange } = renderSelect()
    fireEvent.click(trigger())
    fireEvent.click(optionOf('newest')!)

    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('closes on Escape and on a click outside, without reporting a value', () => {
    const { onChange } = renderSelect()

    fireEvent.click(trigger())
    fireEvent.keyDown(trigger(), { key: 'Escape' })
    expect(screen.queryAllByRole('option')).toHaveLength(0)

    fireEvent.click(trigger())
    fireEvent.mouseDown(document.body)
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('selects with the keyboard and keeps focus on the control', () => {
    const { onChange } = renderSelect()
    trigger().focus()

    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    // The active option follows the arrows through the listbox.
    expect(trigger().getAttribute('aria-activedescendant')).toBe(optionOf('newest')!.id)

    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    expect(trigger().getAttribute('aria-activedescendant')).toBe(optionOf('oldest')!.id)

    fireEvent.keyDown(trigger(), { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('oldest')
    expect(document.activeElement).toBe(trigger())
  })

  it('moves to the first and last enabled option with Home and End', () => {
    renderSelect({
      options: [
        { value: 'a', label: 'А', disabled: true },
        { value: 'b', label: 'Б' },
        { value: 'c', label: 'В' },
      ],
      value: 'c',
    })

    trigger().focus()
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    fireEvent.keyDown(trigger(), { key: 'Home' })
    // A disabled option cannot become active.
    expect(trigger().getAttribute('aria-activedescendant')).toBe(optionOf('b')!.id)

    fireEvent.keyDown(trigger(), { key: 'End' })
    expect(trigger().getAttribute('aria-activedescendant')).toBe(optionOf('c')!.id)
  })

  it('ignores a disabled option and never opens a disabled control', () => {
    const { onChange } = renderSelect({
      options: [
        { value: 'a', label: 'А' },
        { value: 'b', label: 'Б', disabled: true },
      ],
      value: 'a',
    })

    fireEvent.click(trigger())
    expect(optionOf('b')!.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(optionOf('b')!)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getAllByRole('option')).toHaveLength(2)

    cleanup()
    renderSelect({ disabled: true })
    expect((trigger() as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(trigger())
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('jumps to the next option that starts with the typed letter', () => {
    renderSelect()
    trigger().focus()
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    fireEvent.keyDown(trigger(), { key: 'п' })
    expect(trigger().getAttribute('aria-activedescendant')).toBe(optionOf('rating')!.id)
  })

  it('renders the list inside the approved custom scroll area', () => {
    renderSelect()
    fireEvent.click(trigger())

    const listbox = screen.getByRole('listbox')
    // Only an overflowing list shows a scrollbar: the area itself grows to its
    // content and scrolls with the browser's own scrollbar, restyled.
    expect(listbox.className).toContain('overflow-y-auto')
    expect(listbox.className).toContain('[&::-webkit-scrollbar]:w-2')
    expect(listbox.className).toContain('[&::-webkit-scrollbar-thumb]:rounded-full')
    expect(listbox.className).toContain('[&::-webkit-scrollbar-thumb]:bg-border-hover')
    expect(listbox.className).toContain('[&::-webkit-scrollbar-track]:bg-surface-2')
    expect(listbox.getAttribute('style')).toContain('max-height')
  })
})
