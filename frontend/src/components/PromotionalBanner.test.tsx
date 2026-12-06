import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { PromotionalBanner } from './PromotionalBanner'
import catalogArtwork from '../assets/home/catalog.png'

const renderBanner = (overrides: Partial<Parameters<typeof PromotionalBanner>[0]> = {}) =>
  render(
    <MemoryRouter>
      <PromotionalBanner
        image={catalogArtwork}
        title="Каталог"
        description="Большой ассортимент компьютерных товаров от комплектующих до аксессуаров"
        ctaText="Открыть каталог"
        ctaHref="/catalog"
        artworkVariant="catalog"
        {...overrides}
      />
    </MemoryRouter>,
  )

afterEach(cleanup)

describe('PromotionalBanner', () => {
  it('is a real content card: article, heading, description and one navigation link', () => {
    renderBanner()

    const card = screen.getByTestId('promotional-banner')
    expect(card.tagName).toBe('ARTICLE')
    expect(card.className).toContain('pc-promo')

    expect(screen.getByRole('heading', { level: 2, name: 'Каталог' })).toBeTruthy()
    expect(screen.getByText('Большой ассортимент компьютерных товаров от комплектующих до аксессуаров')).toBeTruthy()

    const cta = screen.getByRole('link', { name: /Открыть каталог/ })
    expect(cta.getAttribute('href')).toBe('/catalog')
  })

  it('renders the illustration as a decorative image of the passed asset', () => {
    renderBanner()
    const image = screen.getByTestId('promotional-banner').querySelector('img')
    expect(image).not.toBeNull()
    // The artwork repeats nothing the text does not say, so it stays decorative.
    expect(image!.getAttribute('alt')).toBe('')
    expect(image!.getAttribute('src')).toBe(catalogArtwork)
    expect(image!.className).toContain('pc-promo__image')
  })

  it('scopes Tektur to the heading and the button, Inter to the description', () => {
    renderBanner()
    const card = screen.getByTestId('promotional-banner')
    expect(card.querySelector('.pc-promo__title')?.textContent).toBe('Каталог')
    expect(card.querySelector('.pc-promo__description')).not.toBeNull()
    const cta = card.querySelector('.pc-promo__cta')
    expect(cta?.className).toContain('pc-primary-button')
    expect(cta?.textContent).toBe('Открыть каталог')
  })

  it('keeps the given order of card content and a second destination', () => {
    renderBanner({
      title: 'Конструктор ПК',
      description: 'Собери свой идеальный ПК',
      ctaText: 'Открыть конструктор',
      ctaHref: '/builder',
      artworkVariant: 'constructor',
    })
    const card = screen.getByTestId('promotional-banner')
    const children = [...card.children].map((child) => child.className)
    // Content first, artwork second — the approved left-to-right composition.
    expect(children).toEqual(['pc-promo__content', 'pc-promo__art'])
    expect(screen.getByRole('link', { name: /Открыть конструктор/ }).getAttribute('href')).toBe('/builder')
  })

  it('exposes the artwork variant so each banner keeps its own illustration geometry', () => {
    renderBanner()
    expect(screen.getByTestId('promotional-banner').className).toContain('pc-promo--catalog')
    cleanup()
    renderBanner({ artworkVariant: 'constructor', ctaHref: '/builder', ctaText: 'Открыть конструктор' })
    expect(screen.getByTestId('promotional-banner').className).toContain('pc-promo--constructor')
  })
})
