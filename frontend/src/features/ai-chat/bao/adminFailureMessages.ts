/**
 * Safe localized error categories of the administrative assistant.
 *
 * The backend only sends allowlisted machine codes and HTTP statuses (never raw
 * provider exceptions or stack traces). This module turns them into one honest
 * localized key so a capacity limit is not shown as an authorization problem and
 * a stream interruption is not shown as a generic failure.
 */

export type AdminFailureCategory =
  | 'unauthorized'
  | 'forbidden'
  | 'capacity'
  | 'serviceBusy'
  | 'attachmentQuota'
  | 'duplicateRun'
  | 'invalidRequest'
  | 'provider'
  | 'limit'
  | 'timeout'
  | 'stream'
  | 'result'
  | 'proposalExpired'
  | 'conflict'
  | 'attachment'
  | 'network'
  | 'specialist'
  | 'unexpected'

const KEY_BY_CATEGORY: Record<AdminFailureCategory, string> = {
  unauthorized: 'admin.ai.errorUnauthorized',
  forbidden: 'admin.ai.errorForbidden',
  capacity: 'admin.ai.errorBusy',
  serviceBusy: 'admin.ai.errorServiceBusy',
  attachmentQuota: 'admin.ai.errorAttachmentQuota',
  duplicateRun: 'admin.ai.errorDuplicateRun',
  invalidRequest: 'admin.ai.errorInvalidRequest',
  provider: 'admin.ai.errorProvider',
  limit: 'admin.ai.errorLimit',
  timeout: 'admin.ai.errorTimeout',
  stream: 'admin.ai.errorStream',
  result: 'admin.ai.errorResult',
  proposalExpired: 'admin.ai.errorProposalExpired',
  conflict: 'admin.ai.errorConflict',
  attachment: 'admin.ai.errorAttachment',
  network: 'admin.ai.errorNetwork',
  specialist: 'admin.ai.errorSpecialist',
  unexpected: 'admin.ai.error',
}

export function adminErrorKey(category: AdminFailureCategory): string {
  return KEY_BY_CATEGORY[category]
}

/** HTTP status + allowlisted machine code of a failed chat or proposal request. */
export function adminHttpFailureKey(status: number, code?: string | null): string {
  const machine = (code ?? '').toLowerCase()
  if (status === 401) return adminErrorKey('unauthorized')
  if (status === 403) return adminErrorKey('forbidden')
  if (status === 413 || status === 422) {
    return machine.includes('image') || machine.includes('attachment')
      ? adminErrorKey('attachment')
      : adminErrorKey('invalidRequest')
  }
  if (status === 404) return adminErrorKey('proposalExpired')
  if (status === 409) {
    return machine.includes('revision') || machine.includes('conflict')
      ? adminErrorKey('conflict')
      : adminErrorKey('duplicateRun')
  }
  if (status === 429) {
    // Owner-specific attachment quota: the administrator can resolve it by
    // applying or discarding the previous changes.
    return machine.includes('quota') || machine.includes('attachment')
      ? adminErrorKey('attachmentQuota')
      : adminErrorKey('limit')
  }
  if (status === 504) return adminErrorKey('timeout')
  if (status === 503 || status === 502) {
    // Process-wide capacity: nothing the administrator can free right now.
    if (
      machine.includes('attachment') ||
      machine.includes('proposal') ||
      machine.includes('storage')
    ) {
      return adminErrorKey('serviceBusy')
    }
    return machine.includes('capacity')
      ? adminErrorKey('capacity')
      : adminErrorKey('provider')
  }
  if (status === 0) return adminErrorKey('network')
  return adminErrorKey('unexpected')
}

/** Run-level error key derived from an AG-UI RUN_ERROR message (allowlisted). */
export function adminRunFailureKey(message: string | null | undefined): string {
  const text = (message ?? '').toLowerCase()
  if (text.includes('capacity')) return adminErrorKey('capacity')
  if (text.includes('run already in progress') || text.includes('ai_run_in_progress')) {
    return adminErrorKey('duplicateRun')
  }
  if (text.includes('authorization') || text.includes('forbidden')) {
    return adminErrorKey('forbidden')
  }
  if (text.includes('unauthorized') || text.includes('401')) {
    return adminErrorKey('unauthorized')
  }
  if (
    text.includes('request_limit') ||
    text.includes('tool_calls_limit') ||
    text.includes('budget') ||
    text.includes('usage limit')
  ) {
    return adminErrorKey('limit')
  }
  if (text.includes('timeout') || text.includes('timed out')) {
    return adminErrorKey('timeout')
  }
  if (text.includes('validation') || text.includes('invalid')) {
    return adminErrorKey('invalidRequest')
  }
  if (text.includes('provider') || text.includes('model')) {
    return adminErrorKey('provider')
  }
  if (text.includes('cancel')) return adminErrorKey('stream')
  return adminErrorKey('unexpected')
}

/** Tool-result status of one specialist delegation that is a real failure. */
export function specialistFailureKey(status: string): string | null {
  if (status === 'unavailable' || status === 'forbidden' || status === 'conflict') {
    return adminErrorKey('specialist')
  }
  return null
}
