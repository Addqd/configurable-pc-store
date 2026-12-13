import { afterEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import i18n from '../i18n'
import { WhyChooseUs } from './WhyChooseUs'

/** The seven approved benefits, in the approved order. */
const APPROVED_RU = [
  ['Большой ассортимент', 'Комплектующие, готовые ПК и периферия'],
  ['Конфигуратор ПК', 'Создавайте сборки под свои задачи'],
  ['Проверка совместимости', 'Выявление конфликтов при создании сборки'],
  ['Выбор покупателей', 'Изучайте отзывы, чтобы понять, подходит ли товар'],
  ['Удобный подбор', 'Поиск, категории и фильтры товаров'],
  ['Активная поддержка', 'Администрация поможет и ответит на ваши вопросы'],
  ['Доверие к нам', 'Справедливые и выгодные предложения'],
] as const

const APPROVED_EN = [
  ['Wide assortment', 'Components, prebuilt PCs and peripherals'],
  ['PC Configurator', 'Create builds for your own tasks'],
  ['Compatibility check', 'Conflicts are detected while the build is created'],
  ['Chosen by customers', 'Read reviews to see whether a product suits you'],
  ['Easy selection', 'Search, categories and product filters'],
  ['Active support', 'The team will help you and answer your questions'],
  ['Trust in us', 'Fair and advantageous offers'],
] as const

const cards = () => [...document.querySelectorAll('.pc-why__card')] as HTMLElement[]
const cardTitles = () => cards().map((card) => card.querySelector('h3')?.textContent)
const cardDescriptions = () => cards().map((card) => card.querySelector('p')?.textContent)

afterEach(async () => {
  cleanup()
  await act(async () => { await i18n.changeLanguage('ru') })
})

describe('WhyChooseUs', () => {
  it('is a semantic section with one heading and a list of exactly seven benefits', () => {
    render(<WhyChooseUs />)

    const section = document.querySelector('section')
    expect(section).not.toBeNull()
    const heading = screen.getByRole('heading', { level: 2, name: 'Почему выбирают нас' })
    expect(heading.id).toBe('pc-why-heading')
    expect(section!.getAttribute('aria-labelledby')).toBe('pc-why-heading')

    expect(screen.getByRole('list')).toBeTruthy()
    expect(screen.getAllByRole('listitem')).toHaveLength(7)
  })

  it('renders the seven approved Russian titles and descriptions in order', () => {
    render(<WhyChooseUs />)
    expect(cardTitles()).toEqual(APPROVED_RU.map(([title]) => title))
    expect(cardDescriptions()).toEqual(APPROVED_RU.map(([, description]) => description))
  })

  it('never ends a description with a period', () => {
    render(<WhyChooseUs />)
    for (const description of cardDescriptions()) {
      expect(description?.endsWith('.')).toBe(false)
    }
  })

  it('gives every card its own icon', () => {
    render(<WhyChooseUs />)
    const icons = cards().map((card) => card.querySelector('svg.pc-why__icon'))
    expect(icons).toHaveLength(7)
    for (const icon of icons) {
      expect(icon).not.toBeNull()
      // Decorative: the card text carries the meaning.
      expect(icon!.getAttribute('aria-hidden')).toBe('true')
    }
  })

  it('uses Tektur headings and Inter descriptions through their own classes', () => {
    render(<WhyChooseUs />)
    expect(document.querySelectorAll('.pc-why__title')).toHaveLength(7)
    expect(document.querySelectorAll('.pc-why__description')).toHaveLength(7)
    expect(document.querySelector('.pc-why__heading')).not.toBeNull()
  })

  it('switches the whole section to English without leaving Russian text behind', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    render(<WhyChooseUs />)

    expect(screen.getByRole('heading', { level: 2, name: 'Why choose us' })).toBeTruthy()
    expect(cardTitles()).toEqual(APPROVED_EN.map(([title]) => title))
    expect(cardDescriptions()).toEqual(APPROVED_EN.map(([, description]) => description))
    expect(document.querySelector('section')?.textContent).not.toMatch(/[А-яЁё]/)
  })

  it('stores exactly the approved copy in both locale files', async () => {
    const [ruSource, enSource] = await Promise.all([
      import('../i18n/locales/ru.json?raw'),
      import('../i18n/locales/en.json?raw'),
    ])
    const ru = JSON.parse(ruSource.default).home
    const en = JSON.parse(enSource.default).home
    const keys = ['assortment', 'configurator', 'compatibility', 'reviews', 'filtering', 'support', 'trust'] as const

    expect(ru.why_choose_us).toBe('Почему выбирают нас')
    expect(en.why_choose_us).toBe('Why choose us')
    keys.forEach((key, index) => {
      expect(ru.benefits[key].title).toBe(APPROVED_RU[index][0])
      expect(ru.benefits[key].description).toBe(APPROVED_RU[index][1])
      expect(en.benefits[key].title).toBe(APPROVED_EN[index][0])
      expect(en.benefits[key].description).toBe(APPROVED_EN[index][1])
    })

    // The previous single-image alt text described claims that no longer exist.
    expect(ru.why_choose_us_alt).toBeUndefined()
    expect(en.why_choose_us_alt).toBeUndefined()
  })

  it('does not repeat the obsolete promotional claims of the old artwork', () => {
    render(<WhyChooseUs />)
    const text = document.querySelector('section')?.textContent ?? ''
    for (const obsolete of ['Гарантия качества', 'Быстрая доставка', 'Выгодные цены', 'Редкие комплектующие']) {
      expect(text).not.toContain(obsolete)
    }
  })
})
