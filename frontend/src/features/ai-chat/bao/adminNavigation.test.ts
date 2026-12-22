import { describe, expect, it } from 'vitest'
import { buildAdminNavigationPath, productCardAdminPath } from './adminNavigation'

describe('typed administrative navigation', () => {
  it('builds the filtered admin catalog address for a product card', () => {
    const path = productCardAdminPath({ product_id: 42, sku: 'SSD-990-PRO-1TB', name: 'SSD' })
    const url = new URL(path, 'https://store.test')
    expect(url.pathname).toBe('/admin/products')
    expect(url.searchParams.get('q')).toBe('SSD-990-PRO-1TB')
    expect(url.searchParams.get('product_id')).toBe('42')
    expect(url.searchParams.get('status')).toBe('all')
    expect(url.searchParams.get('page')).toBe('1')
  })

  it('falls back to the product name when the SKU is missing', () => {
    const path = productCardAdminPath({ product_id: 7, sku: null, name: 'Корпус' })
    expect(new URL(path, 'https://store.test').searchParams.get('q')).toBe('Корпус')
  })

  it('keeps both compared periods and the metric for the report page', () => {
    const path = buildAdminNavigationPath('analytics_report', {
      view: 'overview',
      report: 'period_comparison',
      metric: 'revenue',
      date_from: '2026-11-01',
      date_to: '2026-11-30',
      base_from: '2026-10-01',
      base_to: '2026-10-31',
    })
    expect(path).not.toBeNull()
    const url = new URL(path as string, 'https://store.test')
    expect(url.pathname).toBe('/admin/analytics')
    expect(url.searchParams.get('base_from')).toBe('2026-10-01')
    expect(url.searchParams.get('base_to')).toBe('2026-10-31')
    expect(url.searchParams.get('metric')).toBe('revenue')
  })

  it('repeats product ids in their original order', () => {
    const path = buildAdminNavigationPath('analytics_chart', {
      view: 'products',
      product_ids: [42, 7, 15],
      metric: 'sold_units',
      granularity: 'day',
    })
    const url = new URL(path as string, 'https://store.test')
    expect(url.searchParams.getAll('product_ids')).toEqual(['42', '7', '15'])
    expect(url.searchParams.get('granularity')).toBe('day')
  })

  it('refuses unknown destinations, unsupported filters and empty targets', () => {
    expect(buildAdminNavigationPath('admin_unknown', {})).toBeNull()
    expect(buildAdminNavigationPath('products', { q: '990', url: 'https://evil.test' })).toBeNull()
    expect(buildAdminNavigationPath('products', {})).toBeNull()
    expect(buildAdminNavigationPath('user', {})).toBeNull()
    expect(buildAdminNavigationPath('reviews', { url: 'https://evil.test' })).toBeNull()
    expect(buildAdminNavigationPath('analytics_chart', { view: 'products' })).toBeNull()
    expect(buildAdminNavigationPath('analytics_report', { view: 'charts' })).toBeNull()
  })

  it('opens the general review list with the applied filters', () => {
    const path = buildAdminNavigationPath('reviews', { has_reply: false, status: 'all' })
    expect(path).not.toBeNull()
    const url = new URL(path as string, 'https://store.test')
    expect(url.pathname).toBe('/admin/reviews')
    expect(url.searchParams.get('has_reply')).toBe('false')
    expect(url.searchParams.get('status')).toBe('all')
  })

  it('opens a concrete review inside the product editor', () => {
    const path = buildAdminNavigationPath('reviews', { product_id: 42, focus_review_id: 17 })
    expect(path).toBe('/admin/products/42/edit?tab=reviews&focus_review_id=17')
  })

  it('opens one user without putting a contact into the address', () => {
    const path = buildAdminNavigationPath('user', { focus_user_id: 86 })
    expect(path).toBe('/admin/users?focus_user_id=86&page=1')
    expect(path).not.toContain('@')
  })
})
