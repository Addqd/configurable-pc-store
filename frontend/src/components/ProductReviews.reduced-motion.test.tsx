import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { render } from '../test-utils'
import { ProductReviews } from './ProductReviews'
import type { Review } from '../data/productDetails'

// `useReducedMotion` caches the media query for the lifetime of the Motion
// module, so this file emulates the preference before the first render and lives
// apart from the regular component tests.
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

afterEach(cleanup)

describe('ProductReviews with prefers-reduced-motion', () => {
  it('reads the reduced-motion preference through Motion', () => {
    render(<ProductReviews rating={5} reviewCount={8} sort="newest" onSortChange={() => {}} onAddReview={() => {}} reviews={Array.from({ length: 8 }, (_, index) => review(index + 1))} />)
    expect(queries.some(query => query.includes('prefers-reduced-motion'))).toBe(true)
  })

  it('reveals the new batch without any vertical travel', () => {
    render(<ProductReviews rating={5} reviewCount={8} sort="newest" onSortChange={() => {}} onAddReview={() => {}} reviews={Array.from({ length: 8 }, (_, index) => review(index + 1))} />)

    const articles = screen.getAllByRole('article')
    expect(articles).toHaveLength(8)
    // No travel anywhere: a reduced-motion user only ever sees the final position.
    expect(articles.every(article => !article.style.transform.includes('translateY'))).toBe(true)
  })
})
