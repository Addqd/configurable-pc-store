import { describe, expect, it } from 'vitest'
import { AgentRunAbortedError, DEMO_STAGES, createMockAgentAdapter } from './mockAdapter'
import {
  DEMO_WORKSTATION_BUILD,
  DEMO_BUILD,
  selectDemoScenario,
} from './mockFixtures'
import type { AgentRunRequest, AgentRunContext, AgentUiEvent } from './types'

const request: AgentRunRequest = {
  runId: 'run-1',
  threadId: 'thread-1',
  prompt: 'Подбери ПК',
  attachments: [],
  language: 'ru',
  history: [],
}

function collect(adapter: ReturnType<typeof createMockAgentAdapter>, context: Partial<AgentRunContext> = {}) {
  const events: AgentUiEvent[] = []
  const controller = new AbortController()
  const done = adapter.run(request, {
    signal: controller.signal,
    emit: (event) => events.push(event),
    ...context,
  })
  return { events, controller, done }
}

describe('mock agent adapter — demonstration scenarios', () => {
  it('derives the same scenario from the same prompt', () => {
    expect(selectDemoScenario('Подбери игровой ПК до 150 000 ₽ для 1440p')).toBe('gaming-build')
    expect(selectDemoScenario('Что важнее для 1440p: процессор или видеокарта?')).toBe('cpu-gpu-comparison')
    expect(selectDemoScenario('Собери тихую конфигурацию для работы')).toBe('quiet-workstation')
    expect(selectDemoScenario('Pick a gaming PC up to 150 000 ₽ for 1440p')).toBe('gaming-build')
    expect(
      selectDemoScenario('What matters more for 1440p: the processor or the graphics card?'),
    ).toBe('cpu-gpu-comparison')
    expect(selectDemoScenario('Put together a quiet build for work')).toBe('quiet-workstation')
    // An unrecognised prompt still has to produce something deterministic.
    expect(selectDemoScenario('привет')).toBe('gaming-build')
  })

  it('never emits a configuration card for the comparison scenario', async () => {
    const adapter = createMockAgentAdapter({ stageDelayMs: 0, chunkDelayMs: 0 })
    const events: AgentUiEvent[] = []
    await adapter.run(
      { ...request, prompt: 'Что важнее для 1440p: процессор или видеокарта?' },
      { signal: new AbortController().signal, emit: (event) => events.push(event) },
    )

    expect(events[0]).toEqual({ type: 'run_started', runId: 'run-1', agents: ['catalog', 'value'] })
    const results = events.filter((event) => event.type === 'result')
    expect(
      results.some((event) => event.type === 'result' && event.result.kind === 'build_proposal'),
    ).toBe(false)
    const text = events
      .filter((event) => event.type === 'text_delta')
      .map((event) => (event.type === 'text_delta' ? event.delta : ''))
      .join('')
    expect(text).toContain('видеокарта обычно сильнее влияет')
  })

  it('answers the quiet workstation prompt with its own build', async () => {
    const adapter = createMockAgentAdapter({ stageDelayMs: 0, chunkDelayMs: 0 })
    const events: AgentUiEvent[] = []
    await adapter.run(
      { ...request, prompt: 'Собери тихую конфигурацию для работы' },
      { signal: new AbortController().signal, emit: (event) => events.push(event) },
    )

    expect(events[0]).toEqual({ type: 'run_started', runId: 'run-1', agents: [...DEMO_STAGES] })
    const build = events.find(
      (event) => event.type === 'result' && event.result.kind === 'build_proposal',
    )
    expect(
      build &&
        build.type === 'result' &&
        build.result.kind === 'build_proposal' &&
        build.result.proposal,
    ).toEqual(DEMO_WORKSTATION_BUILD)
    expect(DEMO_WORKSTATION_BUILD.proposalId).not.toBe(DEMO_BUILD.proposalId)
    const text = events
      .filter((event) => event.type === 'text_delta')
      .map((event) => (event.type === 'text_delta' ? event.delta : ''))
      .join('')
    expect(text).toContain('Тихая рабочая сборка')
  })

  it('still returns the gaming build for the gaming prompt', async () => {
    const adapter = createMockAgentAdapter({ stageDelayMs: 0, chunkDelayMs: 0 })
    const events: AgentUiEvent[] = []
    await adapter.run(
      { ...request, prompt: 'Подбери игровой ПК до 150 000 ₽ для 1440p' },
      { signal: new AbortController().signal, emit: (event) => events.push(event) },
    )
    const build = events.find(
      (event) => event.type === 'result' && event.result.kind === 'build_proposal',
    )
    expect(
      build &&
        build.type === 'result' &&
        build.result.kind === 'build_proposal' &&
        build.result.proposal,
    ).toEqual(DEMO_BUILD)
  })
})

describe('mock agent adapter', () => {
  it('emits the three agents in order and then the answer, deterministically', async () => {
    const adapter = createMockAgentAdapter({ stageDelayMs: 1, chunkDelayMs: 0 })
    const { events, done } = collect(adapter)
    await done

    expect(events[0]).toEqual({ type: 'run_started', runId: 'run-1', agents: [...DEMO_STAGES] })

    const activityEvents = events.filter(
      (event) => event.type === 'activity_started' || event.type === 'activity_completed',
    )
    expect(activityEvents.map((event) => `${event.type}:${'agent' in event ? event.agent : event.activityId}`)).toEqual([
      'activity_started:catalog',
      'activity_completed:run-1-catalog',
      'activity_started:builder',
      'activity_completed:run-1-builder',
      'activity_started:value',
      'activity_completed:run-1-value',
    ])

    const kinds = events.map((event) => event.type)
    expect(kinds.indexOf('result')).toBeGreaterThan(kinds.lastIndexOf('activity_completed'))
    expect(kinds.indexOf('text_delta')).toBeGreaterThan(kinds.indexOf('result'))
    expect(kinds[kinds.length - 1]).toBe('run_finished')

    const text = events
      .filter((event) => event.type === 'text_delta')
      .map((event) => (event.type === 'text_delta' ? event.delta : ''))
      .join('')
    expect(text).toContain('Подобрала комплектующие в рамках бюджета')
  })

  it('answers in the requested language', async () => {
    const adapter = createMockAgentAdapter({ stageDelayMs: 0, chunkDelayMs: 0 })
    const events: AgentUiEvent[] = []
    await adapter.run(
      { ...request, language: 'en' },
      { signal: new AbortController().signal, emit: (event) => events.push(event) },
    )
    const text = events
      .filter((event) => event.type === 'text_delta')
      .map((event) => (event.type === 'text_delta' ? event.delta : ''))
      .join('')
    expect(text).toContain('Selected components within the budget')
  })

  it('fails the run at the requested stage', async () => {
    const adapter = createMockAgentAdapter({ stageDelayMs: 1, chunkDelayMs: 0, failAtStage: 1 })
    const { events, done } = collect(adapter)
    await done

    expect(events.some((event) => event.type === 'activity_failed' && event.activityId === 'run-1-builder')).toBe(true)
    expect(events[events.length - 1]).toEqual({
      type: 'run_failed',
      runId: 'run-1',
      errorKey: 'ai_chat.errors.failed',
    })
    expect(events.some((event) => event.type === 'run_finished')).toBe(false)
  })

  it('stops as soon as the signal is aborted', async () => {
    const adapter = createMockAgentAdapter({ stageDelayMs: 50, chunkDelayMs: 50 })
    const { events, controller, done } = collect(adapter)

    controller.abort()
    await expect(done).rejects.toBeInstanceOf(AgentRunAbortedError)
    // The run never advances past the stage it was working on when it was aborted.
    expect(events.some((event) => event.type === 'activity_completed')).toBe(false)
    expect(events.some((event) => event.type === 'run_finished')).toBe(false)
    expect(events.some((event) => event.type === 'result')).toBe(false)
  })
})
