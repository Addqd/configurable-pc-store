import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { render } from '../../test-utils'
import { FavoritesPagination } from './FavoritesPagination'

afterEach(cleanup)

const renderPager = (overrides: Partial<Parameters<typeof FavoritesPagination>[0]> = {}) => {
  const onNavigate = vi.fn()
  render(
    <MemoryRouter>
      <FavoritesPagination
        currentPage={3}
        totalPages={10}
        pages={[1, 2, 3, 4, 5, '…', 10]}
        hrefForPage={(page) => `/account/favorites?page=${page}`}
        onNavigate={onNavigate}
        {...overrides}
      />
    </MemoryRouter>,
  )
  return { onNavigate }
}

describe('FavoritesPagination', () => {
  it('links every page number to the favorites URL of that page', () => {
    renderPager()
    const nav = screen.getByRole('navigation', { name: 'Пагинация' })
    expect(within(nav).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      '/account/favorites?page=1',
      '/account/favorites?page=2',
      '/account/favorites?page=3',
      '/account/favorites?page=4',
      '/account/favorites?page=5',
      '/account/favorites?page=10',
    ])
    expect(within(nav).getAllByText('…')).toHaveLength(1)
  })

  it('marks the current page and keeps the pager accessible', () => {
    renderPager()
    expect(screen.getByRole('link', { name: 'Страница 3' }).getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('link', { name: 'Страница 5' }).getAttribute('aria-current')).toBeNull()
  })

  it('moves to the adjacent page with the arrows', () => {
    const { onNavigate } = renderPager()
    fireEvent.click(screen.getByRole('button', { name: 'Предыдущая страница' }))
    fireEvent.click(screen.getByRole('button', { name: 'Следующая страница' }))
    expect(onNavigate.mock.calls).toEqual([[2], [4]])
  })

  it('disables the arrows at the first and last page', () => {
    renderPager({ currentPage: 1, totalPages: 3, pages: [1, 2, 3] })
    expect((screen.getByRole('button', { name: 'Предыдущая страница' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Следующая страница' }) as HTMLButtonElement).disabled).toBe(false)
    cleanup()
    renderPager({ currentPage: 3, totalPages: 3, pages: [1, 2, 3] })
    expect((screen.getByRole('button', { name: 'Предыдущая страница' }) as HTMLButtonElement).disabled).toBe(false)
    expect((screen.getByRole('button', { name: 'Следующая страница' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('renders nothing for a single page', () => {
    const { container } = render(
      <MemoryRouter>
        <FavoritesPagination currentPage={1} totalPages={1} pages={[1]} hrefForPage={() => '/'} onNavigate={() => {}} />
      </MemoryRouter>,
    )
    expect(container.querySelector('nav')).toBeNull()
  })
})
