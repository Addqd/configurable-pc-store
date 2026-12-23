import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { act } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { render } from '../../test-utils'
import i18n from '../../i18n'
import { AdminReviewsPage } from './AdminReviewsPage'
import {
  adminReviewFixture, callsTo, jsonResponse, reviewFixture, reviewsPageFixture, stubAdminFetch,
} from '../../test-admin-api'

vi.mock('../../components/Header', () => ({ Header: () => <header data-testid="header" /> }))

function reviewsHandler(overrides: { focused?: unknown; items?: unknown[] } = {}) {
  return (url: URL) => {
    if (url.pathname !== '/api/v1/admin/reviews') return undefined
    const reviewId = url.searchParams.get('review_id')
    if (reviewId) {
      const focused = overrides.focused
      return jsonResponse({
        items: focused ? [focused] : [],
        total: focused ? 1 : 0,
        page: 1,
        page_size: 1,
        total_pages: 1,
      })
    }
    return jsonResponse(reviewsPageFixture(overrides.items as never))
  }
}

function renderAt(path: string, overrides: Parameters<typeof reviewsHandler>[0] = {}) {
  const fetchMock = stubAdminFetch({ handler: reviewsHandler(overrides) })
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/reviews" element={<AdminReviewsPage />} />
        <Route path="/admin/products/:productId/edit" element={<p data-testid="product-editor" />} />
      </Routes>
    </MemoryRouter>,
  )
  return fetchMock
}

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await act(async () => { await i18n.changeLanguage('ru') })
})

/** Query parameters the page actually sent to the reviews endpoint. */
function sentParams(fetchMock: ReturnType<typeof stubAdminFetch>, index = 0) {
  const call = callsTo(fetchMock, '/api/v1/admin/reviews')[index]
  return new URL(String(call[0]), 'http://localhost').searchParams
}

describe('general administrative review list', () => {
  it('requests the reviews with the filters taken from the address', async () => {
    const fetchMock = renderAt(
      '/admin/reviews?has_reply=false&status=published&source=user&min_rating=1&max_rating=3&date_from=2026-11-01&date_to=2026-11-30&q=шум&sort=rating_asc&page=2',
    )
    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/admin/reviews').length).toBeGreaterThan(0))
    const params = sentParams(fetchMock)
    expect(params.get('has_reply')).toBe('false')
    expect(params.get('status')).toBe('published')
    expect(params.get('source')).toBe('user')
    expect(params.get('min_rating')).toBe('1')
    expect(params.get('max_rating')).toBe('3')
    expect(params.get('date_from')).toBe('2026-11-01')
    expect(params.get('date_to')).toBe('2026-11-30')
    expect(params.get('q')).toBe('шум')
    expect(params.get('sort')).toBe('rating_asc')
    expect(params.get('page')).toBe('2')
    expect(params.get('review_id')).toBeNull()
  })

  it('ignores a malformed date instead of sending it to the API', async () => {
    const fetchMock = renderAt('/admin/reviews?date_from=2026-13-99&date_to=not-a-date')
    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/admin/reviews').length).toBeGreaterThan(0))
    const params = sentParams(fetchMock)
    expect(params.get('date_from')).toBeNull()
    expect(params.get('date_to')).toBeNull()
  })

  it('shows the reviews of the general list and the filtered empty state', async () => {
    renderAt('/admin/reviews?has_reply=false')
    expect(await screen.findByText(reviewFixture.reviewer_name)).toBeTruthy()
    expect(screen.getByText(adminReviewFixture.reviewer_name)).toBeTruthy()
  })

  it('resolves a concrete review by id even when it is outside the first page', async () => {
    const outside = { ...reviewFixture, id: 404, reviewer_name: 'Клиент вне страницы', body: 'Отзыв из глубины списка' }
    const fetchMock = renderAt('/admin/reviews?focus_review_id=404', { focused: outside })
    await waitFor(() =>
      expect(
        callsTo(fetchMock, '/api/v1/admin/reviews').some(
          (call) =>
            new URL(String(call[0]), 'http://localhost').searchParams.get('review_id') === '404',
        ),
      ).toBe(true),
    )
    // The addressed read reveals the editor for that exact review.
    expect(await screen.findByDisplayValue('Клиент вне страницы')).toBeTruthy()
  })

  it('reports a missing focused review truthfully', async () => {
    renderAt('/admin/reviews?focus_review_id=999', { focused: null })
    expect(await screen.findByText('Отзыв не найден или недоступен')).toBeTruthy()
  })

  it('keeps the selected product filter visible and openable', async () => {
    renderAt('/admin/reviews?product_id=7&has_reply=false')
    expect(await screen.findByTestId('admin-reviews-product-filter')).toBeTruthy()
    expect(screen.getByText('Товар №7')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Открыть товар' }).getAttribute('href')).toBe(
      '/admin/products/7/edit?tab=reviews',
    )
  })
})
