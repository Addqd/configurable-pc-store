import { describe, expect, it } from 'vitest'
import { BUILD_COVER_FALLBACK, applyBuildCoverFallback, buildCoverUrl } from './buildCover'
import { cartItems } from '../api/cartAdapter'
import type { CartOut } from '../api/generated/model'

const buildLine = (snapshot: Record<string, unknown>) =>
  ({
    id: 1,
    kind: 'custom_build',
    product: null,
    unit_price: '100000.00',
    quantity: 1,
    build_snapshot: snapshot,
    is_available: true,
  }) as unknown as NonNullable<CartOut['items']>[number]

describe('shared customer build cover rule', () => {
  it('uses the real case photograph when the server provides one', () => {
    expect(buildCoverUrl('/media/cases/case-1.png')).toBe('/media/cases/case-1.png')
  })

  it('falls back to the approved constructor.png for missing or placeholder URLs', () => {
    expect(BUILD_COVER_FALLBACK).toBeTruthy()
    expect(buildCoverUrl(null)).toBe(BUILD_COVER_FALLBACK)
    expect(buildCoverUrl(undefined)).toBe(BUILD_COVER_FALLBACK)
    expect(buildCoverUrl('')).toBe(BUILD_COVER_FALLBACK)
    expect(buildCoverUrl('  ')).toBe(BUILD_COVER_FALLBACK)
    expect(buildCoverUrl('/api/v1/assets/product-placeholder.jpg')).toBe(BUILD_COVER_FALLBACK)
  })

  it('replaces a broken case photograph with the fallback on image error', () => {
    const img = { src: 'https://example.invalid/broken.png' } as unknown as HTMLImageElement
    applyBuildCoverFallback(img)
    expect(img.src).toBe(BUILD_COVER_FALLBACK)
  })
})

describe('custom build cart cover', () => {
  it('shows the captured case photograph from the snapshot', () => {
    const [item] = cartItems({
      items: [buildLine({ name: 'Моя сборка', cover_image_url: '/media/case.png', components: [] })],
    } as unknown as CartOut)
    expect(item?.image).toBe('/media/case.png')
  })

  it('shows constructor.png when the snapshot has no usable case photograph', () => {
    const [item] = cartItems({
      items: [buildLine({ name: 'Моя сборка', cover_image_url: null, components: [] })],
    } as unknown as CartOut)
    expect(item?.image).toBe(BUILD_COVER_FALLBACK)
  })
})
