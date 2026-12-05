import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ProductGallery } from './ProductGallery'
import placeholder from '../assets/placeholder.jpg'
import type { EnrichedProduct, GalleryImage } from '../data/productDetails'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const product = (gallery: GalleryImage[]): EnrichedProduct => ({
  id: 1, name: 'Видеокарта X', category: 'Видеокарты', type: 'Дискретные',
  rating: 0, reviewCount: 0, addedAt: '2026-01-01', manufacturer: 'MSI', specs: [], shortSpecs: [],
  price: 100, image: placeholder, slug: 'gpu-x', article: 'SKU-1', description: 'Описание',
  detailedSpecs: [], reviews: [], gallery,
})

const mainImage = () => screen.getAllByRole('img')[0] as HTMLImageElement
const viewport = () => mainImage().parentElement as HTMLElement

describe('ProductGallery', () => {
  it('shows the existing placeholder when a product has no images', () => {
    render(<ProductGallery product={product([])} />)
    const main = mainImage()
    expect(main.getAttribute('src')).toBe(placeholder)
    expect(main.getAttribute('alt')).toBe('Видеокарта X')
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })

  it('shows a single image as the cover with its server alt text', () => {
    render(<ProductGallery product={product([{ url: '/images/cover.jpg', alt: 'MSI RTX 4070' }])} />)
    expect(mainImage().getAttribute('src')).toBe('/images/cover.jpg')
    expect(mainImage().getAttribute('alt')).toBe('MSI RTX 4070')
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })

  it('uses the first image as the cover and navigates the ordered gallery', () => {
    render(<ProductGallery product={product([
      { url: '/images/1.jpg', alt: 'Вид спереди' },
      { url: '/images/2.jpg', alt: 'Вид сзади' },
      { url: '/images/3.jpg', alt: 'Разъёмы' },
    ])} />)
    expect(mainImage().getAttribute('src')).toBe('/images/1.jpg')
    expect(mainImage().getAttribute('alt')).toBe('Вид спереди')
    const thumbs = screen.getAllByRole('button')
    expect(thumbs).toHaveLength(3)
    expect(thumbs[0].getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(thumbs[1])
    expect(mainImage().getAttribute('src')).toBe('/images/2.jpg')
    expect(mainImage().getAttribute('alt')).toBe('Вид сзади')
    expect(thumbs[1].getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(thumbs[2])
    expect(mainImage().getAttribute('src')).toBe('/images/3.jpg')
  })

  it('falls back to the placeholder for a broken image url without crashing', () => {
    render(<ProductGallery product={product([{ url: '/images/broken.jpg', alt: 'Битое изображение' }])} />)
    const main = mainImage()
    expect(main.getAttribute('src')).toBe('/images/broken.jpg')
    fireEvent.error(main)
    expect(main.getAttribute('src')).toBe(placeholder)
    expect(main.getAttribute('alt')).toBe('Битое изображение')
  })

  it('covers the main picture with a placeholder until it paints', () => {
    render(<ProductGallery product={product([{ url: '/images/1.jpg', alt: 'Вид' }])} />)
    const main = mainImage()
    const frame = main.parentElement as HTMLElement
    expect(frame.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1)

    fireEvent.load(main)

    expect(frame.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0)
  })

  it('removes the placeholder after a failed picture request', () => {
    render(<ProductGallery product={product([{ url: '/images/broken.jpg', alt: 'Битое изображение' }])} />)
    const main = mainImage()
    const frame = main.parentElement as HTMLElement
    expect(frame.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(1)

    fireEvent.error(main)

    expect(frame.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0)
  })

  it('shows no placeholder for an image that is already complete in the cache', () => {
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(800)

    const { container } = render(<ProductGallery product={product([{ url: '/images/cached.jpg', alt: 'Из кеша' }])} />)

    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0)
  })
})

/** The picture viewport in document coordinates: 400×400 starting at (100, 50). */
const BOX = { left: 100, top: 50, width: 400, height: 400 }

/** jsdom has no `matchMedia`, so the pointer capability is stated explicitly. */
function stubPointerCapability(fine: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: fine && query === '(hover: hover) and (pointer: fine)',
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }))
}

/** jsdom lays nothing out, so the untransformed viewport reports a known box. */
function stubViewportBox() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const isViewport = this.tagName === 'DIV' && (this as HTMLElement).className.includes('overflow-hidden')
    const width = isViewport ? BOX.width : 0
    const height = isViewport ? BOX.height : 0
    const left = isViewport ? BOX.left : 0
    const top = isViewport ? BOX.top : 0
    return {
      x: left, y: top, left, top, width, height,
      right: left + width, bottom: top + height, toJSON: () => ({}),
    } as DOMRect
  })
}

const gallery = [{ url: '/images/1.jpg', alt: 'Вид спереди' }, { url: '/images/2.jpg', alt: 'Вид сзади' }]

/** Enters the viewport the way React derives `pointerenter` from a native `pointerover`. */
const hover = (clientX: number, clientY: number) => {
  fireEvent.pointerOver(viewport(), { clientX, clientY, pointerType: 'mouse' })
  fireEvent.pointerMove(viewport(), { clientX, clientY, pointerType: 'mouse' })
}
const move = (clientX: number, clientY: number) =>
  fireEvent.pointerMove(viewport(), { clientX, clientY, pointerType: 'mouse' })
const leave = () => fireEvent.pointerOut(viewport(), { relatedTarget: document.body, pointerType: 'mouse' })

describe('ProductGallery — pointer zoom', () => {
  it('grows the main picture to exactly 1.7× with the origin under the pointer', () => {
    stubPointerCapability(true)
    stubViewportBox()
    render(<ProductGallery product={product(gallery)} />)

    hover(BOX.left + 200, BOX.top + 200)

    expect(mainImage().style.transform).toBe('scale(1.7)')
    expect(mainImage().style.transformOrigin).toBe('50% 50%')

    // A quarter into the box is a quarter into the picture.
    move(BOX.left + 100, BOX.top + 100)
    expect(mainImage().style.transformOrigin).toBe('25% 25%')
  })

  it('maps each corner to its own origin and keeps the picture clipped in the viewport', () => {
    stubPointerCapability(true)
    stubViewportBox()
    render(<ProductGallery product={product(gallery)} />)
    const frame = viewport()

    const corners: Array<[number, number, string]> = [
      [BOX.left, BOX.top, '0% 0%'],
      [BOX.left + BOX.width, BOX.top, '100% 0%'],
      [BOX.left, BOX.top + BOX.height, '0% 100%'],
      [BOX.left + BOX.width, BOX.top + BOX.height, '100% 100%'],
    ]
    for (const [clientX, clientY, origin] of corners) {
      hover(clientX, clientY)
      expect(mainImage().style.transformOrigin).toBe(origin)
      expect(mainImage().style.transform).toBe('scale(1.7)')
    }

    // Only the picture is scaled; the clipping viewport and its box are untouched.
    expect(frame.style.transform).toBe('')
    expect(frame.className).toContain('overflow-hidden')
    expect(mainImage().className).toContain('object-contain')
  })

  it('clamps the origin when the pointer leaves the box', () => {
    stubPointerCapability(true)
    stubViewportBox()
    render(<ProductGallery product={product(gallery)} />)

    move(BOX.left - 500, BOX.top - 500)
    expect(mainImage().style.transformOrigin).toBe('0% 0%')

    move(BOX.left + BOX.width + 500, BOX.top + BOX.height + 500)
    expect(mainImage().style.transformOrigin).toBe('100% 100%')
  })

  it('returns to 1× and the centred origin when the pointer leaves', () => {
    stubPointerCapability(true)
    stubViewportBox()
    render(<ProductGallery product={product(gallery)} />)

    hover(BOX.left + 320, BOX.top + 40)
    expect(mainImage().style.transform).toBe('scale(1.7)')

    leave()
    expect(mainImage().style.transform).toBe('scale(1)')
    expect(mainImage().style.transformOrigin).toBe('50% 50%')
  })

  it('drops the zoom when another picture is selected while still hovered', () => {
    stubPointerCapability(true)
    stubViewportBox()
    render(<ProductGallery product={product(gallery)} />)

    hover(BOX.left + 50, BOX.top + 50)
    expect(mainImage().style.transform).toBe('scale(1.7)')

    fireEvent.click(screen.getAllByRole('button')[1])

    expect(mainImage().getAttribute('src')).toBe('/images/2.jpg')
    expect(mainImage().style.transform).not.toBe('scale(1.7)')
    expect(mainImage().style.transform).toBe('scale(1)')
  })

  it('drops the zoom when the picture fails and falls back to the placeholder', () => {
    stubPointerCapability(true)
    stubViewportBox()
    render(<ProductGallery product={product([{ url: '/images/broken.jpg', alt: 'Битое' }])} />)

    hover(BOX.left + 10, BOX.top + 390)
    expect(mainImage().style.transform).toBe('scale(1.7)')

    fireEvent.error(mainImage())

    expect(mainImage().getAttribute('src')).toBe(placeholder)
    expect(mainImage().style.transform).toBe('scale(1)')
  })

  it('never zooms for a coarse pointer', () => {
    stubPointerCapability(false)
    stubViewportBox()
    render(<ProductGallery product={product(gallery)} />)

    hover(BOX.left + 200, BOX.top + 200)
    move(BOX.left + 20, BOX.top + 20)

    expect(mainImage().style.transform).not.toContain('1.7')
  })

  it('never zooms when the environment cannot report a pointer capability', () => {
    stubViewportBox()
    render(<ProductGallery product={product(gallery)} />)

    hover(BOX.left + 200, BOX.top + 200)

    expect(mainImage().style.transform).not.toContain('1.7')
  })

  it('never scales the thumbnails', () => {
    stubPointerCapability(true)
    stubViewportBox()
    render(<ProductGallery product={product(gallery)} />)

    const [firstThumb, secondThumb] = screen.getAllByRole('button')
    fireEvent.pointerOver(secondThumb, { clientX: 0, clientY: 0, pointerType: 'mouse' })
    fireEvent.pointerMove(secondThumb, { clientX: 0, clientY: 0, pointerType: 'mouse' })

    const thumbImage = firstThumb.querySelector('img') as HTMLImageElement
    expect(thumbImage.style.transform).toBe('')
    expect(mainImage().style.transform).not.toContain('1.7')
  })
})
