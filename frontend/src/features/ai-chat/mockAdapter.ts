import { DEMO_BUILD, DEMO_PRODUCTS } from './mockFixtures'
import type { AgentAdapter, AgentId, AgentRunContext, AgentRunRequest } from './types'

/**
 * Deterministic demonstration adapter for Phase 1.
 *
 * It performs no search, no compatibility check and no language-model call: the
 * three stages, their timing and the answer are fixed fixtures that make the agent
 * activity visible. Everything it emits goes through the same `AgentUiEvent`
 * contract a real adapter will use, so replacing it in Phase 2 touches nothing but
 * this boundary.
 */

/** Thrown when a run is aborted, so the caller can tell cancellation from failure. */
export class AgentRunAbortedError extends Error {
  constructor() {
    super('AI chat run aborted')
    this.name = 'AgentRunAbortedError'
  }
}

/** Demo answer per language: content produced by the mock agent, not UI chrome. */
export const DEMO_ANSWER_TEXT: Readonly<Record<string, string>> = {
  ru: 'Подобрала комплектующие в рамках бюджета, проверила совместимость и оценила возможные компромиссы. Перед применением потребуется подтвердить выбранные позиции.',
  en: 'Selected components within the budget, checked compatibility and weighed the trade-offs. Applying the suggestion requires confirming the chosen parts.',
}

/** The three stages of one demonstration run, in their chronological order. */
export const DEMO_STAGES: readonly AgentId[] = ['catalog', 'builder', 'value']

export interface MockAgentAdapterOptions {
  /** Time each stage stays "running". */
  stageDelayMs?: number
  /** Time between two streamed text chunks. */
  chunkDelayMs?: number
  /** Fail the run while the stage with this index is running (tests/demo states). */
  failAtStage?: number
  /** Answer text per language; defaults to `DEMO_ANSWER_TEXT`. */
  answerText?: Readonly<Record<string, string>>
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AgentRunAbortedError())
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new AgentRunAbortedError())
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Splits the answer into word-sized chunks so the text arrives progressively. */
function chunkText(text: string): string[] {
  const words = text.split(/(\s+)/)
  const chunks: string[] = []
  for (let index = 0; index < words.length; index += 2) {
    chunks.push(`${words[index] ?? ''}${words[index + 1] ?? ''}`)
  }
  return chunks.filter((chunk) => chunk.length > 0)
}

export function createMockAgentAdapter(options: MockAgentAdapterOptions = {}): AgentAdapter {
  const stageDelayMs = options.stageDelayMs ?? 1100
  const chunkDelayMs = options.chunkDelayMs ?? 90
  const failAtStage = options.failAtStage
  const answerText = options.answerText ?? DEMO_ANSWER_TEXT

  return {
    id: 'mock-agent-adapter',
    async run(request: AgentRunRequest, context: AgentRunContext): Promise<void> {
      const { signal, emit } = context
      const { runId } = request
      emit({ type: 'run_started', runId, agents: [...DEMO_STAGES] })

      for (let index = 0; index < DEMO_STAGES.length; index += 1) {
        const agent = DEMO_STAGES[index]
        const activityId = `${runId}-${agent}`
        emit({ type: 'activity_started', runId, activityId, agent })
        await delay(stageDelayMs, signal)
        if (failAtStage === index) {
          emit({ type: 'activity_failed', runId, activityId })
          emit({ type: 'run_failed', runId, errorKey: 'ai_chat.errors.failed' })
          return
        }
        emit({ type: 'activity_completed', runId, activityId })
      }

      // The build card appears first so the streamed paragraph fills a section
      // that is already on screen instead of jumping into a new card at the end.
      emit({ type: 'result', runId, result: { kind: 'build', id: `${runId}-build`, build: DEMO_BUILD } })

      const text = answerText[request.language] ?? answerText.en ?? ''
      for (const chunk of chunkText(text)) {
        await delay(chunkDelayMs, signal)
        emit({ type: 'text_delta', runId, delta: chunk })
      }

      emit({
        type: 'result',
        runId,
        result: { kind: 'products', id: `${runId}-products`, products: [...DEMO_PRODUCTS] },
      })
      emit({ type: 'run_finished', runId })
    },
  }
}

/** The adapter the application uses; Phase 2 replaces this one binding. */
export const mockAgentAdapter: AgentAdapter = createMockAgentAdapter()
