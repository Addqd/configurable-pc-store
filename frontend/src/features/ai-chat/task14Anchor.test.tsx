import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { AssistantMessage } from './AIChatMessages'
import type { ChatMessage, ProductCardModel } from './types'

const product: ProductCardModel = {
  productId: 1,
  slug: 'p-1',
  name: 'SSD 1',
  categorySlug: 'storage',
  categoryName: 'Накопители',
  productTypeName: 'storage',
  manufacturerName: 'Brand',
  imageUrl: '/media/1.jpg',
  priceRub: 10000,
  shortSpecs: ['1 ТБ'],
  isActive: true,
  availability: 'in_stock',
  stockQuantity: 5,
  productUrl: '/products/p-1',
  characteristics: [],
}

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm1',
    role: 'assistant',
    createdAt: 0,
    text: 'Итоговый ответ по сборке.',
    attachments: [],
    activities: [],
    results: [],
    status: 'complete',
    activitiesOpen: false,
    durationMs: 100,
    ...overrides,
  }
}

function withProviders(node: ReactNode): string {
  const client = new QueryClient()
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

describe('Task 05: dedicated reading anchor placement in rendered DOM', () => {
  it('places the anchor after the assistant text and before structured cards', () => {
    const html = withProviders(
      <AssistantMessage
        message={message({
          results: [
            {
              kind: 'build_proposal',
              id: 'p',
              proposal: {
                proposalId: 'prp_1',
                title: 'Предложенная конфигурация',
                reason: '',
                items: [{ slot: 'storage', productId: 1, product: product }],
                missingSlots: [],
                totalPriceRub: 10000,
                compatibility: null,
                baselineSignature: '',
                applyMode: 'fill_empty',
                editingBuildId: null,
                operation: 'new_build',
                allowedSlots: ['storage'],
                removalAllowed: false,
              },
            },
            { kind: 'products', id: 'products', products: [product] },
          ],
        })}
        anchorActive
        onToggleActivities={() => undefined}
      />,
    )
    const answerIndex = html.indexOf('ai-answer-card')
    const anchorIndex = html.indexOf('data-ai-reveal-anchor="true"')
    const buildIndex = html.indexOf('ai-build-proposal')
    const productsIndex = html.indexOf('pc-ai-products')
    expect(answerIndex).toBeGreaterThan(-1)
    expect(anchorIndex).toBeGreaterThan(answerIndex)
    expect(buildIndex).toBeGreaterThan(anchorIndex)
    expect(productsIndex).toBeGreaterThan(anchorIndex)
    // The anchor is a dedicated element outside the answer card wrapper.
    expect(html.match(/data-ai-reveal-anchor=/g)).toHaveLength(1)
  })

  it('places the anchor before the first card for a card-only answer', () => {
    const html = withProviders(
      <AssistantMessage
        message={message({
          text: '',
          results: [{ kind: 'products', id: 'products', products: [product] }],
        })}
        anchorActive
        onToggleActivities={() => undefined}
      />,
    )
    const anchorIndex = html.indexOf('data-ai-reveal-anchor="true"')
    const productsIndex = html.indexOf('pc-ai-products')
    expect(anchorIndex).toBeGreaterThan(-1)
    expect(productsIndex).toBeGreaterThan(anchorIndex)
  })
})
