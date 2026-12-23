import { describe, expect, it } from 'vitest'
import { parseToolResult } from './contracts'
import {
  failureCategory,
  failureMessageKey,
  runErrorKeyFromMessage,
} from './failureMessages'

describe('typed specialist failure categories', () => {
  it('separates internal execution limits from compatibility failures', () => {
    expect(failureCategory('request_limit_exceeded', 'builder')).toBe('executionLimit')
    expect(failureCategory('tool_calls_limit_exceeded', 'builder')).toBe('executionLimit')
    expect(failureCategory('aggregate_budget_exceeded', 'builder')).toBe('executionLimit')
    expect(failureCategory('duplicate_delegation', 'builder')).toBe('executionLimit')
    // Never misreported as a compatibility verdict.
    expect(failureCategory('request_limit_exceeded', 'builder')).not.toBe(
      'compatibilityUnverified',
    )
  })

  it('maps every required failure class to its own localized key', () => {
    expect(failureMessageKey('specialist_timeout', 'builder')).toBe(
      'ai_chat.failure.timeout',
    )
    expect(failureMessageKey('provider_timeout', 'value')).toBe('ai_chat.failure.timeout')
    expect(failureMessageKey('provider_unavailable', 'builder')).toBe(
      'ai_chat.failure.providerUnavailable',
    )
    expect(failureMessageKey('unavailable', 'catalog')).toBe(
      'ai_chat.failure.catalogUnavailable',
    )
    expect(failureMessageKey('database_error', 'catalog')).toBe(
      'ai_chat.failure.catalogUnavailable',
    )
    expect(failureMessageKey('no_results', 'catalog')).toBe('ai_chat.failure.noResults')
    expect(failureMessageKey('not_found', 'builder')).toBe('ai_chat.failure.noResults')
    expect(failureMessageKey('validation', 'builder')).toBe(
      'ai_chat.failure.insufficientInfo',
    )
    expect(failureMessageKey('authorization_error', 'builder')).toBe(
      'ai_chat.failure.authRequired',
    )
    expect(failureMessageKey('cancelled', 'catalog')).toBe('ai_chat.failure.cancelled')
    expect(failureMessageKey('unknown', 'value')).toBe('ai_chat.failure.unexpected')
    // A generic / missing kind is never a compatibility verdict.
    expect(failureMessageKey(undefined, 'builder')).toBe('ai_chat.failure.unexpected')
    expect(failureMessageKey('schema_error', 'builder')).toBe(
      'ai_chat.failure.outputFormat',
    )
    expect(failureMessageKey('schema_error', 'builder', true)).toBe(
      'ai_chat.failure.recoveredOutput',
    )
  })

  it('derives a bounded run error key from an allowlisted AG-UI message', () => {
    expect(
      runErrorKeyFromMessage('The next request would exceed the request_limit of 4'),
    ).toBe('ai_chat.failure.executionLimit')
    expect(runErrorKeyFromMessage('Run timed out after 180s')).toBe(
      'ai_chat.failure.timeout',
    )
    expect(runErrorKeyFromMessage('429 Too Many Requests')).toBe(
      'ai_chat.errors.rateLimited',
    )
    expect(runErrorKeyFromMessage('secret stack trace: sk-123')).toBe(
      'ai_chat.errors.failed',
    )
  })
})

describe('tool result failure propagation', () => {
  it('keeps the typed kind of a failed builder delegation', () => {
    const content = JSON.stringify({
      agent: 'builder',
      invoked: true,
      status: 'failed',
      notes: [],
      error: { kind: 'request_limit_exceeded', message: 'Достигнут внутренний лимит' },
    })
    const parsed = parseToolResult('delegate_to_builder', content, 'base')
    expect(parsed.failed).toBe(true)
    expect(parsed.errorKind).toBe('request_limit_exceeded')
  })

  it('preserves a validated partial proposal together with the failure kind', () => {
    const content = JSON.stringify({
      agent: 'builder',
      invoked: true,
      status: 'partial',
      build_proposal: {
        proposal_id: 'p-1',
        title: 'Предложенная конфигурация',
        reason: 'Подбор',
        items: [
          {
            slot: 'cpu',
            product_id: 7,
            product: {
              product_id: 7,
              slug: 'cpu-7',
              name: 'CPU 7',
              category_slug: 'cpu',
              image_url: '/media/7.jpg',
              price_rub: 15000,
              short_specs: ['8 ядер'],
              is_active: true,
              availability: 'in_stock',
              product_url: '/products/cpu-7',
            },
          },
        ],
        missing_slots: [],
        total_price_rub: 15000,
        compatibility: null,
        baseline_signature: 'sig',
        apply_mode: 'fill_empty',
      },
      error: { kind: 'request_limit_exceeded', message: 'Достигнут внутренний лимит' },
    })
    const parsed = parseToolResult('delegate_to_builder', content, 'base')
    expect(parsed.failed).toBe(true)
    expect(parsed.errorKind).toBe('request_limit_exceeded')
    expect(parsed.results).toHaveLength(1)
    expect(parsed.results[0].kind).toBe('build_proposal')
  })

  it('treats a rejected delegation as not invoked', () => {
    const content = JSON.stringify({
      agent: 'builder',
      invoked: false,
      error: { kind: 'duplicate_delegation', message: 'Повторный вызов отклонён' },
    })
    const parsed = parseToolResult('delegate_to_builder', content, 'base')
    expect(parsed.invoked).toBe(false)
    expect(parsed.results).toHaveLength(0)
  })
})
