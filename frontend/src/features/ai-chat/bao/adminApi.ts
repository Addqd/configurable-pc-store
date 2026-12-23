/**
 * Typed calls of the protected BAO API (`/api/v1/admin/ai/*`).
 *
 * Every request goes through the application's authorized transport, so the
 * verified access token (and its refresh flow) is the only credential used.
 */

import { authorizedFetch } from '../../../api/transport'

export interface BaoProposalChange {
  field: string
  label: string
  before: unknown
  after: unknown
  unit: string | null
}

export interface BaoProposalView {
  kind: 'proposal'
  block_id: string
  proposal_id: string
  revision: number
  state:
    | 'ready'
    | 'pending'
    | 'applied'
    | 'unchanged'
    | 'undone'
    | 'restorable'
    | 'conflict'
    | 'partial'
    | 'expired'
    | 'discarded'
  operation: string
  target: {
    kind: 'product' | 'review' | 'gallery' | 'bulk'
    title: string
    product_id: number | null
    review_id: number | null
    product_ids: number[]
  }
  changes: BaoProposalChange[]
  allowed_actions: Array<'apply' | 'undo' | 'restore' | 'discard'>
  note: string | null
  expires_at: string | null
  result_product_id: number | null
  result_review_id: number | null
  applied_count: number | null
  conflict_count: number | null
}

export interface BaoTransitionResponse {
  proposal: BaoProposalView
  duplicate: boolean
  invalidated: string[]
}

const ADMIN_AI_BINARY_CONTENT_TYPE = 'application/vnd.pcbuilder.admin-ai+bin'

export interface ChatAttachmentPayload {
  filename: string
  mimeType: string
  bytes: Uint8Array
}

export interface ChatRequestBody {
  text: string
  runId: string
  threadId: string
  history: Array<{ role: string; content: string }>
  context: Record<string, unknown>
  locale: string
  purpose: 'search' | 'publish'
  attachments: ChatAttachmentPayload[]
}

function buildChatRequest(body: ChatRequestBody): { payload: BodyInit; contentType: string } {
  const runInput = {
    threadId: body.threadId,
    runId: body.runId,
    state: {},
    messages: [
      ...body.history.map((item, index) => ({ id: `h-${index}`, role: item.role, content: item.content })),
      { id: 'current', role: 'user', content: body.text },
    ],
    tools: [],
    context: [],
    forwardedProps: { context: body.context, locale: body.locale, purpose: body.purpose },
  }
  if (body.attachments.length === 0) {
    return { payload: JSON.stringify(runInput), contentType: 'application/json' }
  }
  const metadata = {
    ...runInput,
    files: body.attachments.map((file) => ({
      filename: file.filename,
      size: file.bytes.byteLength,
    })),
  }
  const metadataBytes = new TextEncoder().encode(JSON.stringify(metadata))
  const total = 4 + metadataBytes.byteLength + body.attachments.reduce((sum, file) => sum + file.bytes.byteLength, 0)
  const framed = new Uint8Array(total)
  new DataView(framed.buffer).setUint32(0, metadataBytes.byteLength, false)
  framed.set(metadataBytes, 4)
  let offset = 4 + metadataBytes.byteLength
  for (const file of body.attachments) {
    framed.set(file.bytes, offset)
    offset += file.bytes.byteLength
  }
  return { payload: framed, contentType: ADMIN_AI_BINARY_CONTENT_TYPE }
}

export async function streamAdminChat(
  body: ChatRequestBody,
  signal: AbortSignal,
  onEvent: (event: Record<string, unknown>) => void,
): Promise<void> {
  const { payload, contentType } = buildChatRequest(body)
  const response = await authorizedFetch('/api/v1/admin/ai/chat', {
    method: 'POST',
    headers: { 'content-type': contentType, Accept: 'text/event-stream' },
    body: payload as BodyInit,
    signal,
  })
  if (!response.ok || !response.body) {
    const fallback =
      response.status === 401
        ? 'unauthorized'
        : response.status === 403
          ? 'forbidden'
          : response.status === 503
            ? 'busy'
            : 'failed'
    throw new AdminChatError(await failureCode(response, fallback), response.status)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    buffer += decoder.decode(chunk.value, { stream: true })
    let boundary = buffer.indexOf('\n\n')
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue
        const raw = line.slice(5).trim()
        if (!raw) continue
        try {
          const parsed: unknown = JSON.parse(raw)
          if (parsed && typeof parsed === 'object') onEvent(parsed as Record<string, unknown>)
        } catch {
          // A malformed frame is ignored; the stream keeps its own lifecycle.
        }
      }
      boundary = buffer.indexOf('\n\n')
    }
  }
}

export class AdminChatError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number) {
    super(`Admin chat failed: ${code}`)
    this.name = 'AdminChatError'
    this.code = code
    this.status = status
  }
}

async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await authorizedFetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!response.ok) {
    const fallback =
      response.status === 404 ? 'proposal_unavailable' : response.status === 409 ? 'conflict' : 'failed'
    throw new AdminChatError(await failureCode(response, fallback), response.status)
  }
  return (await response.json()) as T
}

/**
 * Stable machine code of a failed request. The server answers with a bounded
 * JSON `{ code, detail }` pair; only the allowlisted machine code is kept — the
 * human-readable detail and any provider text are never surfaced.
 */
async function failureCode(response: Response, fallback: string): Promise<string> {
  try {
    const body = await response.text()
    if (body.length > 0 && body.length <= 512) {
      const parsed: unknown = JSON.parse(body)
      if (parsed && typeof parsed === 'object') {
        const code = (parsed as { code?: unknown }).code
        if (typeof code === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(code)) return code.toLowerCase()
      }
    }
  } catch {
    // A non-JSON or oversized error body keeps the status-derived fallback.
  }
  return fallback
}

export async function fetchProposalState(proposalIds: string[]): Promise<BaoProposalView[]> {
  if (proposalIds.length === 0) return []
  const result = await postJson<{ proposals: BaoProposalView[] }>('/api/v1/admin/ai/proposals/state', {
    proposal_ids: proposalIds.slice(0, 20),
  })
  return result.proposals
}

export async function applyProposal(
  proposalId: string,
  transitionId: string,
  expectedRevision: number,
): Promise<BaoTransitionResponse> {
  return postJson<BaoTransitionResponse>(`/api/v1/admin/ai/proposals/${encodeURIComponent(proposalId)}/apply`, {
    transition_id: transitionId,
    expected_revision: expectedRevision,
  })
}

export async function undoProposal(
  proposalId: string,
  transitionId: string,
  expectedRevision: number,
): Promise<BaoTransitionResponse> {
  return postJson<BaoTransitionResponse>(`/api/v1/admin/ai/proposals/${encodeURIComponent(proposalId)}/undo`, {
    transition_id: transitionId,
    expected_revision: expectedRevision,
  })
}

export async function discardProposal(
  proposalId: string,
  expectedRevision: number,
): Promise<BaoTransitionResponse> {
  return postJson<BaoTransitionResponse>(`/api/v1/admin/ai/proposals/${encodeURIComponent(proposalId)}/discard`, {
    expected_revision: expectedRevision,
  })
}

export function newTransitionId(): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `tr-${random}`.slice(0, 72)
}
