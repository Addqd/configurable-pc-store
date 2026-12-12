import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HomePage } from './HomePage'
import i18n from '../i18n'
import catalogArtwork from '../assets/home/catalog.png'
import constructorArtwork from '../assets/home/constructor.png'

// The Header/Footer drag in cart, currency and account requests that are out of
// scope here; the redesigned homepage sections stay real components.
vi.mock('../components/Header', () => ({ Header: () => <div /> }))
vi.mock('../components/Footer', () => ({ Footer: () => <div /> }))

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

const emptyPage = { items: [], total: 0, page: 1, page_size: 6, total_pages: 0 }

const setup = () => {
  vi.stubGlobal('fetch', vi.fn(async () => json(emptyPage)))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        <HomePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const promoCards = () => [...document.querySelectorAll('[data-testid="promotional-banner"]')] as HTMLElement[]

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  await act(async () => { await i18n.changeLanguage('ru') })
})

describe('homepage promotional cards', () => {
  it('renders exactly two cards in the approved order: catalog, then configurator', () => {
    setup()
    const cards = promoCards()
    expect(cards).toHaveLength(2)
    expect(cards[0].querySelector('h2')?.textContent).toBe('Каталог')
    expect(cards[1].querySelector('h2')?.textContent).toBe('Конструктор ПК')
  })

  it('keeps the approved Russian copy and destinations', () => {
    setup()
    const [catalog, configurator] = promoCards()

    expect(catalog.querySelector('p')?.textContent)
      .toBe('Большой ассортимент компьютерных товаров от комплектующих до аксессуаров')
    expect(catalog.querySelector('a')?.getAttribute('href')).toBe('/catalog')
    expect(catalog.querySelector('a')?.textContent).toContain('Открыть каталог')

    expect(configurator.querySelector('p')?.textContent).toBe('Собери свой идеальный ПК')
    expect(configurator.querySelector('a')?.getAttribute('href')).toBe('/builder')
    expect(configurator.querySelector('a')?.textContent).toContain('Открыть конструктор')
  })

  it('renders both transparent illustrations and never a background banner image', () => {
    setup()
    const images = promoCards().map((card) => card.querySelector('img'))
    expect(images.map((image) => image?.getAttribute('src'))).toEqual([catalogArtwork, constructorArtwork])
    for (const image of images) {
      expect(image?.getAttribute('alt')).toBe('')
      expect(image?.className).toContain('pc-promo__image')
    }
    // The superseded full-card banner assets are no longer referenced.
    expect(document.body.innerHTML).not.toContain('home-hero-catalog-bg')
    expect(document.body.innerHTML).not.toContain('home-hero-configurator-bg')
  })

  it('places the seven benefit cards after the promotional cards', () => {
    setup()
    const secondPromo = promoCards()[1]
    const whySection = document.querySelector('.pc-why') as HTMLElement
    expect(whySection).not.toBeNull()
    expect(secondPromo.compareDocumentPosition(whySection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(whySection.querySelectorAll('li')).toHaveLength(7)
  })

  it('translates the promotional copy and the benefits without leaving Russian text', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    setup()

    const cards = promoCards()
    expect(cards[0].querySelector('h2')?.textContent).toBe('Catalog')
    expect(cards[0].querySelector('a')?.textContent).toContain('Open catalog')
    expect(cards[1].querySelector('h2')?.textContent).toBe('PC Configurator')
    expect(cards[1].querySelector('a')?.textContent).toContain('Open configurator')

    const whyText = document.querySelector('.pc-why')?.textContent ?? ''
    expect(whyText).toContain('Why choose us')
    expect(whyText).not.toMatch(/[А-яЁё]/)
  })

  it('no longer keeps the superseded home keys', async () => {
    const [ruSource, enSource] = await Promise.all([
      import('../i18n/locales/ru.json?raw'),
      import('../i18n/locales/en.json?raw'),
    ])
    for (const source of [JSON.parse(ruSource.default).home, JSON.parse(enSource.default).home]) {
      expect(source.catalog_cta).toBeUndefined()
      expect(source.builder_cta).toBeUndefined()
      expect(source.why_choose_us_alt).toBeUndefined()
      expect(source.catalog_title).toBeTruthy()
      expect(source.builder_title).toBeTruthy()
    }
  })
})
