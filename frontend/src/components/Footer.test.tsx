import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router'
import { Footer } from './Footer'
import i18n from '../i18n'
import { useThemeStore } from '../stores/themeStore'

// The two approved theme assets are mocked so the component is asserted on the
// module it resolves, not on Vite's hashed asset URL.
vi.mock('../assets/logo/pc builder logo.png', () => ({ default: 'mock-logo-light.png' }))
vi.mock('../assets/logo/pc builder logo dark.png', () => ({ default: 'mock-logo-dark.png' }))

vi.mock('react-icons/fi', () => ({
  FiShoppingCart: () => <div data-testid="fi-cart" />,
  FiPhone: () => <div data-testid="fi-phone" />,
  FiFileText: () => <div data-testid="fi-file" />,
  FiX: () => <div data-testid="fi-x" />,
}))

vi.mock('react-icons/hi2', () => ({
  HiMiniCube: () => <div data-testid="hi-cube" />,
  HiMiniChevronRight: ({ className }: { className?: string }) => <div data-testid="hi-chevron" className={className} />,
}))

vi.mock('react-icons/si', () => ({
  SiTelegram: () => <div data-testid="si-telegram" />,
  SiVk: () => <div data-testid="si-vk" />,
  SiYoutube: () => <div data-testid="si-youtube" />,
  SiGmail: () => <div data-testid="si-gmail" />,
  SiGithub: () => <div data-testid="si-github" />,
}))

const GITHUB_URL = 'https://github.com/Addqd/configurable-pc-store'

const PLACEHOLDER_LABELS = [
  'О нас',
  'Доставка и оплата',
  'Гарантия и возврат',
  'Частые вопросы (FAQ)',
  'Электронная почта',
  'Телефон',
  'Telegram',
  'Форма обратной связи',
  'Политика конфиденциальности',
  'Пользовательское соглашение',
  'Публичная оферта',
  'Обработка персональных данных',
]

const DOCUMENT_LABELS = {
  ru: [
    'Политика конфиденциальности',
    'Пользовательское соглашение',
    'Публичная оферта',
    'Обработка персональных данных',
  ],
  en: ['Privacy Policy', 'Terms of Use', 'Public Offer', 'Personal Data Processing'],
}

const APPROVED_BODY = {
  ru: {
    title: 'О демонстрационном проекте',
    p1: 'Данный сайт является демонстрационным проектом, созданным исключительно для портфолио разработчика. Его назначение — демонстрация навыков веб-разработки, проектирования интерфейсов (UI/UX), реализации frontend и backend, а также развёртывания и сопровождения веб-приложений.',
    p2: 'Все представленные товары, цены, сведения о наличии, оформление заказов и имитация оплаты используются исключительно в демонстрационных целях. Проект не является действующим интернет-магазином, не осуществляет реальную продажу, поставку или распространение товаров и не принимает реальные платежи.',
    p3_bold: 'Проект не ведёт коммерческую деятельность, не приносит дохода и не получает прибыли.',
    p3_rest:
      'Разработчик не извлекает финансовой выгоды из использования наименований, изображений или товарных знаков представленных брендов. Напротив, содержание проекта связано исключительно с расходами на разработку, размещение и обслуживание серверной инфраструктуры.',
    p4: 'Изображения и описания товаров могут быть созданы или обработаны с использованием искусственного интеллекта. Они предназначены для визуальной демонстрации функциональности сайта и могут не соответствовать реальному внешнему виду, комплектации или характеристикам продукции.',
    p5: 'Наименования производителей, моделей и товарные знаки используются исключительно в информационных и иллюстративных целях. Все права на соответствующие товарные знаки принадлежат их законным правообладателям. Разработчик не заявляет прав на продукцию представленных брендов, её производство, продажу или распространение.',
    p6_bold: 'Проект полностью независим',
    p6_rest:
      ', не является официальным представителем, партнёром, дистрибьютором или продавцом указанных производителей и не имеет с ними официальной связи.',
    confirm: 'Понятно',
    close: 'Закрыть',
  },
  en: {
    title: 'About the Demonstration Project',
    p1: "This website is a demonstration project created solely for the developer's portfolio. Its purpose is to demonstrate web development skills, interface design (UI/UX), frontend and backend implementation, as well as the deployment and maintenance of web applications.",
    p2: 'All products, prices, availability information, order placement and payment simulation shown here are used solely for demonstration purposes. The project is not an operating online store, does not carry out real sales, delivery or distribution of goods, and does not accept real payments.',
    p3_bold: 'The project does not conduct commercial activity, generate income or make a profit.',
    p3_rest:
      "The developer derives no financial benefit from the use of the names, images or trademarks of the brands presented. On the contrary, the project's running costs consist solely of development, hosting and maintenance of the server infrastructure.",
    p4: "Product images and descriptions may be created or processed using artificial intelligence. They are intended for the visual demonstration of the website's functionality and may not correspond to the actual appearance, configuration or characteristics of the products.",
    p5: 'Manufacturer names, model names and trademarks are used solely for informational and illustrative purposes. All rights to the respective trademarks belong to their lawful owners. The developer claims no rights to the products of the brands presented, their production, sale or distribution.',
    p6_bold: 'The project is fully independent',
    p6_rest:
      ', is not an official representative, partner, distributor or seller of the listed manufacturers, and has no official connection with them.',
    confirm: 'Understood',
    close: 'Close',
  },
}

/** All six paragraphs of one locale, in render order. */
const approvedParagraphs = (locale: 'ru' | 'en') => {
  const copy = APPROVED_BODY[locale]
  return [copy.p1, copy.p2, `${copy.p3_bold} ${copy.p3_rest}`, copy.p4, copy.p5, `${copy.p6_bold}${copy.p6_rest}`]
}

const currentDialog = () => screen.queryByRole('dialog')
/** The six rendered paragraph texts of the open dialog, in order. */
const dialogParagraphs = () =>
  [...(currentDialog()?.querySelectorAll('.pc-demo-modal__body p') ?? [])].map((node) => node.textContent)

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>
}

const renderFooter = (entries = ['/somewhere']) =>
  render(
    <MemoryRouter initialEntries={entries}>
      <Footer />
      <LocationProbe />
    </MemoryRouter>
  )

const currentLocation = () => screen.getByTestId('location').textContent
const footerLogo = () => screen.getByAltText('PC Builder') as HTMLImageElement

describe('Footer component', () => {
  beforeEach(() => {
    cleanup()
    useThemeStore.setState({ isDark: false })
  })
  afterEach(async () => { await act(async () => { await i18n.changeLanguage('ru') }) })

  it('renders footer element', () => {
    renderFooter()
    expect(document.querySelector('footer')).toBeTruthy()
  })

  it('renders all 4 column headings', () => {
    renderFooter()
    expect(screen.getByText('Магазин')).toBeTruthy()
    expect(screen.getByText('Покупателям')).toBeTruthy()
    expect(screen.getByText('Контакты')).toBeTruthy()
    expect(screen.getByText('Документы')).toBeTruthy()
  })

  it('keeps exactly the three functional Shop links and their destinations', () => {
    renderFooter()
    const hrefs = [...document.querySelectorAll('footer a')].map((a) => a.getAttribute('href'))
    expect(hrefs).toEqual(['/catalog', '/catalog?category=prebuilt', '/builder', GITHUB_URL])
    expect(screen.getByRole('link', { name: /Каталог товаров/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Готовые сборки/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Конфигуратор ПК/ })).toBeTruthy()
  })

  it('navigates with the functional Shop links', async () => {
    const user = userEvent.setup()
    renderFooter()
    await user.click(screen.getByRole('link', { name: /Конфигуратор ПК/ }))
    expect(currentLocation()).toBe('/builder')
  })

  it('renders every informational entry as an accessible button that opens the demo modal', async () => {
    const user = userEvent.setup()
    renderFooter()
    expect(screen.getByText('Каталог товаров').closest('a')).not.toBeNull()
    for (const label of PLACEHOLDER_LABELS) {
      const entry = screen.getByText(label)
      expect(entry.closest('a')).toBeNull()
      expect(entry.tagName).toBe('BUTTON')
      expect(entry.getAttribute('type')).toBe('button')
      expect(entry.hasAttribute('href')).toBe(false)
      // Reachable by its accessible name (the social "Telegram" icon shares that name).
      expect(screen.getAllByRole('button', { name: label })).toContain(entry)
      await user.click(entry)
      // The heading is fixed: the clicked entry no longer decides it.
      expect(currentDialog()?.querySelector('h2')?.textContent).toBe(APPROVED_BODY.ru.title)
      await user.click(screen.getByRole('button', { name: APPROVED_BODY.ru.confirm }))
      await waitFor(() => expect(currentDialog()).toBeNull(), { timeout: 2000 })
    }
  })

  it('never navigates when an informational entry is clicked', async () => {
    const user = userEvent.setup()
    renderFooter()
    for (const label of PLACEHOLDER_LABELS) {
      await user.click(screen.getByText(label))
      expect(currentLocation()).toBe('/somewhere')
      await user.keyboard('{Escape}')
    }
    expect(currentLocation()).toBe('/somewhere')
    // No obsolete contact notification is shown either.
    expect(screen.queryByText(/Форма обратной связи будет доступна/)).toBeNull()
    expect(document.body.textContent).not.toContain('contact_notif')
  })

  it('preserves the appearance and hover styling of the informational entries', () => {
    renderFooter()
    const entry = screen.getByText('Доставка и оплата')
    expect(entry.className).toBe(
      'inline-flex items-center gap-2 text-left text-sm text-text-secondary hover:text-primary transition-colors group cursor-pointer',
    )
    expect(entry.querySelector('[data-testid="hi-chevron"]')?.className).toContain('group-hover:opacity-100')
  })

  it('keeps the informational entries keyboard accessible', async () => {
    const user = userEvent.setup()
    renderFooter()
    const entry = screen.getByText('О нас')
    // The three Shop links come first in tab order, then the first informational entry.
    for (let press = 0; press < 4; press += 1) await user.tab()
    expect(document.activeElement).toBe(entry)
    expect(entry.tagName).toBe('BUTTON')
  })

  it('shows the four document labels without a development suffix in Russian', () => {
    renderFooter()
    for (const label of DOCUMENT_LABELS.ru) expect(screen.getByText(label)).toBeTruthy()
    expect(document.body.textContent).not.toContain('раздел в разработке')
  })

  it('shows the four document labels without a development suffix in English', async () => {
    renderFooter()
    await act(async () => { await i18n.changeLanguage('en') })
    for (const label of DOCUMENT_LABELS.en) expect(screen.getByText(label)).toBeTruthy()
    expect(document.body.textContent).not.toContain('coming soon')
  })

  it('stores exactly those document labels in both locale files', async () => {
    const [ruSource, enSource] = await Promise.all([
      import('../i18n/locales/ru.json?raw'),
      import('../i18n/locales/en.json?raw'),
    ])
    const ru = JSON.parse(ruSource.default).footer
    const en = JSON.parse(enSource.default).footer
    const keys = ['privacy', 'terms', 'offer', 'personal_data'] as const
    keys.forEach((key, index) => {
      expect(ru[key]).toBe(DOCUMENT_LABELS.ru[index])
      expect(en[key]).toBe(DOCUMENT_LABELS.en[index])
    })
  })

  it('renders copyright notice with the 2027 year', () => {
    renderFooter()
    expect(screen.getByText('© 2027 PC Builder. Все права защищены.')).toBeTruthy()
    expect(screen.queryByText(/2026/)).toBeNull()
  })

  it('renders copyright notice in English as well', async () => {
    renderFooter()
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByText('© 2027 PC Builder. All rights reserved.')).toBeTruthy()
  })

  it('does not render the tagline', () => {
    renderFooter()
    expect(screen.queryByText(/Комплектующие\. Сборки\. Конфигуратор/)).toBeNull()
  })

  it('renders the four social icons as inert placeholders', () => {
    renderFooter()
    for (const label of ['Telegram', 'VK', 'YouTube', 'Email']) {
      const social = screen.getByLabelText(label)
      expect(social.tagName).toBe('BUTTON')
      expect(social.getAttribute('type')).toBe('button')
      expect(document.querySelector(`footer a[aria-label="${label}"]`)).toBeNull()
    }
    expect(document.querySelectorAll('footer a')).toHaveLength(4)
  })

  it('keeps the social styling on the inert icons', () => {
    renderFooter()
    const social = screen.getByLabelText('Telegram')
    expect(social.className).toBe(
      'w-9 h-9 flex items-center justify-center rounded-lg bg-surface-3 hover:bg-primary-light text-text-muted hover:text-primary transition-colors cursor-pointer',
    )
    expect(social.querySelector('[data-testid="si-telegram"]')).not.toBeNull()
  })

  it('renders a functional GitHub link as the only external destination', () => {
    renderFooter()
    const github = screen.getByRole('link', { name: 'GitHub' })
    expect(github.getAttribute('href')).toBe(GITHUB_URL)
    expect(github.getAttribute('target')).toBe('_blank')
    expect(github.getAttribute('rel')).toBe('noopener noreferrer')
    expect(github.querySelector('[data-testid="si-github"]')).not.toBeNull()
    // Same container styling as the inert social icons.
    expect(github.className).toBe(screen.getByLabelText('Email').className)
  })

  it('renders logo', () => {
    renderFooter()
    const logos = screen.getAllByAltText('PC Builder')
    expect(logos.length).toBeGreaterThan(0)
  })

  it('renders the light logo in light theme', () => {
    renderFooter()
    const logo = footerLogo()
    expect(logo.getAttribute('src')).toBe('mock-logo-light.png')
    expect(logo.getAttribute('alt')).toBe('PC Builder')
    expect(logo.className).toBe('absolute left-0 top-0 h-8 w-auto max-w-none')
    // The light PNG needs no correction at all.
    expect(logo.style.transform).toBe('')
    expect(logo.style.transformOrigin).toBe('')
  })

  it('gives the footer logo a fixed 96x32 box that clips only its transparent padding', () => {
    renderFooter()
    const box = footerLogo().parentElement as HTMLElement
    expect(box.tagName).toBe('DIV')
    expect(box.className).toContain('h-8')
    expect(box.className).toContain('w-24')
    expect(box.className).toContain('overflow-hidden')
    expect(box.className).toContain('relative')
  })

  it('renders the dark logo in dark theme', () => {
    useThemeStore.setState({ isDark: true })
    renderFooter()
    expect(footerLogo().getAttribute('src')).toBe('mock-logo-dark.png')
  })

  it('applies the measured dark-only correction for the dark logo', () => {
    useThemeStore.setState({ isDark: true })
    renderFooter()
    // Footer constants differ from the header ones: the box is 32 px tall.
    expect(footerLogo().style.transform).toBe('translate(1.717315px, -0.827076px) scale(1.10782941)')
    expect(footerLogo().style.transformOrigin).toBe('left center')
  })

  it('swaps the logo as soon as the theme store changes, without remounting', () => {
    renderFooter()
    const before = footerLogo()
    expect(before.getAttribute('src')).toBe('mock-logo-light.png')
    expect(before.style.transform).toBe('')
    act(() => { useThemeStore.getState().toggle() })
    expect(footerLogo().getAttribute('src')).toBe('mock-logo-dark.png')
    // Same DOM node: the footer logo is updated in place, not re-rendered from scratch.
    expect(footerLogo()).toBe(before)
    expect(footerLogo().style.transform).toBe('translate(1.717315px, -0.827076px) scale(1.10782941)')
    act(() => { useThemeStore.getState().toggle() })
    expect(footerLogo().getAttribute('src')).toBe('mock-logo-light.png')
    expect(footerLogo().style.transform).toBe('')
  })
})

describe('Footer demo information modal', () => {
  beforeEach(() => {
    cleanup()
    useThemeStore.setState({ isDark: false })
    document.body.style.overflow = ''
  })
  afterEach(async () => {
    cleanup()
    document.body.style.overflow = ''
    await act(async () => { await i18n.changeLanguage('ru') })
  })

  const openFrom = async (label: string) => {
    const user = userEvent.setup()
    renderFooter()
    // The entry itself, not the identically named social icon button.
    const trigger = screen.getByText(label) as HTMLButtonElement
    await user.click(trigger)
    return { user, trigger }
  }

  it('shows the six approved Russian paragraphs unchanged for every entry', async () => {
    for (const label of PLACEHOLDER_LABELS) {
      const { user } = await openFrom(label)
      expect(currentDialog()?.querySelector('h2')?.textContent).toBe(APPROVED_BODY.ru.title)
      expect(dialogParagraphs()).toEqual(approvedParagraphs('ru'))
      expect(screen.getByRole('button', { name: APPROVED_BODY.ru.confirm })).toBeTruthy()
      await user.click(screen.getByRole('button', { name: APPROVED_BODY.ru.confirm }))
      cleanup()
    }
  })

  it('stores exactly the approved copy in both locale files', async () => {
    const [ruSource, enSource] = await Promise.all([
      import('../i18n/locales/ru.json?raw'),
      import('../i18n/locales/en.json?raw'),
    ])
    const parse = (source: string) => JSON.parse(source.replace(/^\uFEFF/, '')).demo_info
    const ruDemo = parse(ruSource.default)
    const enDemo = parse(enSource.default)
    const copyKeys = ['title', 'p1', 'p2', 'p3_bold', 'p3_rest', 'p4', 'p5', 'p6_bold', 'p6_rest', 'confirm', 'close'] as const
    for (const key of copyKeys) {
      expect(ruDemo[key]).toBe(APPROVED_BODY.ru[key])
      expect(enDemo[key]).toBe(APPROVED_BODY.en[key])
    }
    // The previous two-paragraph copy is gone, so no stale key survives.
    expect(ruDemo.body_1).toBeUndefined()
    expect(enDemo.body_2).toBeUndefined()
  })

  it('is a modal dialog labelled by the fixed heading', async () => {
    await openFrom('Публичная оферта')
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    const heading = dialog.querySelector('h2')
    expect(heading?.textContent).toBe(APPROVED_BODY.ru.title)
    expect(dialog.getAttribute('aria-labelledby')).toBe(heading?.id)
    expect(screen.getByRole('button', { name: APPROVED_BODY.ru.close })).toBeTruthy()
  })

  it('closes with the confirmation button and returns the focus to the entry', async () => {
    const { user, trigger } = await openFrom('Telegram')
    expect(currentDialog()?.contains(document.activeElement)).toBe(true)
    await user.click(screen.getByRole('button', { name: APPROVED_BODY.ru.confirm }))
    // The exit animation runs before React removes the dialog.
    expect(currentDialog()).not.toBeNull()
    await waitFor(() => expect(currentDialog()).toBeNull(), { timeout: 2000 })
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('closes with the close icon', async () => {
    const { user, trigger } = await openFrom('О нас')
    await user.click(screen.getByRole('button', { name: APPROVED_BODY.ru.close }))
    await waitFor(() => expect(currentDialog()).toBeNull(), { timeout: 2000 })
    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })

  it('closes with Escape', async () => {
    const { user } = await openFrom('Телефон')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(currentDialog()).toBeNull(), { timeout: 2000 })
  })

  it('closes on a backdrop press and ignores presses inside the content', async () => {
    const { user } = await openFrom('Доставка и оплата')
    const dialog = screen.getByRole('dialog')
    await user.click(screen.getByText(APPROVED_BODY.ru.p1))
    expect(currentDialog()).not.toBeNull()
    fireEvent.mouseDown(dialog)
    expect(currentDialog()).not.toBeNull()
    fireEvent.mouseDown(dialog.parentElement as HTMLElement)
    await waitFor(() => expect(currentDialog()).toBeNull(), { timeout: 2000 })
  })

  it('locks the page scroll while open and restores it afterwards', async () => {
    const { user } = await openFrom('Гарантия и возврат')
    expect(document.body.style.overflow).toBe('hidden')
    await user.keyboard('{Escape}')
    // The lock outlives the closing animation so the page cannot move under it.
    expect(document.body.style.overflow).toBe('hidden')
    await waitFor(() => expect(document.body.style.overflow).toBe(''), { timeout: 2000 })
    expect(document.documentElement.style.scrollbarGutter).toBe('')
  })

  it('keeps Tab inside the dialog', async () => {
    // jsdom reports empty client rects, so the visible-element filter is stubbed.
    const rects = vi.spyOn(HTMLElement.prototype, 'getClientRects')
    rects.mockImplementation(function (this: HTMLElement) {
      return [{ x: 0, y: 0, width: 40, height: 40, top: 0, left: 0, right: 40, bottom: 40 }] as unknown as DOMRectList
    })
    try {
      const { user } = await openFrom('Частые вопросы (FAQ)')
      const closeButton = screen.getByRole('button', { name: APPROVED_BODY.ru.close })
      const confirmButton = screen.getByRole('button', { name: APPROVED_BODY.ru.confirm })
      expect(document.activeElement).toBe(screen.getByRole('dialog'))
      await user.tab()
      expect(document.activeElement).toBe(closeButton)
      await user.tab()
      expect(document.activeElement).toBe(confirmButton)
      await user.tab()
      expect(document.activeElement).toBe(closeButton)
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    } finally {
      rects.mockRestore()
    }
  })

  it('switches the whole copy to English', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    const user = userEvent.setup()
    renderFooter()
    await user.click(screen.getByText('Personal Data Processing'))
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelector('h2')?.textContent).toBe(APPROVED_BODY.en.title)
    expect(dialogParagraphs()).toEqual(approvedParagraphs('en'))
    await user.click(screen.getByRole('button', { name: APPROVED_BODY.en.confirm }))
    await waitFor(() => expect(currentDialog()).toBeNull(), { timeout: 2000 })
  })

  it('keeps the same content and presentation in the dark theme', async () => {
    useThemeStore.setState({ isDark: true })
    const { user } = await openFrom('Обработка персональных данных')
    const dialog = screen.getByRole('dialog')
    expect(dialog.classList.contains('pc-demo-modal')).toBe(true)
    expect(dialog.querySelector('h2')?.textContent).toBe(APPROVED_BODY.ru.title)
    expect(dialogParagraphs()).toEqual(approvedParagraphs('ru'))
    // Switching the theme while the modal is open does not touch its content.
    act(() => { useThemeStore.getState().toggle() })
    expect(dialog.querySelector('h2')?.textContent).toBe(APPROVED_BODY.ru.title)
    expect(dialogParagraphs()).toEqual(approvedParagraphs('ru'))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(currentDialog()).toBeNull(), { timeout: 2000 })
  })

  it('renders only one dialog at a time', async () => {
    const { user } = await openFrom('О нас')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0), { timeout: 2000 })
  })

  it('never stacks a second dialog when reopened during the closing animation', async () => {
    const user = userEvent.setup()
    renderFooter()
    const entry = screen.getByText('Публичная оферта') as HTMLButtonElement
    await user.click(entry)
    expect(screen.getAllByRole('dialog')).toHaveLength(1)

    // Close by the confirmation button, then reopen before the exit finishes.
    await user.click(screen.getByRole('button', { name: APPROVED_BODY.ru.confirm }))
    expect(currentDialog()).not.toBeNull()
    await user.click(entry)

    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(document.body.style.overflow).toBe('hidden')
    await waitFor(() => expect(currentDialog()?.querySelector('h2')?.textContent).toBe(APPROVED_BODY.ru.title))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)

    await user.keyboard('{Escape}')
    await waitFor(() => expect(currentDialog()).toBeNull(), { timeout: 2000 })
  })

  it('restores the inline scroll styles of the page after the last close', async () => {
    const { user } = await openFrom('Электронная почта')
    expect(document.body.style.overflow).toBe('hidden')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(currentDialog()).toBeNull(), { timeout: 2000 })
    expect(document.body.style.overflow).toBe('')
    expect(document.documentElement.style.scrollbarGutter).toBe('')
    expect(document.documentElement.style.overflow).toBe('')
  })
})
