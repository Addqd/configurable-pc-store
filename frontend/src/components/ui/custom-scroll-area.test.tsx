import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { CustomScrollArea, customScrollbarClass } from './custom-scroll-area'

afterEach(cleanup)

describe('CustomScrollArea', () => {
  it('is a plain scroll container for any content', () => {
    render(
      <CustomScrollArea>
        <nav>
          <a href="/one">Один</a>
          <a href="/two">Два</a>
        </nav>
      </CustomScrollArea>,
    )

    const area = screen.getByText('Один').parentElement?.parentElement
    expect(area?.tagName).toBe('DIV')
    expect(screen.getByText('Два')).toBeTruthy()
    // No dropdown knowledge: the children are rendered untouched.
    expect(area?.querySelector('nav')).toBeTruthy()
  })

  it('scrolls only on overflow and uses the approved scrollbar', () => {
    render(<CustomScrollArea><p>Содержимое</p></CustomScrollArea>)
    const area = screen.getByText('Содержимое').parentElement as HTMLElement

    // `auto`, not `scroll`: a list that fits must not show a scrollbar at all.
    expect(area.className).toContain('overflow-y-auto')
    expect(area.className).toContain('overscroll-contain')
    expect(area.className).toContain(customScrollbarClass)
    expect(customScrollbarClass).toContain('[&::-webkit-scrollbar]:w-2')
    expect(customScrollbarClass).toContain('[&::-webkit-scrollbar-thumb]:rounded-full')
    expect(customScrollbarClass).toContain('[&::-webkit-scrollbar-thumb]:bg-border-hover')
    expect(customScrollbarClass).toContain('[&::-webkit-scrollbar-track]:bg-surface-2')
  })

  it('takes an optional maximum height and no height otherwise', () => {
    const { container, unmount } = render(
      <CustomScrollArea maxHeight={280}><p>Список</p></CustomScrollArea>,
    )
    expect((container.firstElementChild as HTMLElement).style.maxHeight).toBe('280px')
    unmount()

    const plain = render(<CustomScrollArea><p>Список</p></CustomScrollArea>)
    expect((plain.container.firstElementChild as HTMLElement).getAttribute('style')).toBeNull()
  })

  it('passes semantic attributes through, so it can be a listbox or a region', () => {
    render(
      <CustomScrollArea id="probe-list" role="listbox" aria-label="Варианты" tabIndex={-1}>
        <div role="option" aria-selected="false">Первый</div>
      </CustomScrollArea>,
    )

    const listbox = screen.getByRole('listbox', { name: 'Варианты' })
    expect(listbox.id).toBe('probe-list')
    expect(listbox.getAttribute('tabindex')).toBe('-1')
    expect(screen.getByRole('option').textContent).toBe('Первый')
  })

  it('keeps extra classes without dropping its own contract', () => {
    render(<CustomScrollArea className="p-1.5"><p>Список</p></CustomScrollArea>)
    const area = screen.getByText('Список').parentElement as HTMLElement
    expect(area.className).toContain('p-1.5')
    expect(area.className).toContain('overflow-y-auto')
  })
})
