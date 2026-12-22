import type { ChatAgentId } from './types'

/**
 * Safe typed failure categories of a specialist run.
 *
 * The backend never sends raw exception text to the browser; only an
 * allowlisted `kind` travels with the tool result. This mapping turns that kind
 * into one honest localized message so an internal execution limit is never
 * presented as a compatibility problem or as the customer's purchase budget.
 */
export type FailureCategory =
  | 'executionLimit'
  | 'capacity'
  | 'timeout'
  | 'providerUnavailable'
  | 'catalogUnavailable'
  | 'noResults'
  | 'insufficientInfo'
  | 'outputFormat'
  | 'recoveredOutput'
  | 'authRequired'
  | 'partial'
  | 'cancelled'
  | 'unexpected'

const EXECUTION_LIMIT = new Set([
  'request_limit_exceeded',
  'tool_calls_limit_exceeded',
  'aggregate_budget_exceeded',
  'budget_exceeded',
  'rate_limited',
  'duplicate_delegation',
  'duplicate_tool_call',
])

const CAPACITY = new Set(['capacity_exceeded', 'ai_capacity_exceeded'])

const TIMEOUT = new Set([
  'timeout',
  'run_timeout',
  'specialist_timeout',
  'tool_timeout',
  'provider_timeout',
])

const PROVIDER = new Set([
  'provider_unavailable',
  'provider_error',
  'provider_rate_limited',
  'provider_quota_exceeded',
  'unavailable',
])

const NO_RESULTS = new Set(['not_found', 'no_results'])
const INSUFFICIENT_INFO = new Set(['validation', 'insufficient_info'])
const AUTH = new Set(['authorization_error', 'unauthorized'])

export function failureCategory(
  kind: string | null | undefined,
  agent: ChatAgentId,
  recovered = false,
): FailureCategory {
  const value = (kind ?? '').trim()
  // A validated result already survived this failure: report the recovered
  // outcome instead of an execution error, and never as a compatibility verdict.
  if (value === 'schema_error' && recovered) return 'recoveredOutput'
  if (!value) return 'unexpected'
  if (value === 'cancelled') return 'cancelled'
  if (CAPACITY.has(value)) return 'capacity'
  if (EXECUTION_LIMIT.has(value)) return 'executionLimit'
  if (TIMEOUT.has(value)) return 'timeout'
  if (AUTH.has(value)) return 'authRequired'
  if (NO_RESULTS.has(value)) return 'noResults'
  if (INSUFFICIENT_INFO.has(value)) return 'insufficientInfo'
  if (value === 'database_error') {
    return agent === 'catalog' ? 'catalogUnavailable' : 'unexpected'
  }
  if (PROVIDER.has(value)) {
    return agent === 'catalog' ? 'catalogUnavailable' : 'providerUnavailable'
  }
  // A malformed structured answer is an agent-output failure. Compatibility is
  // decided exclusively by the real server compatibility report, never by the
  // general execution status of the agent.
  if (value === 'schema_error') return 'outputFormat'
  return 'unexpected'
}

/** Localization key of the accurate failure reason for one activity row. */
export function failureMessageKey(
  kind: string | null | undefined,
  agent: ChatAgentId,
  recovered = false,
): string {
  return `ai_chat.failure.${failureCategory(kind, agent, recovered)}`
}

/** Run-level error key derived from an AG-UI RUN_ERROR message (allowlisted). */
export function runErrorKeyFromMessage(message: string | null | undefined): string {
  const text = (message ?? '').toLowerCase()
  if (text.includes('capacity') || text.includes('ai_capacity_exceeded')) {
    return 'ai_chat.errors.capacity'
  }
  if (text.includes('provider_unavailable') || text.includes('ai_provider_unavailable')) {
    return 'ai_chat.errors.providerUnavailable'
  }
  if (text.includes('provider_rate_limited') || text.includes('ai_provider_rate_limited')) {
    return 'ai_chat.errors.providerRateLimited'
  }
  if (text.includes('request_limit') || text.includes('tool_calls_limit')) {
    return 'ai_chat.failure.executionLimit'
  }
  if (text.includes('timeout') || text.includes('timed out')) {
    return 'ai_chat.failure.timeout'
  }
  if (text.includes('429') || text.includes('rate limit')) {
    return 'ai_chat.errors.rateLimited'
  }
  if (text.includes('cancel')) return 'ai_chat.failure.cancelled'
  return 'ai_chat.errors.failed'
}
