import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { AIProductCard } from './AIProductCard'
import { AIAnswerCard } from './AIAnswerCard'
import { AIBuildCard } from './AIBuildCard'
import { AIChangeCard } from './AIChangeCard'
import { CompatibilitySummary } from './CompatibilitySummary'
import type { BuildChangeSetModel, BuildProposalModel, ProductCardModel } from './types'

const product: ProductCardModel = {
  productId: 15,
  slug: 'gpu-15',
  name: 'Видеокарта Test RTX 15',
  categorySlug: 'gpu',
  categoryName: 'Видеокарты',
  productTypeName: 'Видеокарта',
  manufacturerName: 'TestBrand',
  imageUrl: '/media/gpu-15.jpg',
  priceRub: 74990,
  shortSpecs: ['12 ГБ', 'GDDR6X', 'PCIe'],
  isActive: true,
  availability: 'in_stock',
  stockQuantity: 4,
  productUrl: '/products/gpu-15',
}

const proposal: BuildProposalModel = {
  proposalId: 'p-1',
  title: 'Предложенная конфигурация',
  reason: 'Подбор по бюджету.',
  items: [
    { slot: 'cpu', productId: null, product: null },
    { slot: 'mobo', productId: null, product: null },
    { slot: 'gpu', productId: 15, product },
    { slot: 'ram', productId: null, product: null },
    { slot: 'storage', productId: null, product: null },
    { slot: 'psu', productId: null, product: null },
    { slot: 'case', productId: null, product: null },
    { slot: 'cooling', productId: null, product: null },
  ],
  missingSlots: ['cpu', 'mobo', 'ram', 'storage', 'psu', 'case', 'cooling'],
  totalPriceRub: 74990,
  compatibility: {
    overallStatus: 'unknown',
    items: [],
    checkedProductIds: [15],
    source: 'backend',
  },
  baselineSignature: 'cpu:-|mobo:-|gpu:-|ram:-|storage:-|psu:-|case:-|cooling:-',
  applyMode: 'fill_empty',
  editingBuildId: null,
}

const changeset: BuildChangeSetModel = {
  proposalId: 'c-1',
  title: 'Замена видеокарты',
  reason: 'Более подходящая по бюджету.',
  baselineSignature: 'sig',
  changes: [
    {
      slot: 'gpu',
      operation: 'replace',
      oldProductId: 14,
      newProductId: 15,
      oldProduct: { ...product, productId: 14, name: 'Старая видеокарта' },
      newProduct: product,
      reason: '',
    },
  ],
  totalBefore: 90000,
  totalAfter: 74990,
  compatibility: null,
  reversalOf: null,
  applyMode: 'review_replacements',
}

function renderWithProviders(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => cleanup())

describe('AI product card', () => {
  it('renders the real photo, category, clamped name, specs, price and product link', () => {
    renderWithProviders(<AIProductCard product={product} />)
    const link = screen.getByTestId('ai-product-card-15')
    expect(link.getAttribute('href')).toBe('/products/gpu-15')
    const image = screen.getByRole('img', { name: 'Видеокарта Test RTX 15' }) as HTMLImageElement
    expect(image.getAttribute('src')).toBe('/media/gpu-15.jpg')
    expect(screen.getByText('Видеокарты')).toBeTruthy()
    expect(screen.getByText('Видеокарта Test RTX 15')).toBeTruthy()
    expect(screen.getByText('12 ГБ · GDDR6X · PCIe')).toBeTruthy()
    expect(link.textContent).toMatch(/74/)
    expect(screen.getByText('В наличии')).toBeTruthy()
    // No fabricated demo content.
    expect(link.textContent).not.toContain('Demo')
    expect(link.textContent).not.toContain('Цена из каталога')
  })

  it('shows an honest placeholder when the photo fails to load', () => {
    renderWithProviders(<AIProductCard product={product} />)
    const image = screen.getByRole('img', { name: 'Видеокарта Test RTX 15' })
    fireEvent.error(image)
    expect(screen.getByText('Фото товара')).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Видеокарта Test RTX 15' })).toBeNull()
  })
})

describe('AI build proposal card', () => {
  it('is visible by default with all eight slots, total, compatibility and apply action', () => {
    renderWithProviders(<AIBuildCard proposal={proposal} text="Пояснение ассистента." />)
    expect(screen.getByTestId('ai-build-proposal')).toBeTruthy()
    expect(screen.getByText('Предложенная конфигурация')).toBeTruthy()
    expect(screen.getByText('Пояснение ассистента.')).toBeTruthy()
    expect(screen.getByText('Видеокарта Test RTX 15')).toBeTruthy()
    // Eight named slots are always listed.
    expect(screen.getByText('Процессор')).toBeTruthy()
    expect(screen.getByText('Материнская плата')).toBeTruthy()
    expect(screen.getByText('Блок питания')).toBeTruthy()
    expect(screen.getByText('Охлаждение')).toBeTruthy()
    expect(screen.getByText('Итого')).toBeTruthy()
    expect(screen.getByText('Неизвестно')).toBeTruthy()
    expect(screen.getByText(/Проверено сервером/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Применить конфигурацию' })).toBeTruthy()
    expect(screen.queryByText('Посмотреть вариант')).toBeNull()
    expect(screen.queryByText(/Демонстрационные данные/)).toBeNull()
  })

  it('states explicitly when compatibility was not checked', () => {
    renderWithProviders(<AIBuildCard proposal={{ ...proposal, compatibility: null }} />)
    expect(screen.getByText('Совместимость не проверялась.')).toBeTruthy()
    expect(screen.queryByText('Совместимо')).toBeNull()
  })

  it('never claims a compatible verdict when the backend returned unknown', () => {
    renderWithProviders(
      <CompatibilitySummary
        report={{ overallStatus: 'unknown', items: [], checkedProductIds: [15], source: 'backend' }}
      />,
    )
    expect(screen.getByText('Неизвестно')).toBeTruthy()
    expect(screen.queryByText('Совместимо')).toBeNull()
  })

  it('shows unavailable metadata as occupied, never as an empty slot or removal', () => {
    const proposalWithIdOnly: BuildProposalModel = {
      ...proposal,
      items: proposal.items.map((item) =>
        item.slot === 'gpu' ? { slot: 'gpu', productId: 15, product: null } : item,
      ),
    }
    renderWithProviders(<AIBuildCard proposal={proposalWithIdOnly} />)
    const gpuRow = screen.getByText('Видеокарта').closest('li')
    expect(gpuRow?.textContent).toContain('Товар недоступен')
    expect(gpuRow?.textContent).not.toContain('Не выбран')
    expect(screen.getAllByText('Не выбран')).toHaveLength(7)
    expect(screen.getByRole('button', { name: 'Применить конфигурацию' })).toBeTruthy()
  })
})

describe('AI answer card', () => {
  it('renders identity, card surface and safe Markdown body', () => {
    const { container } = renderWithProviders(
      <AIAnswerCard text={'Для 1440p важнее **видеокарта**.\n\n- Процессор\n- Память'} />,
    )
    const card = screen.getByTestId('ai-answer-card')
    expect(card.className).toContain('pc-ai-answer')
    expect(screen.getByText('PC Builder AI')).toBeTruthy()
    expect(container.querySelector('strong')?.textContent).toBe('видеокарта')
    expect(container.querySelectorAll('.pc-ai-md__ul li')).toHaveLength(2)
    expect(card.textContent).not.toContain('**')
  })
})

describe('AI change set card', () => {
  it('shows before/after products, totals and the apply-changes action', () => {
    renderWithProviders(<AIChangeCard changeset={changeset} />)
    expect(screen.getByText('Замена видеокарты')).toBeTruthy()
    expect(screen.getByText('Старая видеокарта')).toBeTruthy()
    expect(screen.getByText('Видеокарта Test RTX 15')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Применить изменения' })).toBeTruthy()
    expect(screen.getByText('Совместимость не проверялась.')).toBeTruthy()
  })
})
