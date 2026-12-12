import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { render } from '../test-utils'
import { i18n } from '../i18n'
import { ProductReviews } from './ProductReviews'
import type { Review } from '../data/productDetails'

const review = (id: number, author = `Клиент ${id}`): Review => ({
  id, author, authorId: String(id), date: '2026-10-01T10:00:00Z', rating: 5, text: `Текст ${id}`,
})
const reviewList = (count: number) => Array.from({ length: count }, (_, index) => review(index + 1))

const base = {
  rating: 4.5,
  reviewCount: 12,
  sort: 'newest' as const,
  onSortChange: () => {},
  onAddReview: () => {},
}

afterEach(cleanup)

describe('ProductReviews reveal control', () => {
  it('shows the fade and the full-width control while more reviews exist', () => {
    render(<ProductReviews {...base} reviews={reviewList(5)} hasMore onShowMore={() => {}} />)

    const button = screen.getByRole('button', { name: 'Смотреть ещё (+10)' })
    expect(button.className).toContain('w-full')
    // The fade is decorative: it can never intercept a click or hide text.
    const fade = button.parentElement?.querySelector('[aria-hidden="true"]') as HTMLElement
    expect(fade.className).toContain('pointer-events-none')
    expect(fade.className).toContain('bg-gradient-to-t')
  })

  it('removes the fade and the control once everything is revealed', () => {
    render(<ProductReviews {...base} reviews={reviewList(12)} hasMore={false} onShowMore={() => {}} />)

    expect(screen.queryByRole('button', { name: /Смотреть ещё/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Оставить отзыв' }).closest('section')?.querySelector('[aria-hidden="true"].bg-gradient-to-t')).toBeNull()
    expect(screen.getAllByRole('article')).toHaveLength(12)
  })

  it('disables the control while the batch is being fetched', () => {
    render(<ProductReviews {...base} reviews={reviewList(5)} hasMore loadingMore onShowMore={() => {}} />)

    const button = screen.getByRole('button', { name: 'Смотреть ещё (+10)' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-busy')).toBe('true')
  })

  it('offers a retry after a failed batch and keeps the revealed reviews', () => {
    const onShowMore = vi.fn()
    render(<ProductReviews {...base} reviews={reviewList(5)} hasMore moreError onShowMore={onShowMore} />)

    expect(screen.getAllByRole('article')).toHaveLength(5)
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Не удалось загрузить')
    fireEvent.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(onShowMore).toHaveBeenCalledTimes(1)
  })

  it('renders the newly revealed reviews immediately in their final position', () => {
    const { rerender } = render(<ProductReviews {...base} reviews={reviewList(5)} hasMore onShowMore={() => {}} />)
    rerender(<ProductReviews {...base} reviews={reviewList(8)} hasMore={false} onShowMore={() => {}} />)

    const articles = screen.getAllByRole('article')
    expect(articles).toHaveLength(8)
    // No entrance animation at all: no Motion attributes and no inline motion styles.
    expect(articles.every(article => article.getAttribute('style') === null)).toBe(true)
    expect(articles.every(article => article.getAttribute('data-projection-id') === null)).toBe(true)
    expect(articles[7].textContent).toContain('Клиент 8')
    // The list itself is a plain container, not an animated wrapper.
    expect(articles[0].parentElement?.getAttribute('style')).toBeNull()
  })

  it('shows and hides the control without an animated wrapper', () => {
    const { rerender } = render(<ProductReviews {...base} reviews={reviewList(5)} hasMore onShowMore={() => {}} />)

    const button = screen.getByRole('button', { name: 'Смотреть ещё (+10)' })
    const wrapper = button.parentElement as HTMLElement
    expect(wrapper.tagName).toBe('DIV')
    expect(wrapper.getAttribute('style')).toBeNull()

    rerender(<ProductReviews {...base} reviews={reviewList(15)} hasMore={false} onShowMore={() => {}} />)
    expect(screen.queryByRole('button', { name: /Смотреть ещё/ })).toBeNull()
  })

  it('keeps the existing empty and error statements apart', () => {
    const { rerender } = render(<ProductReviews {...base} reviews={[]} />)
    expect(screen.getByText('Отзывов пока нет. Вы можете оставить первый.')).toBeTruthy()

    rerender(<ProductReviews {...base} reviews={[]} error onRetry={() => {}} />)
    // A failed request never claims the product has no reviews.
    expect(screen.queryByText('Отзывов пока нет. Вы можете оставить первый.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeTruthy()
  })
})

const repliedReview = (id: number, storeReply: string | null | undefined): Review => ({
  ...review(id), storeReply,
})

/** The store-reply block of one article, found by its own label. */
const replyBlockOf = (article: HTMLElement) => article.querySelector('.border-l-2')

describe('ProductReviews store replies', () => {
  it('renders the reply under its own review only', () => {
    render(
      <ProductReviews
        {...base}
        reviews={[repliedReview(1, 'Спасибо за отзыв!'), review(2), repliedReview(3, 'Отвечаем по существу.')]}
      />,
    )

    const articles = screen.getAllByRole('article')
    expect(articles).toHaveLength(3)

    const first = replyBlockOf(articles[0])
    expect(first).toBeTruthy()
    expect(first?.textContent).toContain('Ответ магазина')
    expect(first?.textContent).toContain('Спасибо за отзыв!')

    // A review without a reply gets no block, no border and no empty label.
    expect(replyBlockOf(articles[1])).toBeNull()
    expect(articles[1].textContent).not.toContain('Ответ магазина')

    expect(replyBlockOf(articles[2])?.textContent).toContain('Отвечаем по существу.')
  })

  it('styles the reply as a compact note with a thin accent border, not a card', () => {
    render(<ProductReviews {...base} reviews={[repliedReview(1, 'Спасибо за отзыв!')]} />)

    const block = replyBlockOf(screen.getAllByRole('article')[0]) as HTMLElement
    expect(block.className).toContain('border-l-2')
    expect(block.className).toContain('border-primary')
    expect(block.className).toContain('pl-3')
    // No card chrome: the reply is marked by its border, not a surface of its own.
    expect(block.className).not.toContain('bg-surface')
    expect(block.className).not.toContain('rounded-2xl')
    expect(block.className).not.toContain('border-border')
  })

  it('marks the reply with the approved decorative cube asset instead of an icon font glyph', () => {
    render(<ProductReviews {...base} reviews={[repliedReview(1, 'Спасибо за отзыв!')]} />)

    const block = replyBlockOf(screen.getAllByRole('article')[0]) as HTMLElement
    const icon = block.querySelector('img') as HTMLImageElement
    expect(icon).toBeTruthy()
    // The approved project asset, not a generic icon component.
    expect(icon.getAttribute('src')).toContain('cube')
    // Decorative: it carries no information the label does not already state.
    expect(icon.getAttribute('alt')).toBe('')
    expect(icon.getAttribute('aria-hidden')).toBe('true')
    expect(icon.className).toContain('object-contain')
    expect(icon.className).toContain('shrink-0')
    expect(block.querySelector('svg')).toBeNull()
  })

  it('never puts a layout-changing margin on the measured reply paragraph', () => {
    render(<ProductReviews {...base} reviews={[repliedReview(1, 'Спасибо за отзыв!')]} />)

    const block = replyBlockOf(screen.getAllByRole('article')[0]) as HTMLElement
    const replyParagraph = Array.from(block.querySelectorAll('p'))
      .find(node => node.textContent === 'Спасибо за отзыв!') as HTMLElement
    expect(replyParagraph).toBeTruthy()
    // The paragraph is measured for the blur; a top margin would shift the text
    // away from the overlay that is positioned from the same origin.
    expect(replyParagraph.className).not.toMatch(/(^|\s)m[trblxy]?-/)
    expect(replyParagraph.className).not.toContain('mt-1')
    // The gap under the label is owned by the wrapper around the expandable body.
    const wrapper = replyParagraph.parentElement?.parentElement?.parentElement as HTMLElement
    expect(wrapper.className).toContain('mt-1')
  })

  it('shows the review date formatted in Moscow time, never the raw timestamp', () => {
    render(<ProductReviews {...base} reviews={[{ ...review(1), date: '2026-10-12T10:00:00Z' }]} />)

    const article = screen.getAllByRole('article')[0]
    // 10:00 UTC is 13:00 in Moscow; the ISO string, `T`, `Z` and seconds never render.
    expect(article.textContent).toContain('12.10.2026, 13:00')
    expect(article.textContent).not.toContain('2026-10-12T10:00:00Z')
    expect(article.textContent).not.toContain(':00:00')
  })

  it('omits the date instead of printing an unparsable timestamp', () => {
    render(<ProductReviews {...base} reviews={[{ ...review(1), date: 'не время' }]} />)

    const article = screen.getAllByRole('article')[0]
    expect(article.textContent).not.toContain('не время')
    expect(article.textContent).toContain('Клиент 1')
  })

  it('never renders an author, a timestamp or content that the API does not expose', () => {
    render(<ProductReviews {...base} reviews={[repliedReview(1, 'Спасибо за отзыв!')]} />)

    const block = replyBlockOf(screen.getAllByRole('article')[0]) as HTMLElement
    // Only the label and the reply text: the public contract has no reply date or author.
    expect(block.textContent).toBe('Ответ магазинаСпасибо за отзыв!')
  })

  it('treats a missing, null or whitespace-only reply as no reply', () => {
    render(
      <ProductReviews
        {...base}
        reviews={[repliedReview(1, null), repliedReview(2, undefined), repliedReview(3, ''), repliedReview(4, '   \n  ')]}
      />,
    )

    const articles = screen.getAllByRole('article')
    expect(articles).toHaveLength(4)
    expect(articles.every(article => replyBlockOf(article) === null)).toBe(true)
    expect(screen.queryByText('Ответ магазина')).toBeNull()
  })

  it('keeps review text and reply text independently expandable', () => {
    // jsdom has no layout, so a controlled height is what makes the text overflow.
    // Only the two measured properties are overridden; the rest of the computed
    // style stays real, because accessible-name computation reads it.
    const realGetComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
      const style = realGetComputedStyle(element, pseudo ?? undefined)
      return new Proxy(style, {
        get(target, property) {
          if (property === 'lineHeight') return '20px'
          if (property === 'fontSize') return '14px'
          const value = Reflect.get(target, property)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as CSSStyleDeclaration
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = this.tagName === 'P' ? 120 : 0
      return { x: 0, y: 0, top: 0, left: 0, right: 600, bottom: height, width: 600, height, toJSON: () => ({}) } as DOMRect
    })

    try {
      render(<ProductReviews {...base} reviews={[repliedReview(1, 'Длинный отзыв покупателя')]} />)

      const buttons = screen.getAllByRole('button', { name: 'Развернуть' })
      expect(buttons).toHaveLength(2)

      fireEvent.click(buttons[0])
      expect(buttons[0].textContent?.trim()).toBe('Свернуть')
      // The reply stays collapsed: its own state, not the review's.
      expect(buttons[1].textContent?.trim()).toBe('Развернуть')
      expect(buttons[1].getAttribute('aria-expanded')).toBe('false')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('shows no expansion control when neither body overflows', () => {
    render(<ProductReviews {...base} reviews={[repliedReview(1, 'Короткий ответ.')]} />)
    expect(screen.queryByRole('button', { name: 'Развернуть' })).toBeNull()
  })

  it('leaves a three-line review and its reply readable and controls only a fourth line', () => {
    // The reported defect: a body that is exactly three rendered lines must not be
    // clipped, blurred or given a button; a fourth line must earn one.
    const realGetComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
      const style = realGetComputedStyle(element, pseudo ?? undefined)
      return new Proxy(style, {
        get(target, property) {
          if (property === 'lineHeight') return '20px'
          if (property === 'fontSize') return '14px'
          const value = Reflect.get(target, property)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as CSSStyleDeclaration
    })
    let paragraphHeight = 60
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = this.tagName === 'P' ? paragraphHeight : 0
      return { x: 0, y: 0, top: 0, left: 0, right: 600, bottom: height, width: 600, height, toJSON: () => ({}) } as DOMRect
    })

    try {
      const { rerender } = render(
        <ProductReviews {...base} reviews={[{ ...repliedReview(1, 'Ответ магазина в три строки'), text: 'Отзыв в три строки' }]} />,
      )

      expect(screen.queryByRole('button', { name: 'Развернуть' })).toBeNull()
      // No decorative blur over either body.
      expect(document.querySelectorAll('article span[aria-hidden="true"]')).toHaveLength(0)
      // Nothing is clipped: both bodies keep their natural three-line height.
      const clips = Array.from(document.querySelectorAll('article p')).map(
        node => (node.parentElement as HTMLElement).style.maxHeight,
      )
      expect(clips.every(value => value === '')).toBe(true)

      paragraphHeight = 80
      rerender(
        <ProductReviews {...base} reviews={[{ ...repliedReview(1, 'Ответ магазина в четыре строки'), text: 'Отзыв в четыре строки' }]} />,
      )

      const buttons = screen.getAllByRole('button', { name: 'Развернуть' })
      expect(buttons).toHaveLength(2)
      expect(buttons.every(button => button.getAttribute('aria-expanded') === 'false')).toBe(true)
      expect(document.querySelectorAll('article span[aria-hidden="true"]')).toHaveLength(2)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('uses the English labels for the reply and the two controls', async () => {
    await act(async () => { await i18n.changeLanguage('en') })

    const realGetComputedStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element, pseudo?: string | null) => {
      const style = realGetComputedStyle(element, pseudo ?? undefined)
      return new Proxy(style, {
        get(target, property) {
          if (property === 'lineHeight') return '20px'
          if (property === 'fontSize') return '14px'
          const value = Reflect.get(target, property)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as CSSStyleDeclaration
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const height = this.tagName === 'P' ? 120 : 0
      return { x: 0, y: 0, top: 0, left: 0, right: 600, bottom: height, width: 600, height, toJSON: () => ({}) } as DOMRect
    })

    try {
      render(<ProductReviews {...base} reviews={[repliedReview(1, 'Отзыв покупателя')]} />)

      expect(screen.getByText('Store reply')).toBeTruthy()
      expect(screen.queryByText('Ответ магазина')).toBeNull()
      expect(screen.getAllByRole('button', { name: 'Expand' })).toHaveLength(2)

      fireEvent.click(screen.getAllByRole('button', { name: 'Expand' })[0])
      expect(screen.getAllByRole('button', { name: 'Collapse' })).toHaveLength(1)
    } finally {
      vi.restoreAllMocks()
      await act(async () => { await i18n.changeLanguage('ru') })
    }
  })

  it('shows the customer text and the store reply exactly as stored in English', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    const stored = {
      ...repliedReview(1, 'Спасибо за отзыв! Рады, что сборка подошла.'),
      text: 'Отличная видеокарта: тихая и быстрая, рекомендую.',
      author: 'Иван П.',
    }
    try {
      render(<ProductReviews {...base} reviews={[stored]} />)

      // The interface label is translated…
      expect(screen.getByText('Store reply')).toBeTruthy()
      // …while the review body and the store answer keep their stored wording.
      expect(screen.getByText(stored.text)).toBeTruthy()
      expect(screen.getByText('Спасибо за отзыв! Рады, что сборка подошла.')).toBeTruthy()
      expect(screen.getByText('Иван П.')).toBeTruthy()
    } finally {
      await act(async () => { await i18n.changeLanguage('ru') })
    }
  })
})

describe('ProductReviews author avatar', () => {
  it('keeps the review avatar on the shared initials and styling', () => {
    render(<ProductReviews {...base} reviews={[review(1, 'Олег Николаев')]} />)

    const avatar = screen.getByText('ОН')
    // The user avatar reuses this exact box: circle, primary-light fill, primary text.
    expect(avatar.className).toContain('h-10 w-10')
    expect(avatar.className).toContain('rounded-full')
    expect(avatar.className).toContain('bg-primary-light')
    expect(avatar.className).toContain('text-primary')
    expect(avatar.className).toContain('font-semibold')
  })

  it('shows one initial for a one-word author, from the shared helper', () => {
    render(<ProductReviews {...base} reviews={[review(1, 'DarkKnight')]} />)

    expect(screen.getByText('D')).toBeTruthy()
  })
})
