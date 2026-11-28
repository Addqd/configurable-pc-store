import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { render } from '../test-utils'
import { ProductReviews } from './ProductReviews'
import type { Review } from '../data/productDetails'

const review = (id: number, author = `Клиент ${id}`): Review => ({
  id, author, authorId: String(id), date: '2026-10-01T10:00:00Z', rating: 5, text: `Текст ${id}`,
})
const reviewList = (count: number) => Array.from({ length: count }, (_, index) => review(index + 1))

const base = {
  rating: 4.5,
  reviewCount: 12,
  sort: 'newest' as const,
  onSortChange: () => {},
  onAddReview: () => {},
}

afterEach(cleanup)

describe('ProductReviews reveal control', () => {
  it('shows the fade and the full-width control while more reviews exist', () => {
    render(<ProductReviews {...base} reviews={reviewList(5)} hasMore onShowMore={() => {}} />)

    const button = screen.getByRole('button', { name: 'Смотреть ещё (+10)' })
    expect(button.className).toContain('w-full')
    // The fade is decorative: it can never intercept a click or hide text.
    const fade = button.parentElement?.querySelector('[aria-hidden="true"]') as HTMLElement
    expect(fade.className).toContain('pointer-events-none')
    expect(fade.className).toContain('bg-gradient-to-t')
  })

  it('removes the fade and the control once everything is revealed', () => {
    render(<ProductReviews {...base} reviews={reviewList(12)} hasMore={false} onShowMore={() => {}} />)

    expect(screen.queryByRole('button', { name: /Смотреть ещё/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Оставить отзыв' }).closest('section')?.querySelector('[aria-hidden="true"].bg-gradient-to-t')).toBeNull()
    expect(screen.getAllByRole('article')).toHaveLength(12)
  })

  it('disables the control while the batch is being fetched', () => {
    render(<ProductReviews {...base} reviews={reviewList(5)} hasMore loadingMore onShowMore={() => {}} />)

    const button = screen.getByRole('button', { name: 'Смотреть ещё (+10)' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
  })

  it('offers a retry after a failed batch and keeps the revealed reviews', () => {
    const onShowMore = vi.fn()
    render(<ProductReviews {...base} reviews={reviewList(5)} hasMore moreError onShowMore={onShowMore} />)

    expect(screen.getAllByRole('article')).toHaveLength(5)
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Не удалось загрузить')
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(onShowMore).toHaveBeenCalledTimes(1)
  })

  it('renders the newly revealed reviews immediately in their final position', () => {
    const { rerender } = render(<ProductReviews {...base} reviews={reviewList(5)} hasMore onShowMore={() => {}} />)
    rerender(<ProductReviews {...base} reviews={reviewList(8)} hasMore={false} onShowMore={() => {}} />)

    const articles = screen.getAllByRole('article')
    expect(articles).toHaveLength(8)
    // No entrance animation at all: no Motion attributes and no inline motion styles.
    expect(articles.every(article => article.getAttribute('style') === null)).toBe(true)
    expect(articles.every(article => article.getAttribute('data-projection-id') === null)).toBe(true)
    expect(articles[7].textContent).toContain('Клиент 8')
    // The list itself is a plain container, not an animated wrapper.
    expect(articles[0].parentElement?.getAttribute('style')).toBeNull()
  })

  it('shows and hides the control without an animated wrapper', () => {
    const { rerender } = render(<ProductReviews {...base} reviews={reviewList(5)} hasMore onShowMore={() => {}} />)

    const button = screen.getByRole('button', { name: 'Смотреть ещё (+10)' })
    const wrapper = button.parentElement as HTMLElement
    expect(wrapper.tagName).toBe('DIV')
    expect(wrapper.getAttribute('style')).toBeNull()

    rerender(<ProductReviews {...base} reviews={reviewList(15)} hasMore={false} onShowMore={() => {}} />)
    expect(screen.queryByRole('button', { name: /Смотреть ещё/ })).toBeNull()
  })

  it('keeps the existing empty and error statements apart', () => {
    const { rerender } = render(<ProductReviews {...base} reviews={[]} />)
    expect(screen.getByText('Отзывов пока нет. Вы можете оставить первый.')).toBeTruthy()

    rerender(<ProductReviews {...base} reviews={[]} error onRetry={() => {}} />)
    // A failed request never claims the product has no reviews.
    expect(screen.queryByText('Отзывов пока нет. Вы можете оставить первый.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeTruthy()
  })
})
