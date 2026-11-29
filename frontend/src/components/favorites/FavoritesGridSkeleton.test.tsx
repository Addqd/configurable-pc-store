import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { render } from '../../test-utils'
import { FavoritesGridSkeleton } from './FavoritesGridSkeleton'

afterEach(cleanup)

describe('FavoritesGridSkeleton', () => {
  it('renders one full favourites page of 49 card placeholders', () => {
    const { container } = render(<FavoritesGridSkeleton />)
    const cards = container.querySelectorAll('[data-testid="favorites-grid-skeleton"] > div')
    expect(cards).toHaveLength(49)
    // Every track holds one placeholder card with a cover and a text block.
    cards.forEach(card => expect(card.querySelectorAll(':scope > div > div').length).toBeGreaterThan(0))
  })

  it('keeps the loaded grid tracks so the swap does not shift the layout', () => {
    const { container } = render(<FavoritesGridSkeleton count={1} />)
    const wrapper = container.querySelector('[data-testid="favorites-grid-skeleton"] > div')
    expect(wrapper?.className).toContain('w-[calc((100%-0.75rem)/2)]')
    expect(wrapper?.className).toContain('xl:w-[calc((100%-4.5rem)/7)]')
  })

  it('announces the wait once for assistive technology', () => {
    render(<FavoritesGridSkeleton count={2} />)
    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.getByText('Загрузка...')).toBeTruthy()
  })
})
