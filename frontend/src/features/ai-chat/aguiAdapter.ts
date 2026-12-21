import { HttpAgent, type Message } from '@ag-ui/client'
import { authorizedFetch } from '../../api/transport'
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
  constructor(status: number) {
    super(`AI request failed (${status})`)
    this.name = 'StreamHttpError'
    this.status = status
  }
}

function errorKeyFor(error: unknown): string {
  if (error instanceof StreamHttpError) {
    if (error.status === 429) return 'ai_chat.errors.rateLimited'
    if (error.status === 503) return 'ai_chat.errors.unavailable'
    if (error.status === 401 || error.status === 403) return 'ai_chat.errors.unauthorized'
  }
  return 'ai_chat.errors.failed'
}

async function streamingFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const response = await authorizedFetch(url, init)
  if (!response.ok) throw new StreamHttpError(response.status)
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
 * `TOOL_CALL_RESULT`, `TEXT_MESSAGE_CONTENT`, `RUN_FINISHED`, `RUN_ERROR`.
 * Specialist activity is created only for real delegation tool calls; text-only
 * answers never create an agent activity widget or product blocks.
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

      const agent = new HttpAgent({
        url: '/api/v1/ai/chat',
        threadId: request.threadId,
        initialMessages: historyMessages(request),
        fetch: streamingFetch,
      })

      const forwardedProps: Record<string, unknown> = {
        locale: request.language === 'en' ? 'en' : 'ru',
        has_image_attachment: request.attachments.some((item) => item.kind === 'image'),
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
            // Preliminary planning text emitted before a specialist call is
            // retracted so the customer only sees the final localized answer.
            const reset = textGate.toolCallStarted()
            if (reset) {
              textAssembler.reset()
              emitSafe({ type: 'text_reset', runId })
            }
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
            if (textGate.isDiscarded(messageId)) return
            const text = textAssembler.accept(messageId, delta)
            if (text.length > 0) {
              textGate.noteEmitted(messageId)
              emitSafe({ type: 'text_delta', runId, delta: text })
            }
          },
          onRunFinishedEvent() {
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
