import { afterEach, describe, expect, it } from 'vitest'
import { isPrivateEndpoint } from './privateEndpoints'
import { clearPrivateQueryCache, isPrivateQueryKey, queryClient } from './queryClient'

afterEach(() => queryClient.clear())

describe('admin endpoints are session-scoped', () => {
  it('marks every admin path as private', () => {
    expect(isPrivateEndpoint('/api/v1/admin')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/admin/products')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/admin/users/1')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/admin/stats/overview')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/admin/events')).toBe(true)
  })

  it('keeps public catalog data out of the private set', () => {
    expect(isPrivateEndpoint('/api/v1/products')).toBe(false)
    expect(isPrivateEndpoint('/api/v1/products/filters')).toBe(false)
    expect(isPrivateEndpoint('/api/v1/adminx')).toBe(false)
  })

  it('drops cached admin data when the session changes but keeps public data', () => {
    queryClient.setQueryData(['/api/v1/admin/products', { page: 1 }], { items: ['admin secret'] })
    queryClient.setQueryData(['/api/v1/products', { page: 1 }], { items: ['public'] })
    expect(isPrivateQueryKey(['/api/v1/admin/products'])).toBe(true)
    expect(isPrivateQueryKey(['/api/v1/products'])).toBe(false)

    clearPrivateQueryCache()

    expect(queryClient.getQueryData(['/api/v1/admin/products', { page: 1 }])).toBeUndefined()
    expect(queryClient.getQueryData(['/api/v1/products', { page: 1 }])).toEqual({ items: ['public'] })
  })
})

describe('own reviews are session-scoped', () => {
  it('classifies the nested profile reviews path as private', () => {
    expect(isPrivateEndpoint('/api/v1/profile/reviews')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/profile/reviews/')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/profile')).toBe(true)
    // Neighbouring public paths must stay public.
    expect(isPrivateEndpoint('/api/v1/products/12/reviews')).toBe(false)
    expect(isPrivateEndpoint('/api/v1/profilex/reviews')).toBe(false)
    expect(isPrivateEndpoint('/api/v1/profile/reviews-archive')).toBe(false)
  })

  it('never serves one account\u2019s reviews from another account\u2019s cache entry', () => {
    queryClient.setQueryData(['/api/v1/profile/reviews', { page: 1, page_size: 10 }], { items: ['user a'] })
    queryClient.setQueryData(['/api/v1/profile', undefined], { review_count: 3 })
    queryClient.setQueryData(['/api/v1/products', { page: 1, page_size: 49 }], { items: ['public'] })
    expect(isPrivateQueryKey(['/api/v1/profile/reviews'])).toBe(true)

    clearPrivateQueryCache()

    expect(queryClient.getQueryData(['/api/v1/profile/reviews', { page: 1, page_size: 10 }])).toBeUndefined()
    expect(queryClient.getQueryData(['/api/v1/profile', undefined])).toBeUndefined()
    expect(queryClient.getQueryData(['/api/v1/products', { page: 1, page_size: 49 }])).toEqual({ items: ['public'] })
  })
})

describe('favorites endpoints are session-scoped', () => {
  it('marks both favorites catalog paths as private', () => {
    expect(isPrivateEndpoint('/api/v1/favorites')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/favorites/products')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/favorites/filters')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/favorites/41')).toBe(true)
    expect(isPrivateEndpoint('/api/v1/favorites/41/is_favorited')).toBe(true)
  })

  it('removes another account\u2019s favorites from the cache but keeps the catalog', () => {
    queryClient.setQueryData(['/api/v1/favorites/products', { page: 1, page_size: 49 }], { items: ['user a'] })
    queryClient.setQueryData(['/api/v1/favorites/filters', undefined], { categories: ['user a'] })
    queryClient.setQueryData(['/api/v1/products', { page: 1, page_size: 49 }], { items: ['public'] })
    expect(isPrivateQueryKey(['/api/v1/favorites/products'])).toBe(true)
    expect(isPrivateQueryKey(['/api/v1/favorites/filters'])).toBe(true)

    clearPrivateQueryCache()

    expect(queryClient.getQueryData(['/api/v1/favorites/products', { page: 1, page_size: 49 }])).toBeUndefined()
    expect(queryClient.getQueryData(['/api/v1/favorites/filters', undefined])).toBeUndefined()
    expect(queryClient.getQueryData(['/api/v1/products', { page: 1, page_size: 49 }])).toEqual({ items: ['public'] })
  })
})
