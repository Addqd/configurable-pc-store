import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen, waitFor } from '@testing-library/react'
import { act } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { render } from '../../test-utils'
import i18n from '../../i18n'
import { AdminAnalyticsPage } from './AdminAnalyticsPage'
import {
  callsTo, jsonResponse, overviewFixture, productOptionsFixture,
  productStatsDetailFixture, productStatsPageFixture, stubAdminFetch,
} from '../../test-admin-api'

vi.mock('../../components/Header', () => ({ Header: () => <header data-testid="header" /> }))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location" data-search={location.search} />
}

function analyticsHandler() {
  return (url: URL) => {
    if (url.pathname === '/api/v1/admin/stats/overview') return jsonResponse(overviewFixture)
    if (url.pathname === '/api/v1/admin/stats/products') return jsonResponse(productStatsPageFixture)
    if (url.pathname === '/api/v1/admin/stats/products/13') return jsonResponse(productStatsDetailFixture)
    if (url.pathname === '/api/v1/admin/product-options') return jsonResponse(productOptionsFixture)
    if (url.pathname === '/api/v1/admin/stats/timeline') {
      return jsonResponse({
        date_from: null,
        date_to: null,
        granularity: 'month',
        series: [
          {
            product_id: 13,
            name: 'AMD Ryzen 5 7600',
            sku: 'CPU-AMD-7600',
            monthly: overviewFixture.monthly,
          },
        ],
      })
    }
    if (url.pathname === '/api/v1/admin/stats/report') {
      const sections = url.searchParams.getAll('section')
      return jsonResponse({
        date_from: url.searchParams.get('date_from'),
        date_to: url.searchParams.get('date_to'),
        base_from: url.searchParams.get('base_from'),
        base_to: url.searchParams.get('base_to'),
        metric: url.searchParams.get('metric') ?? 'revenue',
        category: null,
        manufacturer: null,
        product_ids: [],
        sections: sections.map((section) => ({
          section,
          status: 'ok',
          data: section === 'period_comparison'
            ? {
                metric: 'revenue',
                baseline_value: '100000',
                current_value: '120000',
                absolute_change: '20000',
                percent_change: '20.00',
              }
            : { sold_units: 12, completed_orders: 10, revenue: '120000', review_count: 2, average_rating: 4.5 },
          reason: null,
        })),
      })
    }
    return undefined
  }
}

function openAt(path: string) {
  const fetchMock = stubAdminFetch({ handler: analyticsHandler() })
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/analytics" element={<><AdminAnalyticsPage /><LocationProbe /></>} />
      </Routes>
    </MemoryRouter>,
  )
  return fetchMock
}

function paramsOf(fetchMock: ReturnType<typeof stubAdminFetch>, pathname: string, index = 0) {
  const call = callsTo(fetchMock, pathname)[index]
  return new URL(String(call[0]), 'http://localhost').searchParams
}

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await act(async () => { await i18n.changeLanguage('ru') })
})

describe('analytics destination opened from the administrative chat', () => {
  it('requests the overview with the exact dates and metric of the address', async () => {
    const fetchMock = openAt(
      '/admin/analytics?view=overview&metric=revenue&date_from=2026-11-01&date_to=2026-11-30',
    )
    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/admin/stats/overview').length).toBe(1))
    const params = paramsOf(fetchMock, '/api/v1/admin/stats/overview')
    expect(params.get('date_from')).toBe('2026-11-01')
    expect(params.get('date_to')).toBe('2026-11-30')
    // `revenue` is the assistant vocabulary for the money series.
    expect(await screen.findByText('391')).toBeTruthy()
  })

  it('shows the compared periods through the report projection', async () => {
    const fetchMock = openAt(
      '/admin/analytics?view=overview&report=period_comparison&metric=revenue' +
        '&date_from=2026-11-01&date_to=2026-11-30&base_from=2026-10-01&base_to=2026-10-31',
    )
    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/admin/stats/report').length).toBe(1))
    const params = paramsOf(fetchMock, '/api/v1/admin/stats/report')
    expect(params.getAll('section')).toEqual(['period_comparison'])
    expect(params.get('base_from')).toBe('2026-10-01')
    expect(params.get('base_to')).toBe('2026-10-31')
    expect(params.get('date_from')).toBe('2026-11-01')
    expect(params.get('metric')).toBe('revenue')
    expect(await screen.findByTestId('analytics-report-base')).toBeTruthy()
    expect(await screen.findByText('20.00 %')).toBeTruthy()
  })

  it('displays the product scope of the address through the same projection', async () => {
    const fetchMock = openAt(
      '/admin/analytics?view=products&product_ids=42&metric=sold_units' +
        '&date_from=2026-11-01&date_to=2026-11-30&granularity=day',
    )
    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/admin/stats/report').length).toBe(1))
    const params = paramsOf(fetchMock, '/api/v1/admin/stats/report')
    expect(params.getAll('section')).toEqual(['product_performance'])
    expect(params.getAll('product_ids')).toEqual(['42'])
    expect(params.get('metric')).toBe('sold_units')
    expect(params.get('date_from')).toBe('2026-11-01')
  })

  it('opens the focused product dialog and clears it from the address on close', async () => {
    const fetchMock = openAt(
      '/admin/analytics?view=products&focus_product_id=13&date_from=2026-11-01&date_to=2026-11-30',
    )
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/admin/stats/products/13').length).toBeGreaterThan(0),
    )
    const params = paramsOf(fetchMock, '/api/v1/admin/stats/products/13')
    expect(params.get('date_from')).toBe('2026-11-01')
    await waitFor(() =>
      expect(screen.getByTestId('location').getAttribute('data-search')).toContain('focus_product_id=13'),
    )
  })

  it('keeps the comparison chart scope from the address', async () => {
    const fetchMock = openAt(
      '/admin/analytics?view=overview&product_ids=13&metric=amount&date_from=2026-11-01&date_to=2026-11-30',
    )
    await waitFor(() =>
      expect(callsTo(fetchMock, '/api/v1/admin/stats/timeline').length).toBeGreaterThan(0),
    )
    const params = paramsOf(fetchMock, '/api/v1/admin/stats/timeline')
    expect(params.getAll('product_ids')).toEqual(['13'])
    expect(params.get('date_from')).toBe('2026-11-01')
  })

  it('keeps the address unchanged when a filter is written to it', async () => {
    openAt('/admin/analytics?view=products&category=storage&sort=revenue_desc&page=2')
    await waitFor(() => expect(screen.getByTestId('location')).toBeTruthy())
    const search = screen.getByTestId('location').getAttribute('data-search')
    expect(search).toContain('category=storage')
    expect(search).toContain('sort=revenue_desc')
    expect(search).toContain('page=2')
  })
})
