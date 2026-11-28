import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { render } from '../test-utils'
import { ProductReviews } from './ProductReviews'
import type { Review } from '../data/productDetails'

// The reviews section has no entrance animation, so a reduced-motion preference
// must change nothing at all. This file emulates the preference before the first
// render and lives apart from the regular component tests, because media queries
// are cached for the lifetime of the module that reads them.
const queries: string[] = []
const originalMatchMedia = window.matchMedia ? window.matchMedia.bind(window) : undefined
window.matchMedia = ((query: string) => {
  queries.push(query)
  if (query.includes('prefers-reduced-motion')) {
    return {
      matches: true,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList
  }
  return originalMatchMedia ? originalMatchMedia(query) : ({ matches: false, media: query } as MediaQueryList)
}) as typeof window.matchMedia

const review = (id: number): Review => ({
  id, author: `Клиент ${id}`, authorId: String(id), date: '2026-10-01T10:00:00Z', rating: 5, text: `Текст ${id}`,
})
const reviews = (count: number) => Array.from({ length: count }, (_, index) => review(index + 1))

afterEach(cleanup)

describe('ProductReviews with prefers-reduced-motion', () => {
  it('has no motion left to reduce, so it never consults the preference', () => {
    render(<ProductReviews rating={5} reviewCount={8} sort="newest" onSortChange={() => {}} onAddReview={() => {}} reviews={reviews(8)} />)
    expect(queries.some(query => query.includes('prefers-reduced-motion'))).toBe(false)
  })

  it('reveals the whole list in its final position', () => {
    render(<ProductReviews rating={5} reviewCount={8} sort="newest" onSortChange={() => {}} onAddReview={() => {}} reviews={reviews(8)} hasMore onShowMore={() => {}} />)

    const articles = screen.getAllByRole('article')
    expect(articles).toHaveLength(8)
    // No travel anywhere: every review is painted once, in place.
    expect(articles.every(article => article.getAttribute('style') === null)).toBe(true)
  })
})
