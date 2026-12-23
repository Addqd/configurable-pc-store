import {
  DEMO_ANSWER_TEXT,
  DEMO_BUILD,
  DEMO_COMPARISON_PRODUCTS,
  DEMO_PRODUCTS,
  DEMO_WORKSTATION_BUILD,
  DEMO_WORKSTATION_PRODUCTS,
  selectDemoScenario,
  type DemoScenario,
} from './mockFixtures'
import type { AgentAdapter, AgentId, AgentRunContext, AgentRunRequest, ChatResult } from './types'

/**
 * Deterministic demonstration adapter for Phase 1.
 *
 * It performs no search, no compatibility check and no language-model call. The
 * prompt only selects one of three fixed demonstration scenarios, and everything it
 * emits goes through the same `AgentUiEvent` contract a real adapter will use, so
 * replacing it in Phase 2 touches nothing but this boundary.
 */

/** Thrown when a run is aborted, so the caller can tell cancellation from failure. */
export class AgentRunAbortedError extends Error {
  constructor() {
    super('AI chat run aborted')
    this.name = 'AgentRunAbortedError'
  }
}

/** Stages of the default (gaming build) demonstration run, in chronological order. */
export const DEMO_STAGES: readonly AgentId[] = ['catalog', 'builder', 'value']

/** Stages of each demonstration scenario. A comparison never runs the builder stage. */
export const SCENARIO_STAGES: Readonly<Record<DemoScenario, readonly AgentId[]>> = {
  'gaming-build': DEMO_STAGES,
  'cpu-gpu-comparison': ['catalog', 'value'],
  'quiet-workstation': DEMO_STAGES,
}

export interface MockAgentAdapterOptions {
  /** Time each stage stays "running". */
  stageDelayMs?: number
  /** Time between two streamed text chunks. */
  chunkDelayMs?: number
  /** Fail the run while the stage with this index is running (tests/demo states). */
  failAtStage?: number
  /** Force a scenario instead of deriving it from the prompt (tests). */
  scenario?: DemoScenario
}

interface ScenarioPlan {
  stages: readonly AgentId[]
  /** Results emitted before the text stream, so a card fills while it is on screen. */
  resultsBeforeText: ChatResult[]
  resultsAfterText: ChatResult[]
  text: Readonly<Record<string, string>>
}

function planFor(scenario: DemoScenario, runId: string): ScenarioPlan {
  const text = DEMO_ANSWER_TEXT[scenario]
  const stages = SCENARIO_STAGES[scenario]

  if (scenario === 'cpu-gpu-comparison') {
    return {
      stages,
      // A conceptual comparison produces no configuration card at all.
      resultsBeforeText: [],
      resultsAfterText: [
        {
          kind: 'products',
          id: `${runId}-products`,
          products: [...DEMO_COMPARISON_PRODUCTS],
        },
      ],
      text,
    }
  }

  const build = scenario === 'quiet-workstation' ? DEMO_WORKSTATION_BUILD : DEMO_BUILD
  const products = scenario === 'quiet-workstation' ? DEMO_WORKSTATION_PRODUCTS : DEMO_PRODUCTS
  return {
    stages,
    resultsBeforeText: [{ kind: 'build_proposal', id: `${runId}-build`, proposal: build }],
    resultsAfterText: [{ kind: 'products', id: `${runId}-products`, products: [...products] }],
    text,
  }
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

  return {
    id: 'mock-agent-adapter',
    async run(request: AgentRunRequest, context: AgentRunContext): Promise<void> {
      const { signal, emit } = context
      const { runId } = request
      const scenario = options.scenario ?? selectDemoScenario(request.prompt)
      const plan = planFor(scenario, runId)

      emit({ type: 'run_started', runId, agents: [...plan.stages] })

      for (let index = 0; index < plan.stages.length; index += 1) {
        const agent = plan.stages[index]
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

      for (const result of plan.resultsBeforeText) {
        emit({ type: 'result', runId, result })
      }

      const text = plan.text[request.language] ?? plan.text.en ?? ''
      for (const chunk of chunkText(text)) {
        await delay(chunkDelayMs, signal)
        emit({ type: 'text_delta', runId, delta: chunk })
      }

      for (const result of plan.resultsAfterText) {
        emit({ type: 'result', runId, result })
      }
      emit({ type: 'run_finished', runId })
    },
  }
}

/** The adapter the application uses; Phase 2 replaces this one binding. */
export const mockAgentAdapter: AgentAdapter = createMockAgentAdapter()
