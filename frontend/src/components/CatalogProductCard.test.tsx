import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { ReactElement } from 'react'
import { render } from '../test-utils'
import { i18n } from '../i18n'
import { useAccountStore } from '../stores/accountStore'
import { useUIStore } from '../stores/uiStore'
import type { Product, ProductCharacteristic } from '../data/product'
import { CatalogProductCard } from './CatalogProductCard'

/** One structured characteristic as the catalogue card consumes it. */
function characteristic(
  code: string,
  displayValue: string,
  name = code,
  option?: string,
): ProductCharacteristic {
  return {
    code,
    name,
    dataType: 'string',
    editor: 'select',
    unit: null,
    value: displayValue,
    options: option ? [{ optionId: 1, value: option, quantity: 1 }] : undefined,
    displayValue,
    showInShort: true,
    showInDetails: true,
  }
}

/** A product with only the fields the card reads, so the fixture stays readable. */
function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    slug: 'test-product',
    name: 'Тестовый товар',
    category: 'Видеокарты',
    type: 'Игровая',
    rating: 4.6,
    reviewCount: 0,
    addedAt: '2026-01-01',
    manufacturer: 'Demo',
    price: 100000,
    image: '/placeholder.jpg',
    specs: [],
    shortSpecs: [],
    characteristics: [],
    ...overrides,
  }
}

function renderCard(ui: ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>)
}

/** The card content column: the only flex column with padding inside the article. */
function contentOf(card: HTMLElement): HTMLElement {
  const content = [...card.children].find(
    (node) => node.tagName === 'DIV' && /(^| )p-2\.5( |$)|(^| )p-3( |$)/.test(node.className),
  )
  if (!content) throw new Error('card content column missing')
  return content as HTMLElement
}

const hasClass = (node: Element | null | undefined, name: string) =>
  // `getAttribute` is used so SVG children (whose `className` is not a string) read the same way.
  (node?.getAttribute('class') ?? '').split(/\s+/).includes(name)

const nameOf = (card: HTMLElement) =>
  [...card.querySelectorAll('p')].find((node) => hasClass(node, 'line-clamp-2')) as HTMLElement | undefined

/** The single flexible distribution column of the card. */
function groupOf(content: HTMLElement): HTMLElement {
  const group = [...content.children].find((node) => hasClass(node, 'justify-between'))
  if (!group) throw new Error('distribution group missing')
  return group as HTMLElement
}

/** The block that holds the two characteristic lines. */
function charsOf(card: HTMLElement): HTMLElement {
  const block = card.querySelector('.min-h-\\[2rem\\]')
  if (!block) throw new Error('characteristics block missing')
  return block as HTMLElement
}

function ratingOf(content: HTMLElement): HTMLElement {
  const rating = [...content.querySelectorAll('div')].find((node) => hasClass(node, 'min-h-5') && node.textContent?.includes('★'))
  if (!rating) throw new Error('rating row missing')
  return rating
}

function priceOf(content: HTMLElement): HTMLElement {
  const price = [...content.querySelectorAll('p')].find((node) => hasClass(node, 'text-sm') && hasClass(node, 'font-bold'))
  if (!price) throw new Error('price row missing')
  return price
}

/** Describes what the flexible column is made of, independently of class names. */
function columnStructure(group: HTMLElement): string[] {
  return [...group.children].map((node) => {
    if ([...node.classList].includes('line-clamp-2')) return 'title'
    if ([...node.classList].includes('min-h-[2rem]')) return 'characteristics'
    if ([...node.classList].includes('min-h-5')) return 'rating'
    return `other:${node.tagName}`
  })
}

beforeEach(() => {
  useAccountStore.setState({ accounts: {}, activeAccountId: null })
  useUIStore.setState({ authModalOpen: false })
})
afterEach(async () => {
  cleanup()
  await act(async () => { await i18n.changeLanguage('ru') })
})

describe('CatalogProductCard — catalogue layout', () => {
  it('keeps the title, the characteristics and the rating in one flexible column, in that order', () => {
    const card = product({ name: 'AMD Ryzen 5 7600X', characteristics: [characteristic('socket', 'AM5'), characteristic('cores', '6 ядер')] })
    const { container } = renderCard(<CatalogProductCard product={card} />)
    const article = container.querySelector('article') as HTMLElement
    const content = contentOf(article)
    const group = groupOf(content)

    // One flex column owns all three rows and distributes the free space between them.
    expect(hasClass(group, 'flex-col')).toBe(true)
    expect(hasClass(group, 'flex-1')).toBe(true)
    const children = [...group.children]
    expect(children).toHaveLength(3)
    expect(children[0]).toBe(nameOf(article))
    expect(children[0].textContent).toBe('AMD Ryzen 5 7600X')
    expect(children[1]).toBe(charsOf(article))
    expect(children[1].textContent).toContain('AM5')
    expect(children[1].textContent).toContain('6 ядер')
    // The rating closes the column, so the distribution anchors it to the column's bottom edge.
    expect(children[2]).toBe(ratingOf(content))
    expect(children[2].textContent).toContain('★')
    expect(hasClass(children[2], 'mt-auto')).toBe(false)
    // No fixed title height may reserve space that the distribution is supposed to share.
    expect(hasClass(children[0], 'line-clamp-2')).toBe(true)
    expect([...children[0].classList].some((name) => name.startsWith('min-h-'))).toBe(false)
    // The column itself keeps the height the name/characteristics/rating block always
    // occupied (the title's old 2.5rem reservation moved onto the column), so the fixed
    // price/cart rows below it keep their coordinates — verified in Chromium.
    expect(hasClass(group, 'min-h-[6.25rem]')).toBe(true)

    // The price and the cart action stay outside the column, after it, in their old places.
    const price = priceOf(content)
    const button = content.querySelector('button') as HTMLElement
    expect(group.contains(price)).toBe(false)
    expect(group.contains(button)).toBe(false)
    const order = [...content.children]
    expect(order).toHaveLength(4) // category, distribution column, price, cart
    expect(order.indexOf(group)).toBe(1)
    expect(order.indexOf(price)).toBe(2)
    expect(order.indexOf(button)).toBe(3)
  })

  it('leaves more free space for a one-line title than for a two-line title', () => {
    const shortName = product({ name: 'AMD Ryzen 5 7600X', characteristics: [characteristic('socket', 'AM5'), characteristic('cores', '6 ядер')] })
    const longName = product({ id: 2, slug: 'long', name: 'MSI GeForce RTX 4070 SUPER Gaming X Slim 12G', characteristics: [characteristic('gpu_model', 'GeForce RTX 4070 SUPER'), characteristic('vram_gb', '12 ГБ')] })
    const { container } = renderCard(<><CatalogProductCard product={shortName} /><CatalogProductCard product={longName} /></>)
    const [short, long] = [...container.querySelectorAll('article')] as HTMLElement[]

    // Both cards distribute the same three rows, so the only difference is how much
    // of the free space the title itself takes: none is reserved up front.
    for (const card of [short, long]) {
      const content = contentOf(card)
      const group = groupOf(content)
      const name = nameOf(card) as HTMLElement
      expect(columnStructure(group)).toEqual(['title', 'characteristics', 'rating'])
      expect(name).toBe(group.children[0])
      expect(name.childElementCount).toBe(0) // a single text block, no placeholder lines
      expect(hasClass(name, 'line-clamp-2')).toBe(true)
      expect([...name.classList].some((cls) => cls.startsWith('min-h-'))).toBe(false)
      // The bottom rows keep their place in the card regardless of the title length.
      const order = [...content.children]
      expect(order.indexOf(group)).toBe(1)
      expect(hasClass(order[order.length - 1], 'h-8')).toBe(true)
      expect(hasClass(order[order.length - 2], 'whitespace-nowrap')).toBe(true)
    }

    // Exactly the two real characteristics — no empty rows stand in for a shorter name.
    for (const card of [short, long]) {
      const lines = [...card.querySelectorAll('p')].filter((node) => hasClass(node, 'truncate') && !hasClass(node, 'mb-0.5'))
      expect(lines.map((node) => node.textContent)).toEqual(card === short ? ['AM5', '6 ядер'] : ['GeForce RTX 4070 SUPER', '12 ГБ'])
      expect(lines.every((node) => node.textContent !== '')).toBe(true)
    }
    expect(short.textContent).not.toMatch(/^\s*$/)
    expect(nameOf(short)?.textContent).toBe('AMD Ryzen 5 7600X')
    expect(nameOf(long)?.textContent).toBe('MSI GeForce RTX 4070 SUPER Gaming X Slim 12G')
  })

  it('renders zero, one or two characteristics without inventing values', () => {
    const { container } = renderCard(
      <>
        <CatalogProductCard product={product({ id: 1, slug: 'none' })} />
        <CatalogProductCard product={product({ id: 2, slug: 'one', characteristics: [characteristic('socket', 'AM5')] })} />
        <CatalogProductCard product={product({ id: 3, slug: 'two', characteristics: [characteristic('socket', 'AM5'), characteristic('cores', '6 ядер'), characteristic('threads', '12 потоков')] })} />
      </>,
    )
    const [none, one, two] = [...container.querySelectorAll('article')] as HTMLElement[]
    const blockOf = (card: HTMLElement) => card.querySelector('.min-h-\\[2rem\\]') as HTMLElement

    // A product without characteristics keeps the reserved block but shows nothing.
    expect(blockOf(none).textContent).toBe('')
    expect(blockOf(none).querySelectorAll('p')).toHaveLength(0)
    expect(blockOf(one).querySelectorAll('p')).toHaveLength(1)
    // `characteristicLines(..., { limit: 2 })` never exceeds the two presented lines.
    expect([...blockOf(two).querySelectorAll('p')].map((node) => node.textContent)).toEqual(['AM5', '6 ядер'])
  })

  it('keeps the two-line characteristic presentation and the anchored rate/price/cart structure', () => {
    const long = 'am4, am5, LGA1150, LGA1151, LGA1155, LGA1200, LGA1700, LGA1851, LGA2011, LGA2011-v3, LGA2066'
    const card = product({ name: 'DeepCool AK620', characteristics: [characteristic('cooling_type', 'Воздушное'), characteristic('supported_sockets', long)] })
    const { container } = renderCard(<CatalogProductCard product={card} />)
    const article = container.querySelector('article') as HTMLElement
    const content = contentOf(article)
    const lines = [...article.querySelectorAll('p')].filter((node) => hasClass(node, 'truncate') && !hasClass(node, 'mb-0.5'))

    // Each characteristic stays a single truncated line carrying its full text.
    expect(lines).toHaveLength(2)
    expect(lines[1].textContent).toBe(long)
    expect(lines[1].getAttribute('title')).toBe(long)

    const price = priceOf(content)
    const button = content.querySelector('button') as HTMLElement
    const rating = ratingOf(content)
    expect(hasClass(price, 'mt-1')).toBe(true)
    expect(hasClass(price, 'mb-1.5')).toBe(true)
    expect(hasClass(button, 'w-full')).toBe(true)
    expect(hasClass(button, 'h-8')).toBe(true)
    // DOM order of the anchored bottom block never changes: the rating closes the
    // flexible column, the price and the cart action follow it outside the column.
    const order = [...content.children]
    expect(groupOf(content).contains(rating)).toBe(true)
    expect(order.indexOf(groupOf(content))).toBeLessThan(order.indexOf(price))
    expect(order.indexOf(price)).toBeLessThan(order.indexOf(button))
  })

  it('never applies the carousel fade to the catalogue characteristics', () => {
    const card = product({ characteristics: [characteristic('socket', 'AM5'), characteristic('cores', '6 ядер')] })
    const { container } = renderCard(<CatalogProductCard product={card} />)
    expect(container.querySelector('[class*="mask-r-from"]')).toBeNull()
  })
})

describe('CatalogProductCard — six-column scaling', () => {
  /** Every catalogue-only `xl:` measurement, keyed by the element that owns it. */
  const scaled = (productFixture: Product, variant?: 'catalog' | 'carousel') => {
    const { container } = renderCard(<CatalogProductCard product={productFixture} variant={variant} />)
    const article = container.querySelector('article') as HTMLElement
    const content = contentOf(article)
    const group = groupOf(content)
    const price = [...content.querySelectorAll('p')].find(node => hasClass(node, 'text-sm') && hasClass(node, 'font-bold')) as HTMLElement
    const button = content.querySelector('button') as HTMLElement
    return {
      image: article.children[1].querySelector('img') as HTMLElement,
      content,
      category: [...content.querySelectorAll('p')].find(node => hasClass(node, 'truncate') && hasClass(node, 'text-text-muted')) as HTMLElement,
      group,
      title: group.children[0] as HTMLElement,
      characteristics: group.children[1] as HTMLElement,
      rating: group.children[2] as HTMLElement,
      price,
      button,
      icon: button.querySelector('svg') as unknown as HTMLElement,
    }
  }

  const card = () => product({ name: 'AMD Ryzen 5 7600X', characteristics: [characteristic('socket', 'AM5'), characteristic('cores', '6 ядер')] })

  it('scales every fixed measurement of the catalogue card by k ≈ 1.178 at xl', () => {
    const nodes = scaled(card())

    // k = 204.6667 / 173.7143 (six columns instead of seven at the 1288px shell).
    for (const [node, classNames] of [
      [nodes.content, ['xl:p-[11.78px]']],            // 10px padding
      [nodes.image, ['xl:p-[9.43px]']],               // 8px image padding
      [nodes.category, ['xl:mb-[2.36px]', 'xl:text-[12.96px]']], // 2px / 11px
      [nodes.group, ['xl:min-h-[117.82px]']],         // 100px reserved block
      [nodes.title, ['xl:mb-[4.71px]', 'xl:text-[14.14px]']],    // 4px / 12px
      [nodes.characteristics, ['xl:mb-[4.71px]', 'xl:min-h-[37.7px]', 'xl:text-[12.96px]', 'xl:leading-[18.85px]']],
      [nodes.rating, ['xl:min-h-[23.56px]', 'xl:gap-[4.71px]', 'xl:text-[12.96px]']],
      [nodes.price, ['xl:mt-[4.71px]', 'xl:mb-[7.07px]', 'xl:text-[16.49px]']],   // 4px / 6px / 14px
      [nodes.button, ['xl:h-[37.7px]']],              // 32px action
      [nodes.icon, ['xl:h-[18.85px]', 'xl:w-[18.85px]']], // 16px icon
    ] as Array<[HTMLElement, string[]]>) {
      for (const className of classNames) {
        expect(hasClass(node, className)).toBe(true)
      }
    }
  })

  it('keeps the untouched base measurements so smaller breakpoints do not move', () => {
    const nodes = scaled(card())

    expect(hasClass(nodes.content, 'p-2.5')).toBe(true)
    expect(hasClass(nodes.image, 'p-2')).toBe(true)
    expect(hasClass(nodes.group, 'min-h-[6.25rem]')).toBe(true)
    expect(hasClass(nodes.title, 'text-xs')).toBe(true)
    expect(hasClass(nodes.characteristics, 'min-h-[2rem]')).toBe(true)
    expect(hasClass(nodes.rating, 'min-h-5')).toBe(true)
    expect(hasClass(nodes.price, 'text-sm')).toBe(true)
    expect(hasClass(nodes.button, 'h-8')).toBe(true)
    expect(hasClass(nodes.icon, 'h-4')).toBe(true)
  })

  it('never scales the carousel variant', () => {
    const nodes = scaled(card(), 'carousel')
    const article = nodes.content.closest('article') as HTMLElement
    const xlClasses = [...article.querySelectorAll('*')].flatMap(node => [...node.classList].filter(name => name.startsWith('xl:')))

    expect(xlClasses).toEqual([])
    // The carousel's own measurements are unchanged.
    expect(hasClass(nodes.content, 'p-3')).toBe(true)
    expect(hasClass(nodes.group, 'min-h-[2.75rem]')).toBe(true)
    expect(hasClass(nodes.button, 'h-8')).toBe(true)
    expect(hasClass(nodes.button, 'w-8')).toBe(true)
  })

  it('keeps the catalogue order and the price outside the characteristics block while scaled', () => {
    const nodes = scaled(card())
    const order = [...nodes.content.children]

    expect(order).toHaveLength(4) // category, distribution column, price, cart
    expect(order.indexOf(nodes.group)).toBe(1)
    expect(order.indexOf(nodes.price)).toBe(2)
    expect(order.indexOf(nodes.button)).toBe(3)
    // The two characteristics keep their place between the name and the rating.
    expect(columnStructure(nodes.group)).toEqual(['title', 'characteristics', 'rating'])
    expect(nodes.characteristics.contains(nodes.price)).toBe(false)
    // The stretched details link and the cart stacking stay intact.
    expect(hasClass(nodes.content.previousElementSibling?.previousElementSibling as HTMLElement, 'z-10')).toBe(true)
    expect(hasClass(nodes.button, 'z-20')).toBe(true)
    expect(nodes.title.getAttribute('title')).toBe('AMD Ryzen 5 7600X')
    expect(hasClass(nodes.price, 'whitespace-nowrap')).toBe(true)
    for (const line of nodes.characteristics.querySelectorAll('p')) {
      expect(hasClass(line, 'truncate')).toBe(true)
    }
  })
})

describe('CatalogProductCard — prebuilt media presentation', () => {
  const mediaOf = (article: HTMLElement) => article.children[1] as HTMLElement
  const frameOf = (article: HTMLElement) => mediaOf(article).querySelector(':scope > span')
  const imageOf = (article: HTMLElement) => mediaOf(article).querySelector('img') as HTMLImageElement
  const articleIn = (container: HTMLElement) => container.querySelector('article') as HTMLElement

  it('presents a prebuilt product in a real 3:2 frame inside the 4:3 slot', () => {
    const { container } = renderCard(<CatalogProductCard product={product({ categorySlug: 'prebuilt', category: 'Готовые сборки' })} />)
    const article = articleIn(container)
    const frame = frameOf(article) as HTMLElement

    // The shared slot keeps its height, so a mixed row still starts its content block
    // at the same y position on every card.
    expect(hasClass(mediaOf(article), 'aspect-[4/3]')).toBe(true)
    expect(frame).toBeTruthy()
    expect(hasClass(frame, 'aspect-[3/2]')).toBe(true)
    expect(hasClass(frame, 'w-full')).toBe(true)
    const image = imageOf(article)
    expect(frame.contains(image)).toBe(true)
    expect(hasClass(image, 'object-contain')).toBe(true)
    expect(hasClass(image, 'object-cover')).toBe(false)
    // No inner padding: the 3:2 picture fills its own 3:2 frame exactly.
    expect(hasClass(image, 'p-2')).toBe(false)
    expect(hasClass(image, 'xl:p-[9.43px]')).toBe(false)
  })

  it('keeps the 4:3 padded picture for a component product', () => {
    const { container } = renderCard(<CatalogProductCard product={product({ categorySlug: 'gpu' })} />)
    const article = articleIn(container)

    expect(hasClass(mediaOf(article), 'aspect-[4/3]')).toBe(true)
    expect(frameOf(article)).toBeNull()
    const image = imageOf(article)
    expect(hasClass(image, 'object-contain')).toBe(true)
    expect(hasClass(image, 'p-2')).toBe(true)
    expect(hasClass(image, 'xl:p-[9.43px]')).toBe(true)
  })

  it('classifies by slug first and never by a marketing model name', () => {
    // A slug-less fixture falls back to the stored category name.
    const legacy = renderCard(<CatalogProductCard product={product({ category: 'Готовые сборки' })} />)
    expect(frameOf(articleIn(legacy.container))).toBeTruthy()

    // A “Gaming PC” name in an ordinary category stays a 4:3 card.
    const gpu = renderCard(<CatalogProductCard product={product({ categorySlug: 'gpu', category: 'Видеокарты', name: 'Gaming PC RTX 4070' })} />)
    expect(frameOf(articleIn(gpu.container))).toBeNull()
  })

  it('keeps the carousel card geometry while giving prebuilts the 3:2 frame', () => {
    const { container } = renderCard(
      <CatalogProductCard product={product({ categorySlug: 'prebuilt', category: 'Готовые сборки' })} variant="carousel" />,
    )
    const article = articleIn(container)
    const content = contentOf(article)

    // Only the inner media varies; the compact card's own measurements do not move.
    expect(frameOf(article)).toBeTruthy()
    expect(hasClass(mediaOf(article), 'aspect-[4/3]')).toBe(true)
    expect(hasClass(content, 'p-3')).toBe(true)
    expect(hasClass(groupOf(content), 'min-h-[2.75rem]')).toBe(true)
    // No catalogue-only XL class may leak into the carousel variant.
    const xlClasses = [...article.querySelectorAll('*')].flatMap(node => [...node.classList].filter(name => name.startsWith('xl:')))
    expect(xlClasses).toEqual([])
  })

  it('keeps the media placeholder and the bottom rows aligned for prebuilts', () => {
    const { container } = renderCard(<CatalogProductCard product={product({ categorySlug: 'prebuilt', category: 'Готовые сборки' })} />)
    const article = articleIn(container)
    const content = contentOf(article)

    expect(mediaOf(article).querySelector('[data-slot="skeleton"]')).toBeTruthy()
    const order = [...content.children]
    expect(order).toHaveLength(4)
    // Price and cart action keep their anchored place outside the distribution column.
    expect(hasClass(order[2], 'whitespace-nowrap')).toBe(true)
    expect(hasClass(order[3], 'w-full')).toBe(true)
    expect(hasClass(order[3], 'z-20')).toBe(true)
  })
})

describe('CatalogProductCard — similar-products carousel', () => {
  it('shows a single characteristic without a separator', () => {
    const card = product({ name: 'AMD Ryzen 5 7600X', characteristics: [characteristic('socket', 'AM5')] })
    const { container } = renderCard(<CatalogProductCard product={card} variant="carousel" />)
    const article = container.querySelector('article') as HTMLElement
    const line = article.querySelector('[class*="mask-r-from"]') as HTMLElement

    expect(line.textContent).toBe('AM5')
    expect(line.textContent).not.toContain('•')
    expect(line.querySelector('span')).toBeNull()
  })

  it('joins two characteristics on one line with a bold middle bullet', () => {
    const card = product({ name: 'AMD Ryzen 7 7800X3D', characteristics: [characteristic('cpu_description', 'Ryzen 7 7800X3D'), characteristic('gpu_model', 'RTX 4070')] })
    const { container } = renderCard(<CatalogProductCard product={card} variant="carousel" />)
    const article = container.querySelector('article') as HTMLElement
    const line = article.querySelector('[class*="mask-r-from"]') as HTMLElement
    const bullet = line.querySelector('span') as HTMLElement

    expect(line.textContent).toBe('Ryzen 7 7800X3D • RTX 4070')
    expect(bullet.textContent?.trim()).toBe('•')
    expect(hasClass(bullet, 'font-bold')).toBe(true)
    // One visible line: the text never wraps and is clipped instead of ellipsised.
    expect(hasClass(line, 'whitespace-nowrap')).toBe(true)
    expect(hasClass(line, 'overflow-hidden')).toBe(true)
    expect(hasClass(line, 'truncate')).toBe(false)
  })

  it('clips a long line with a right-edge mask inside the card text area only', () => {
    const long = 'am4, am5, LGA1150, LGA1151, LGA1155, LGA1200, LGA1700, LGA1851, LGA2011, LGA2011-v3, LGA2066'
    const card = product({ name: 'DeepCool AK620', characteristics: [characteristic('cooling_type', 'Воздушное'), characteristic('supported_sockets', long)] })
    const { container } = renderCard(<CatalogProductCard product={card} variant="carousel" />)
    const article = container.querySelector('article') as HTMLElement
    const line = article.querySelector('[class*="mask-r-from"]') as HTMLElement
    const masked = [...container.querySelectorAll('[class*="mask-r-from"]')]

    // The mask sits on the characteristics line itself, never on the card or its image.
    expect(masked).toHaveLength(1)
    expect(masked[0]).toBe(line)
    expect(hasClass(line, 'mask-r-from-85%')).toBe(true)
    expect(hasClass(article, 'mask-r-from-85%')).toBe(false)
    expect(line.closest('article')).toBe(article)
    expect(line.closest('[class*="aspect-[4/3]"]')).toBeNull()
    expect(line.getAttribute('title')).toBe(`Воздушное • ${long}`)
  })

  it('keeps the bottom rows aligned when no characteristics exist', () => {
    const card = product({ name: 'AMD Ryzen 5 7600X' })
    const { container } = renderCard(<CatalogProductCard product={card} variant="carousel" />)
    const article = container.querySelector('article') as HTMLElement
    const content = contentOf(article)
    const group = [...content.children].find((node) => hasClass(node, 'justify-between')) as HTMLElement

    expect(container.querySelector('[class*="mask-r-from"]')).toBeNull()
    expect(group.textContent).toBe('AMD Ryzen 5 7600X')
    // The reserved block (and therefore the rating/price/cart rows) is unchanged.
    expect(hasClass(group, 'min-h-[2.75rem]')).toBe(true)
    expect(hasClass(group, 'mb-1.5')).toBe(true)
    expect(content.children.length).toBe(3)
    // The rating stays outside the compact block and keeps its own `mt-auto` anchoring.
    const rating = ratingOf(content)
    expect(group.contains(rating)).toBe(false)
    expect(hasClass(rating, 'mt-auto')).toBe(true)
  })

  it('keeps card navigation and the cart action working', () => {
    const card = product({ name: 'AMD Ryzen 5 7600X', characteristics: [characteristic('socket', 'AM5')] })
    const { container } = renderCard(<CatalogProductCard product={card} variant="carousel" />)
    const article = container.querySelector('article') as HTMLElement

    expect(within(article).getByRole('link').getAttribute('href')).toBe('/products/test-product')
    fireEvent.click(within(article).getByRole('button', { name: 'Добавить в корзину: AMD Ryzen 5 7600X' }))
    expect(useUIStore.getState().authModalOpen).toBe(true)
  })

  it('renders the characteristics through the existing localization for the active language', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    const card = product({ name: 'Fractal Design North', characteristics: [characteristic('color', 'Чёрный', 'Цвет', 'Чёрный'), characteristic('form_factor', 'ATX')] })
    const { container } = renderCard(<CatalogProductCard product={card} variant="carousel" />)
    const line = container.querySelector('[class*="mask-r-from"]') as HTMLElement

    expect(line.textContent).toBe('Black • ATX')
  })

  it('shows the product name exactly as stored while the category is localized', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    // The seeded catalogue stores Russian names; the interface language translates the
    // taxonomy, never the product name itself.
    const card = product({ name: 'Игровой ПК RTX 4070 SUPER', category: 'Готовые сборки' })
    const { container } = renderCard(<CatalogProductCard product={card} />)
    const article = container.querySelector('article') as HTMLElement

    expect(article.textContent).toContain('Игровой ПК RTX 4070 SUPER')
    expect(article.textContent).not.toContain('Gaming PC RTX')
    // The category reference label is still translated.
    expect(article.textContent).toContain('Prebuilt PCs')
    // Accessible names keep the stored product name too.
    expect(within(article).getByRole('link').getAttribute('aria-label')).toBe('View details: Игровой ПК RTX 4070 SUPER')
  })
})
