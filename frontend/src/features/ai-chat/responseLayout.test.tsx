import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { AIChatMessages, AssistantMessage } from './AIChatMessages'
import type {
  AgentActivity,
  BuildChangeSetModel,
  BuildProposalModel,
  ChatMessage,
  ProductCardModel,
} from './types'

const product: ProductCardModel = {
  productId: 8,
  slug: 'wd-black-sn850x-2tb',
  name: 'WD Black SN850X 2 ТБ',
  categorySlug: 'storage',
  categoryName: 'Накопители',
  productTypeName: 'SSD',
  manufacturerName: 'WD',
  imageUrl: '/media/wd.jpg',
  priceRub: 16990,
  shortSpecs: ['2 ТБ', 'NVMe'],
  isActive: true,
  availability: 'in_stock',
  stockQuantity: 4,
  productUrl: '/products/wd-black-sn850x-2tb',
}

const samsung: ProductCardModel = {
  ...product,
  productId: 4,
  slug: 'samsung-990-pro-1tb',
  name: 'Samsung 990 PRO 1 ТБ',
  manufacturerName: 'Samsung',
  priceRub: 11990,
  imageUrl: '/media/samsung.jpg',
  productUrl: '/products/samsung-990-pro-1tb',
}

const activities: AgentActivity[] = [
  { id: 'a1', agent: 'catalog', state: 'completed' },
  { id: 'a2', agent: 'builder', state: 'completed' },
]

const proposal: BuildProposalModel = {
  proposalId: 'p-1',
  title: 'Предложенная конфигурация',
  reason: 'Замена накопителя.',
  items: [
    { slot: 'cpu', productId: null, product: null },
    { slot: 'mobo', productId: null, product: null },
    { slot: 'gpu', productId: null, product: null },
    { slot: 'ram', productId: null, product: null },
    { slot: 'storage', productId: 8, product },
    { slot: 'psu', productId: null, product: null },
    { slot: 'case', productId: null, product: null },
    { slot: 'cooling', productId: null, product: null },
  ],
  missingSlots: ['cpu', 'mobo', 'gpu', 'ram', 'psu', 'case', 'cooling'],
  totalPriceRub: 93930,
  compatibility: {
    overallStatus: 'unknown',
    items: [],
    checkedProductIds: [8],
    source: 'backend',
    checked: true,
    complete: false,
    missingSlots: ['gpu'],
  },
  baselineSignature: 'sig-1',
  applyMode: 'review_replacements',
  editingBuildId: null,
  operation: 'modify_slots',
  allowedSlots: ['storage'],
  removalAllowed: false,
}

const changeset: BuildChangeSetModel = {
  proposalId: 'c-1',
  title: 'Замена накопителя',
  reason: '',
  baselineSignature: 'sig-1',
  changes: [
    {
      slot: 'storage',
      operation: 'replace',
      oldProductId: 4,
      newProductId: 8,
      oldProduct: samsung,
      newProduct: product,
      reason: '',
    },
  ],
  totalBefore: 88930,
  totalAfter: 93930,
  compatibility: {
    overallStatus: 'unknown',
    items: [],
    checkedProductIds: [8],
    source: 'backend',
    checked: true,
    complete: false,
    missingSlots: ['gpu'],
  },
  reversalOf: null,
  applyMode: 'review_replacements',
  outcome: 'changes',
  operation: 'modify_slots',
  allowedSlots: ['storage'],
  removalAllowed: false,
}

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'assistant-1',
    role: 'assistant',
    createdAt: 1,
    text: '',
    attachments: [],
    activities: [],
    results: [],
    status: 'pending',
    activitiesOpen: true,
    durationMs: null,
    ...overrides,
  }
}

function withProviders(node: ReactNode): string {
  const client = new QueryClient()
  // Dialogs are browser portals: a server render intentionally omits them.
  vi.stubGlobal('document', undefined)
  try {
    return renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(MemoryRouter, null, node),
      ),
    )
  } finally {
    vi.unstubAllGlobals()
  }
}

function expectOrder(html: string, markers: string[]): void {
  let previous = -1
  for (const marker of markers) {
    const index = html.indexOf(marker)
    expect(index, `missing ${marker}`).toBeGreaterThanOrEqual(0)
    expect(index, `${marker} should come after the previous element`).toBeGreaterThan(previous)
    previous = index
  }
}

describe('assistant turn layout order', () => {
  it('renders the thinking indicator as the first assistant element', () => {
    const html = withProviders(
      createElement(AssistantMessage, {
        message: message({ activities }),
        onToggleActivities: () => undefined,
      }),
    )
    expect(html.indexOf('data-testid="ai-thinking"')).toBeGreaterThanOrEqual(0)
    expectOrder(html, ['data-testid="ai-thinking"', 'pc-ai-activity', 'ai-response-heading'])
    // Thinking text is first visible assistant text.
    const thinking = html.slice(html.indexOf('data-testid="ai-thinking"'), html.indexOf('pc-ai-activity'))
    expect(thinking).toContain('Думает...')
  })

  it('always keeps agent activity above the heading and never inside a card', () => {
    const html = withProviders(
      createElement(AssistantMessage, {
        message: message({
          status: 'complete',
          text: 'Меняю накопитель на WD Black SN850X 2 ТБ.',
          activities,
          results: [
            { kind: 'build_changeset', id: 'r1', changeset },
            {
              kind: 'products',
              id: 'r2',
              products: [product],
            },
          ],
        }),
        onToggleActivities: () => undefined,
      }),
    )
    expect(html.indexOf('pc-ai-activity')).toBeLessThan(html.indexOf('ai-response-heading'))
    expect(html.indexOf('pc-ai-activity')).toBeLessThan(html.indexOf('<article'))
    expect(html.match(/data-testid="ai-response-heading"/g)).toHaveLength(1)
    expectOrder(html, [
      'pc-ai-activity',
      'ai-response-heading',
      'ai-answer-card',
      'ai-build-changeset',
      'pc-ai-compat',
      'pc-ai-products',
      'pc-ai-apply',
    ])
    // Raw internal slot names are never displayed.
    expect(html).not.toContain('>storage<')
    expect(html).toContain('Накопитель')
  })

  it('never shows a proposal card, apply action or compatibility for an unchanged outcome', () => {
    const html = withProviders(
      createElement(AssistantMessage, {
        message: message({
          status: 'complete',
          activities,
          results: [
            {
              kind: 'unchanged',
              id: 'u1',
              message:
                'Samsung 990 PRO 1 ТБ уже установлен в твоей сборке. Менять ничего не нужно. Текущая стоимость сборки — 88 930 ₽.',
              totalRub: 88930,
            },
          ],
        }),
        onToggleActivities: () => undefined,
      }),
    )
    expect(html).toContain('уже установлен в твоей сборке')
    expect(html).not.toContain('ai-build-proposal')
    expect(html).not.toContain('ai-build-changeset')
    expect(html).not.toContain('pc-ai-apply')
    expect(html).not.toContain('pc-ai-compat')
    expect(html).not.toContain('pc-ai-products')
    expect(html.match(/data-testid="ai-response-heading"/g)).toHaveLength(1)
  })

  it('never renders an empty modification card', () => {
    const html = withProviders(
      createElement(AssistantMessage, {
        message: message({
          status: 'complete',
          text: 'Менять ничего не нужно.',
          results: [
            {
              kind: 'build_changeset',
              id: 'c-empty',
              changeset: { ...changeset, changes: [], outcome: 'unchanged' },
            },
          ],
        }),
        onToggleActivities: () => undefined,
      }),
    )
    expect(html).not.toContain('ai-build-changeset')
    expect(html).not.toContain('pc-ai-apply')
  })

  it('reports incomplete compatibility with localized slot wording and without raw names', () => {
    const html = withProviders(
      createElement(AssistantMessage, {
        message: message({
          status: 'complete',
          text: 'Проверка выполнена.',
          results: [
            {
              kind: 'compatibility_report',
              id: 'compat-1',
              report: {
                overallStatus: 'unknown',
                items: [
                  {
                    check: 'slot_gpu',
                    slot: 'gpu',
                    productId: null,
                    productName: null,
                    status: 'unknown',
                    message: 'Required component is missing',
                    code: 'required_component_missing',
                    details: [],
                  },
                ],
                checkedProductIds: [],
                source: 'backend',
                checked: true,
                complete: false,
                missingSlots: ['gpu'],
              },
            },
          ],
        }),
        onToggleActivities: () => undefined,
      }),
    )
    expect(html).toContain(
      'Видеокарта не выбрана. Полную совместимость сборки пока нельзя подтвердить.',
    )
    expect(html).not.toContain('Required component is missing')
    expect(html).not.toContain('slot_gpu')
    expect(html).not.toContain('>gpu<')
  })
})

describe('restored conversation order', () => {
  it('renders the previous user message before the assistant heading and answer', () => {
    const userMessage: ChatMessage = {
      id: 'user-1',
      role: 'user',
      createdAt: 1,
      text: 'давай самсунговский',
      attachments: [],
      activities: [],
      results: [],
      status: 'complete',
      activitiesOpen: false,
      durationMs: null,
    }
    const assistant: ChatMessage = message({
      id: 'assistant-2',
      status: 'complete',
      text: 'Samsung 990 PRO 1 ТБ уже установлен в твоей сборке.',
      durationMs: 7000,
      activities,
      activitiesOpen: false,
    })
    const html = withProviders(
      createElement(AIChatMessages, {
        messages: [userMessage, assistant],
        ready: true,
        mode: 'compact',
        suggestions: [],
        onSuggestion: () => undefined,
        onToggleActivities: () => undefined,
      }),
    )
    expectOrder(html, ['давай самсунговский', 'pc-ai-activity', 'ai-response-heading', 'ai-answer-card'])
    expect(html).toContain('Работал 7 с')
    expect(html.match(/data-testid="ai-response-heading"/g)).toHaveLength(1)
  })

  it('renders the proposal with its compatibility after the card and action last', () => {
    const html = withProviders(
      createElement(AssistantMessage, {
        message: message({
          status: 'complete',
          text: 'Предлагаю заменить накопитель.',
          results: [{ kind: 'build_proposal', id: 'p', proposal }],
        }),
        onToggleActivities: () => undefined,
      }),
    )
    expectOrder(html, [
      'ai-response-heading',
      'ai-answer-card',
      'ai-build-proposal',
      'pc-ai-compat',
      'pc-ai-apply',
    ])
    expect(html).toContain('Применить конфигурацию')
  })
})
