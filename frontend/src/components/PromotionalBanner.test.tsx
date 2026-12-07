import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { PromotionalBanner } from './PromotionalBanner'
import catalogArtwork from '../assets/home/catalog.png'
import catalogCenterArtwork from '../assets/home/catalog closet.png'
import constructorCenterArtwork from '../assets/home/configurator display.png'

const renderBanner = (overrides: Partial<Parameters<typeof PromotionalBanner>[0]> = {}) =>
  render(
    <MemoryRouter>
      <PromotionalBanner
        image={catalogArtwork}
        centerImage={catalogCenterArtwork}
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

  it('renders the approved centre illustration as a second decorative layer', () => {
    renderBanner()
    const card = screen.getByTestId('promotional-banner')
    const images = [...card.querySelectorAll('img')]
    // Two illustrations: the existing one on the right and the new centre one.
    expect(images).toHaveLength(2)
    expect(images[0].getAttribute('src')).toBe(catalogArtwork)

    const centre = screen.getByTestId('promotional-banner-center-artwork')
    expect(centre.getAttribute('src')).toBe(catalogCenterArtwork)
    // Decorative: it repeats nothing the text does not already say.
    expect(centre.getAttribute('alt')).toBe('')
    expect(centre.parentElement?.className).toContain('pc-promo__art')
    expect(centre.className).toContain('pointer-events-none')
    expect(centre.className).toContain('w-auto')
    expect(centre.className).toContain('max-w-none')
    // The approved catalog geometry, unchanged.
    expect(centre.className).toContain('top-[0.6015cqw]')
    expect(centre.className).toContain('right-[40.3759cqw]')
    expect(centre.className).toContain('h-[13.7594cqw]')

    expect(screen.getByRole('link', { name: /Открыть каталог/ }).getAttribute('href')).toBe('/catalog')
  })

  it('keeps the constructor centre illustration at its own approved geometry', () => {
    renderBanner({
      title: 'Конструктор ПК',
      description: 'Собери свой идеальный ПК',
      ctaText: 'Открыть конструктор',
      ctaHref: '/builder',
      artworkVariant: 'constructor',
      centerImage: constructorCenterArtwork,
    })

    const centre = screen.getByTestId('promotional-banner-center-artwork')
    expect(centre.getAttribute('src')).toBe(constructorCenterArtwork)
    expect(centre.getAttribute('alt')).toBe('')
    expect(centre.className).toContain('top-[0.6767cqw]')
    expect(centre.className).toContain('right-[40.4511cqw]')
    expect(centre.className).toContain('h-[13.6842cqw]')

    expect(screen.getByRole('link', { name: /Открыть конструктор/ }).getAttribute('href')).toBe('/builder')
  })
})
