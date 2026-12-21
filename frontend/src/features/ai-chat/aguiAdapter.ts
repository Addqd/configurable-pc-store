import { HttpAgent, type Message } from '@ag-ui/client'
import { authorizedFetch } from '../../api/transport'
import { getAttachmentFile, releaseAttachmentFiles } from './attachments'
import { parseToolResult } from './contracts'
import { runErrorKeyFromMessage } from './failureMessages'
import { TextMessageAssembler } from './messageBoundaries'
import { PreliminaryTextGate } from './preliminaryText'
import type {
  AgentAdapter,
  AgentId,
  AgentRunContext,
  AgentRunRequest,
  AgentUiEvent,
} from './types'

/** Thrown when a run is aborted, so the caller can tell cancellation from failure. */
export class AgentRunAbortedError extends Error {
  constructor() {
    super('AI chat run aborted')
    this.name = 'AgentRunAbortedError'
  }
}

export const TOOL_TO_AGENT: Readonly<Record<string, AgentId>> = {
  delegate_to_catalog: 'catalog',
  delegate_to_builder: 'builder',
  delegate_to_value: 'value',
}

class StreamHttpError extends Error {
  readonly status: number
  readonly code: string | null
  constructor(status: number, code: string | null = null) {
    super(`AI request failed (${status})`)
    this.name = 'StreamHttpError'
    this.status = status
    this.code = code
  }
}

function errorKeyFor(error: unknown): string {
  if (error instanceof StreamHttpError) {
    if (error.status === 429) return 'ai_chat.errors.rateLimited'
    if (error.status === 409 || error.code === 'ai_run_in_progress') {
      return 'ai_chat.errors.runInProgress'
    }
    if (error.status === 503) {
      if (error.code === 'ai_capacity_exceeded') return 'ai_chat.errors.capacity'
      if (error.code === 'ai_provider_rate_limited') {
        return 'ai_chat.errors.providerRateLimited'
      }
      if (error.code === 'ai_provider_unavailable') {
        return 'ai_chat.errors.providerUnavailable'
      }
      return 'ai_chat.errors.unavailable'
    }
    if (error.status === 401 || error.status === 403) return 'ai_chat.errors.unauthorized'
  }
  return 'ai_chat.errors.failed'
}

/** Must match the backend image-enabled atomic chat transport. */
export const AI_BINARY_CONTENT_TYPE = 'application/vnd.pcbuilder.ai-chat+bin'
const MAX_IMAGE_BYTES = 5 * 1024 * 1024

function encodeBinaryChatBody(
  jsonBody: string,
  imageBytes: Uint8Array<ArrayBuffer>,
): Blob {
  const jsonBytes = new TextEncoder().encode(jsonBody) as Uint8Array<ArrayBuffer>
  const header = new Uint8Array(new ArrayBuffer(4))
  new DataView(header.buffer).setUint32(0, jsonBytes.length, false)
  return new Blob([header, jsonBytes, imageBytes], { type: AI_BINARY_CONTENT_TYPE })
}

async function streamingFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  imageFile?: File | null,
): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  let requestInit = init
  // One atomic image-and-chat request: ordinary text-only requests keep the
  // existing JSON transport; only the bounded binary content type carries the
  // validated photograph alongside the unchanged AG-UI JSON payload.
  if (imageFile && init && typeof init.body === 'string') {
    const imageBytes = new Uint8Array(await imageFile.arrayBuffer())
    if (imageBytes.byteLength > MAX_IMAGE_BYTES) {
      throw new StreamHttpError(413, 'image_too_large')
    }
    const headers = new Headers(init.headers)
    headers.delete('content-length')
    headers.set('content-type', AI_BINARY_CONTENT_TYPE)
    requestInit = {
      ...init,
      body: encodeBinaryChatBody(init.body, imageBytes),
      headers,
    }
  }
  const response = await authorizedFetch(url, requestInit)
  if (!response.ok) {
    let code: string | null = null
    try {
      const body = (await response.clone().json()) as { code?: unknown; detail?: unknown }
      if (typeof body.code === 'string') code = body.code
      else if (typeof body.detail === 'string' && body.detail.includes('capacity')) {
        code = 'ai_capacity_exceeded'
      }
    } catch {
      // Non-JSON error body: keep the status-based mapping.
    }
    throw new StreamHttpError(response.status, code)
  }
  return response
}

function historyMessages(request: AgentRunRequest): Message[] {
  const messages: Message[] = []
  for (const message of request.history) {
    const content = message.text.trim()
    if (!content) continue
    messages.push({ id: message.id, role: message.role, content })
  }
  const attachmentNames = request.attachments.map((item) => item.name).join(', ')
  const attachmentPrefix = request.language === 'en' ? '[Attachment: ' : '[Вложение: '
  const promptText =
    request.prompt.trim() ||
    (attachmentNames ? `${attachmentPrefix}${attachmentNames}]` : '')
  messages.push({ id: `${request.runId}-user`, role: 'user', content: promptText })
  return messages
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal, onAbort: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      onAbort()
      reject(new AgentRunAbortedError())
      return
    }
    const handler = () => {
      onAbort()
      reject(new AgentRunAbortedError())
    }
    signal.addEventListener('abort', handler, { once: true })
    promise
      .then((value) => resolve(value))
      .catch((error: unknown) => reject(error))
      .finally(() => signal.removeEventListener('abort', handler))
  })
}

/**
 * Real AG-UI adapter backed by the locally installed `@ag-ui/client` HttpAgent.
 *
 * Only official events are consumed: `RUN_STARTED`, `TOOL_CALL_START`,
 * `TOOL_CALL_RESULT`, `TEXT_MESSAGE_CONTENT`, `CUSTOM`, `RUN_FINISHED`,
 * `RUN_ERROR`. Specialist activity is created only for real delegation tool
 * calls or truthful server-reported deterministic/preinvoked Value execution;
 * text-only answers never create an agent activity widget or product blocks.
 */
export function createAguiAdapter(): AgentAdapter {
  return {
    id: 'agui-http-adapter',
    async run(request: AgentRunRequest, context: AgentRunContext): Promise<void> {
      const { signal, emit } = context
      const { runId } = request
      const controller = new AbortController()
      let finished = false
      let cancelled = false
      let sequence = 0

      const emitSafe = (event: AgentUiEvent) => {
        if (!cancelled) emit(event)
      }

      // Separate independent AG-UI text messages instead of gluing them together.
      const textAssembler = new TextMessageAssembler()
      const textGate = new PreliminaryTextGate()
      let activeMessageId: string | undefined

      const activeCalls = new Map<
        string,
        { toolName: string; agent: AgentId; activityId: string }
      >()

      const imageAttachment = request.attachments.find((item) => item.kind === 'image')
      const imageFile = imageAttachment ? getAttachmentFile(imageAttachment.id) : null
      const agent = new HttpAgent({
        url: '/api/v1/ai/chat',
        threadId: request.threadId,
        initialMessages: historyMessages(request),
        fetch: (input, init) => streamingFetch(input, init, imageFile),
      })

      const forwardedProps: Record<string, unknown> = {
        locale: request.language === 'en' ? 'en' : 'ru',
        has_image_attachment: Boolean(imageFile),
      }
      if (request.draft) forwardedProps.draft = request.draft
      if (request.previousSnapshot) forwardedProps.previous_snapshot = request.previousSnapshot
      if (request.previousSnapshotPost) {
        forwardedProps.previous_snapshot_post = request.previousSnapshotPost
      }
      if (request.conversation) {
        forwardedProps.conversation = {
          offered_product_ids: request.conversation.offeredProductIds,
          pending_proposal_id: request.conversation.pendingProposalId,
          pending_operation: request.conversation.pendingOperation,
          pending_allowed_slots: request.conversation.pendingAllowedSlots,
          pending_removal_allowed: request.conversation.pendingRemovalAllowed,
          applied: request.conversation.applied,
          last_total_rub: request.conversation.lastTotalRub,
        }
      }

      const failRunning = (errorKind?: string | null) => {
        for (const call of activeCalls.values()) {
          emitSafe({
            type: 'activity_failed',
            runId,
            activityId: call.activityId,
            errorKind: errorKind ?? null,
          })
        }
        activeCalls.clear()
      }

      const run = agent.runAgent(
        {
          runId,
          abortController: controller,
          forwardedProps,
          tools: [],
          context: [],
        },
        {
          onRunStartedEvent() {
            emitSafe({ type: 'run_started', runId })
          },
          onToolCallStartEvent({ event }) {
            const toolCallId = event.toolCallId || `call-${++sequence}`
            const agentId = TOOL_TO_AGENT[event.toolCallName]
            if (!agentId) return
            // Preliminary planning text emitted before a specialist call was
            // buffered inside the presentation gate and is discarded here — it
            // was never displayed, so nothing visible is retracted.
            const hadPreliminary = textGate.toolCallStarted()
            if (hadPreliminary) textAssembler.reset()
            const activityId = `${runId}-${toolCallId}`
            activeCalls.set(toolCallId, {
              toolName: event.toolCallName,
              agent: agentId,
              activityId,
            })
            emitSafe({ type: 'activity_started', runId, activityId, agent: agentId })
          },
          onToolCallResultEvent({ event }) {
            const call = activeCalls.get(event.toolCallId)
            if (!call) return
            activeCalls.delete(event.toolCallId)
            const rawContent = event.content
            const content =
              typeof rawContent === 'string'
                ? rawContent
                : Array.isArray(rawContent)
                  ? rawContent
                      .map((part) => (part.type === 'text' ? part.text : ''))
                      .join('')
                  : ''
            const parsed = parseToolResult(
              call.toolName,
              content,
              `${runId}-${event.toolCallId}`,
            )
            if (!parsed.invoked) {
              // Rejected delegation: the specialist was never invoked, so remove
              // the optimistic activity row instead of showing a duplicate failure.
              emitSafe({
                type: 'activity_removed',
                runId,
                activityId: call.activityId,
              })
            } else {
              emitSafe(
                parsed.failed
                  ? {
                      type: 'activity_failed',
                      runId,
                      activityId: call.activityId,
                      errorKind: parsed.errorKind,
                      ...(parsed.results.length > 0 ? { recovered: true } : {}),
                    }
                  : { type: 'activity_completed', runId, activityId: call.activityId },
              )
              for (const result of parsed.results) {
                emitSafe({ type: 'result', runId, result })
              }
            }
          },
          onTextMessageStartEvent({ event }) {
            activeMessageId = event.messageId
            textGate.messageStart(event.messageId)
          },
          onTextMessageEndEvent({ event }) {
            textGate.messageEnd(event.messageId)
            activeMessageId = undefined
          },
          onTextMessageContentEvent({ event }) {
            const delta = event.delta
            if (typeof delta !== 'string' || delta.length === 0) return
            const messageId = event.messageId ?? activeMessageId
            const text = textAssembler.accept(messageId, delta)
            if (text.length === 0) return
            // Before the first delegation the text is buffered (never visible);
            // after it, the final answer streams live.
            const visible = textGate.consumeDelta(messageId, text)
            if (visible.length > 0) {
              emitSafe({ type: 'text_delta', runId, delta: visible })
            }
          },
          onCustomEvent({ event }) {
            const name = (event as { name?: unknown }).name
            const value = (event as { value?: unknown }).value as
              | Record<string, unknown>
              | undefined
            if (!value || typeof value !== 'object') return
            if (name === 'uxo_value_deterministic') {
              const operation =
                typeof value.operation === 'string' ? value.operation : 'deterministic'
              const activityId = `${runId}-deterministic-${operation}-${++sequence}`
              emitSafe({
                type: 'activity_started',
                runId,
                activityId,
                agent: 'value',
                mode: 'deterministic',
                operation,
              })
              emitSafe({ type: 'activity_completed', runId, activityId })
            } else if (name === 'uxo_specialist_preinvoked') {
              const agent = value.agent === 'value' ? 'value' : null
              if (!agent) return
              const activityId = `${runId}-preinvoked-${agent}`
              emitSafe({
                type: 'activity_started',
                runId,
                activityId,
                agent,
                mode: 'preinvoked',
                operation: null,
              })
              if (value.status === 'completed') {
                emitSafe({ type: 'activity_completed', runId, activityId })
              } else {
                emitSafe({
                  type: 'activity_failed',
                  runId,
                  activityId,
                  errorKind:
                    typeof value.error_kind === 'string' ? value.error_kind : null,
                })
              }
            }
          },
          onRunFinishedEvent() {
            // A tool-free answer: the buffered text is the final answer and is
            // released once (the visual reveal layer animates it naturally).
            const tail = textGate.flushAtFinish()
            if (tail.length > 0) {
              emitSafe({ type: 'text_delta', runId, delta: tail })
            }
            for (const call of activeCalls.values()) {
              emitSafe({ type: 'activity_completed', runId, activityId: call.activityId })
            }
            activeCalls.clear()
            finished = true
            emitSafe({ type: 'run_finished', runId })
          },
          onRunErrorEvent({ event }) {
            failRunning('unknown')
            finished = true
            emitSafe({
              type: 'run_failed',
              runId,
              errorKey: runErrorKeyFromMessage(event.message),
            })
          },
          onRunFailed({ error }) {
            failRunning('unknown')
            finished = true
            emitSafe({ type: 'run_failed', runId, errorKey: errorKeyFor(error) })
          },
        },
      )

      const onAbort = () => {
        cancelled = true
        controller.abort()
        agent.abortRun()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        await abortable(run, signal, () => {
          cancelled = true
          agent.abortRun()
        })
        if (signal.aborted) throw new AgentRunAbortedError()
        if (!finished) emitSafe({ type: 'run_finished', runId })
      } catch (error) {
        if (error instanceof AgentRunAbortedError || signal.aborted) {
          throw new AgentRunAbortedError()
        }
        if (!finished) {
          failRunning('unknown')
          emitSafe({ type: 'run_failed', runId, errorKey: errorKeyFor(error) })
        }
      } finally {
        signal.removeEventListener('abort', onAbort)
        // Transient binary reference is cleared after processing; the message
        // keeps only its metadata and preview, never the image bytes.
        if (imageAttachment) releaseAttachmentFiles([imageAttachment.id])
      }
    },
  }
}

export const aguiAdapter: AgentAdapter = createAguiAdapter()

export function isAbortError(error: unknown): boolean {
  return (
    error instanceof AgentRunAbortedError ||
    (typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AgentRunAbortedError')
  )
}
