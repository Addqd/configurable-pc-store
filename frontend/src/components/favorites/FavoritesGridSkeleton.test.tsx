import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { render } from '../../test-utils'
import { FavoritesGridSkeleton } from './FavoritesGridSkeleton'
import { PAGE_SIZE } from '../../data/catalogModel'
import { CATALOG_CARD_XL } from '../catalogCardGeometry'

afterEach(cleanup)

describe('FavoritesGridSkeleton', () => {
  it('renders one full favourites page of PAGE_SIZE card placeholders', () => {
    const { container } = render(<FavoritesGridSkeleton />)
    const cards = container.querySelectorAll('[data-testid="favorites-grid-skeleton"] > div')
    // Six columns × five full rows, the same page the request asks for.
    expect(PAGE_SIZE).toBe(30)
    expect(cards).toHaveLength(30)
    // Every track holds one placeholder card with a cover and a text block.
    cards.forEach(card => expect(card.querySelectorAll(':scope > div > div').length).toBeGreaterThan(0))
  })

  it('keeps the loaded grid tracks so the swap does not shift the layout', () => {
    const { container } = render(<FavoritesGridSkeleton count={1} />)
    const wrapper = container.querySelector('[data-testid="favorites-grid-skeleton"] > div')
    expect(wrapper?.className).toContain('w-[calc((100%-0.75rem)/2)]')
    expect(wrapper?.className).toContain('sm:w-[calc((100%-1.5rem)/3)]')
    expect(wrapper?.className).toContain('md:w-[calc((100%-2.25rem)/4)]')
    expect(wrapper?.className).toContain('lg:w-[calc((100%-3rem)/5)]')
    // Six columns at xl, exactly like the loaded favourites grid.
    expect(wrapper?.className).toContain('xl:w-[calc((100%-3.75rem)/6)]')
    expect(wrapper?.className).not.toContain('xl:w-[calc((100%-4.5rem)/7)]')
  })

  it('reproduces the loaded card internals, including the catalog XL geometry', () => {
    const { container } = render(<FavoritesGridSkeleton count={1} />)
    const card = container.querySelector('[data-testid="favorites-grid-skeleton"] > div > div') as HTMLElement
    const content = card.children[1] as HTMLElement
    const classesOf = (node: Element | null) => (node?.getAttribute('class') ?? '').split(/\s+/)

    // The same 4:3 media slot every loaded card reserves.
    expect(classesOf(card.children[0])).toContain('aspect-[4/3]')
    expect(classesOf(content)).toContain('p-2.5')
    expect(classesOf(content)).toContain(CATALOG_CARD_XL.padding)
    const reserved = content.children[1] as HTMLElement
    expect(classesOf(reserved)).toContain(CATALOG_CARD_XL.reservedBlock)
    const action = content.children[content.children.length - 1] as HTMLElement
    expect(classesOf(action)).toContain(CATALOG_CARD_XL.cartButton)
  })

  it('announces the wait once for assistive technology', () => {
    render(<FavoritesGridSkeleton count={2} />)
    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.getByText('Загрузка...')).toBeTruthy()
  })
})
