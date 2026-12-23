import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '../../i18n'
import { MarkdownContent } from './MarkdownContent'
import { ThinkingIndicator } from './ThinkingIndicator'
import { isDuplicateExplanation } from './answerText'
import { describeDuration } from './duration'
import {
  findTableBlocks,
  isSeparatorRow,
  pruneDuplicateTables,
  splitTableRow,
  tableToFallbackRows,
} from './markdownTables'
import { TextMessageAssembler } from './messageBoundaries'
import {
  easeScrollPosition,
  SmoothScrollFollower,
  distanceFromBottom,
  isNearBottom,
} from './scrollFollower'
import { advanceReveal } from './streamingText'
import { parseBuildProposal, parseChangeSet } from './contracts'
import { buildValidationRequest, targetHasChanges, type ApplyTarget } from './applyProposal'
import { useBuilderStore } from '../../stores/builderStore'

const here = dirname(fileURLToPath(import.meta.url))

/* ── Rendered Markdown fallback and indicator markup ────────────────────── */

describe('rendered Markdown table fallback', () => {
  const render = (content: string) =>
    renderToStaticMarkup(createElement(MarkdownContent, { content }))

  it('renders a table as readable label/value rows without raw syntax', () => {
    const html = render(
      [
        'Пояснение перед таблицей.',
        '',
        '| Слот | Компонент | Цена |',
        '|---|---|---|',
        '| Процессор | AMD Ryzen 5 7600 | 18 990 ₽ |',
        '',
        'Пояснение после таблицы.',
      ].join('\n'),
    )
    expect(html).toContain('pc-ai-md__table')
    expect(html).toContain('Процессор')
    expect(html).toContain('AMD Ryzen 5 7600 — 18 990 ₽')
    expect(html).toContain('Пояснение перед таблицей.')
    expect(html).toContain('Пояснение после таблицы.')
    expect(html).not.toContain('|')
    expect(html).not.toContain('---')
    expect(html).not.toContain('<table')
  })

  it('renders an incomplete streamed table without pipes', () => {
    const html = render('| Слот | Компонент | Цена |')
    expect(html).toContain('Слот')
    expect(html).toContain('Компонент — Цена')
    expect(html).not.toContain('|')
  })

  it('preserves supported formatting around a table', () => {
    const html = render('## Заголовок\n\n**Жирный** текст\n\n| A | B |\n|---|---|\n| 1 | 2 |')
    expect(html).toContain('<h2')
    expect(html).toContain('<strong>Жирный</strong>')
    expect(html).toContain('pc-ai-md__table')
    expect(html).not.toContain('|')
  })

  it('keeps ordinary pipes in prose and code untouched', () => {
    const prose = render('Цены выросли | но это не таблица')
    expect(prose).toContain('Цены выросли | но это не таблица')
    const code = render('```\na | b\n--- | ---\n```')
    expect(code).toContain('a | b')
  })

  it('still escapes raw HTML and drops unsafe links', () => {
    const html = render('<script>alert(1)</script>\n\n[click](javascript:alert(1))')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('click')
  })
})

describe('rendered thinking indicator markup', () => {
  const html = renderToStaticMarkup(createElement(ThinkingIndicator, { label: 'Думает...' }))

  it('announces one status line and hides the shimmer duplicate from assistive tech', () => {
    expect(html).toContain('role="status"')
    expect(html).toContain('Думает...')
    expect((html.match(/aria-hidden="true"/g) ?? []).length).toBe(1)
    expect(html).toContain('pc-ai-thinking__shimmer')
  })

  it('uses no skeleton block, spinner or dots markup', () => {
    expect(html).not.toContain('pc-skeleton')
    expect(html).not.toContain('spinner')
    expect(html).not.toContain('<svg')
  })
})

/* ── Ambient background geometry (Task 7) ───────────────────────────────── */

describe('ambient background scroll layer coverage', () => {
  const css = readFileSync(resolve(here, '../../components/ambient/AmbientBackground.css'), 'utf8')
  const source = readFileSync(
    resolve(here, '../../components/ambient/AmbientBackground.tsx'),
    'utf8',
  )

  function ruleBody(selector: string): string {
    const start = css.indexOf(selector)
    if (start === -1) throw new Error(`missing rule ${selector}`)
    const open = css.indexOf('{', start)
    const end = css.indexOf('}', open)
    return css.slice(open + 1, end)
  }

  it('extends the animated scroll layer below the viewport by the maximum displacement', () => {
    const body = ruleBody('.pc-ambient__scroll {')
    expect(body).toMatch(/top:\s*0;/)
    expect(body).toMatch(/left:\s*0;/)
    expect(body).toMatch(/right:\s*0;/)
    expect(body).not.toMatch(/\binset:\s*0/)
    expect(body).toMatch(
      /bottom:\s*calc\(-1 \* \(var\(--pc-ambient-scroll-distance\) \+ 1px\)\);/,
    )
  })

  it('shares one displacement value between CSS and the GSAP tween', () => {
    expect(ruleBody('.pc-ambient {')).toMatch(/--pc-ambient-scroll-distance:\s*8px;/)
    expect(source).toMatch(/export const AMBIENT_SCROLL_DISTANCE = 8\b/)
    expect(source).toMatch(/y:\s*-AMBIENT_SCROLL_DISTANCE/)
    expect(source).toMatch(/'--pc-ambient-scroll-distance': `\$\{AMBIENT_SCROLL_DISTANCE\}px`/)
  })

  it('keeps the fixed host clipped to the viewport and the base image static', () => {
    const host = ruleBody('.pc-ambient {')
    expect(host).toMatch(/position:\s*fixed;/)
    expect(host).toMatch(/inset:\s*0;/)
    expect(host).toMatch(/overflow:\s*hidden;/)
    const base = ruleBody('.pc-ambient__base {')
    expect(base).toMatch(/position:\s*absolute;/)
    expect(base).toMatch(/inset:\s*0;/)
  })

  it('keeps the breathing/colour constants and reduced-motion handling unchanged', () => {
    expect(source).toMatch(/AMBIENT_BREATH_HALF_CYCLE = 4/)
    expect(source).toMatch(/AMBIENT_COLOR_FADE = 15/)
    expect(source).toMatch(/AMBIENT_BREATH_MIN_OPACITY = 0\.5/)
    expect(source).toMatch(/AMBIENT_BREATH_PEAK_OPACITY = 0\.83/)
    expect(source).toMatch(/prefers-reduced-motion: reduce/)
    expect(css).toContain("@media (prefers-reduced-motion: reduce)")
  })
})

/* ── Markdown table fallback (Task 2) ───────────────────────────────────── */

describe('markdown table recognition and safe fallback', () => {
  it('converts a standard Markdown table into label/value rows', () => {
    const lines = [
      '| Слот | Компонент | Цена |',
      '|---|---|---|',
      '| Процессор | AMD Ryzen 5 7600 | 18 990 ₽ |',
      '| Видеокарта | MSI GeForce RTX 4070 SUPER | 64 990 ₽ |',
    ]
    const blocks = findTableBlocks(lines)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].header).toEqual(['Слот', 'Компонент', 'Цена'])
    expect(blocks[0].rows).toHaveLength(2)
    expect(tableToFallbackRows(blocks[0])).toEqual([
      { label: 'Процессор', value: 'AMD Ryzen 5 7600 — 18 990 ₽' },
      { label: 'Видеокарта', value: 'MSI GeForce RTX 4070 SUPER — 64 990 ₽' },
    ])
  })

  it('supports tables without outer pipes', () => {
    const lines = [
      'Слот | Компонент | Цена',
      '--- | --- | ---',
      'Процессор | AMD Ryzen 5 7600 | 18 990 ₽',
    ]
    const blocks = findTableBlocks(lines)
    expect(blocks).toHaveLength(1)
    expect(tableToFallbackRows(blocks[0])).toEqual([
      { label: 'Процессор', value: 'AMD Ryzen 5 7600 — 18 990 ₽' },
    ])
  })

  it('handles an incomplete streamed table without exposing raw syntax', () => {
    const headerOnly = findTableBlocks(['| Слот | Компонент | Цена |'])
    expect(headerOnly).toHaveLength(1)
    expect(tableToFallbackRows(headerOnly[0])).toEqual([
      { label: 'Слот', value: 'Компонент — Цена' },
    ])

    const headerWithSeparator = findTableBlocks(['| Слот | Цена |', '|---|---|'])
    expect(headerWithSeparator).toHaveLength(1)
    expect(tableToFallbackRows(headerWithSeparator[0])).toEqual([
      { label: '', value: 'Слот — Цена' },
    ])
  })

  it('keeps malformed rows readable and loses no cell', () => {
    const lines = [
      '| A | B | C |',
      '|---|---|---|',
      '| x | y |',
      '|---|---|---|',
      '| p | q | r | s |',
    ]
    const blocks = findTableBlocks(lines)
    expect(blocks).toHaveLength(1)
    expect(tableToFallbackRows(blocks[0])).toEqual([
      { label: 'x', value: 'y' },
      { label: 'p', value: 'q — r — s' },
    ])
  })

  it('never treats an ordinary vertical bar in prose as a table', () => {
    expect(findTableBlocks(['Цены выросли | но это не таблица'])).toEqual([])
    expect(
      findTableBlocks(['Обычный текст', 'цена | наличие', 'продолжение абзаца']),
    ).toEqual([])
  })

  it('ignores pipes inside inline code and escaped pipes', () => {
    expect(splitTableRow('`a | b` | c')).toEqual(['`a | b`', 'c'])
    expect(splitTableRow('| a \\| b | c |')).toEqual(['a | b', 'c'])
    expect(findTableBlocks(['`выражение | оператор` — пример'])).toEqual([])
    // Supported Markdown blocks around a table stay independent.
    const blocks = findTableBlocks(['## Заголовок', '| A | B |', '|---|---|', '| 1 | 2 |'])
    expect(blocks).toHaveLength(1)
    expect(blocks[0].start).toBe(1)
  })

  it('never inspects fenced code blocks', () => {
    const lines = ['```', 'a | b', 'c | d', '```']
    expect(findTableBlocks(lines)).toEqual([])
    expect(isSeparatorRow('|---|---|')).toBe(true)
    expect(isSeparatorRow('--- | :---: | ---:')).toBe(true)
    expect(isSeparatorRow('обычный текст')).toBe(false)
  })

  it('prunes a table that only repeats authoritative card products', () => {
    const content = [
      'Короткое пояснение выбора.',
      '',
      '| Слот | Компонент | Цена |',
      '|---|---|---|',
      '| Процессор | AMD Ryzen 5 7600 | 18 990 ₽ |',
      '| Видеокарта | MSI GeForce RTX 4070 SUPER | 64 990 ₽ |',
      '',
      'Итог объяснения.',
    ].join('\n')
    const pruned = pruneDuplicateTables(content, [
      'AMD Ryzen 5 7600',
      'MSI GeForce RTX 4070 SUPER',
    ])
    expect(pruned).not.toContain('| Слот |')
    expect(pruned).toContain('Короткое пояснение выбора.')
    expect(pruned).toContain('Итог объяснения.')
  })

  it('keeps the whole table when any row has unique information', () => {
    const content = [
      '| Слот | Компонент | Цена |',
      '|---|---|---|',
      '| Процессор | AMD Ryzen 5 7600 | 18 990 ₽ |',
      '| Доставка | Самовывоз | 0 ₽ |',
    ].join('\n')
    expect(pruneDuplicateTables(content, ['AMD Ryzen 5 7600'])).toBe(content)
  })

  it('does nothing without known card products', () => {
    const content = '| A | B |\n|---|---|\n| 1 | 2 |'
    expect(pruneDuplicateTables(content, [])).toBe(content)
  })
})

/* ── Answer explanation dedupe (Task 8) ─────────────────────────────────── */

describe('duplicate explanation detection', () => {
  it('treats normalized equal wording as duplicate', () => {
    expect(
      isDuplicateExplanation(
        'Подбор по требованиям на основе реальных позиций каталога.',
        '  подбор по требованиям на основе реальных позиций каталога ',
      ),
    ).toBe(true)
  })

  it('treats a contained substantial sentence as duplicate', () => {
    expect(
      isDuplicateExplanation(
        'Подбор по требованиям на основе реальных позиций каталога. Готово к применению.',
        'Подбор по требованиям на основе реальных позиций каталога.',
      ),
    ).toBe(true)
  })

  it('never hides unique explanation text', () => {
    expect(
      isDuplicateExplanation(
        'Видеокарта важнее для 1440p, процессор — для минимального FPS.',
        'Подбор по требованиям на основе реальных позиций каталога.',
      ),
    ).toBe(false)
  })
})

/* ── AG-UI message boundaries (Task 8) ──────────────────────────────────── */

describe('AG-UI text message boundaries', () => {
  it('keeps chunks of one message contiguous, including whitespace', () => {
    const assembler = new TextMessageAssembler()
    expect(assembler.accept('m1', 'При')).toBe('При')
    expect(assembler.accept('m1', 'вет')).toBe('вет')
    expect(assembler.accept('m1', ' ')).toBe(' ')
  })

  it('separates independent messages instead of gluing sentences', () => {
    const assembler = new TextMessageAssembler()
    assembler.accept('m1', "I'll assemble a gaming build for 1440p.")
    expect(assembler.accept('m2', 'Собрал конфигурацию под 1440p.')).toBe(
      "\n\nСобрал конфигурацию под 1440p.",
    )
  })

  it('does not add a separator when the previous message already ended with a newline', () => {
    const assembler = new TextMessageAssembler()
    assembler.accept('m1', 'Готово.\n')
    expect(assembler.accept('m2', 'Детали ниже.')).toBe('Детали ниже.')
  })

  it('treats a missing messageId as continuation of the current message', () => {
    const assembler = new TextMessageAssembler()
    assembler.accept('m1', 'A')
    expect(assembler.accept(undefined, 'B')).toBe('B')
    assembler.reset()
    expect(assembler.accept('m2', 'C')).toBe('C')
  })
})

/* ── Streaming reveal (Task 3) ──────────────────────────────────────────── */

describe('progressive streaming reveal', () => {
  it('never exceeds the target and reveals small smooth deltas immediately', () => {
    expect(advanceReveal(0, 0, 0.016, true)).toBe(0)
    expect(advanceReveal(3, 8, 0.016, true)).toBe(8)
    expect(advanceReveal(8, 8, 0.016, true)).toBe(8)
    // A stale/zero frame never moves the reveal.
    expect(advanceReveal(2, 50, 0, true)).toBe(2)
  })

  it('spreads a large incoming chunk across frames instead of one abrupt update', () => {
    const first = advanceReveal(0, 2000, 0.016, true)
    expect(first).toBeGreaterThan(0)
    expect(first).toBeLessThan(200)
    let shown = first
    let frames = 0
    while (shown < 2000 && frames < 600) {
      const next = advanceReveal(shown, 2000, 0.016, true)
      expect(next).toBeGreaterThanOrEqual(shown)
      shown = next
      frames += 1
    }
    expect(shown).toBe(2000)
    expect(frames).toBeGreaterThan(3)
  })

  it('uses a bounded catch-up after the stream completes instead of an instant flush', () => {
    let shown = advanceReveal(0, 800, 0.016, true)
    let frames = 0
    while (shown < 800 && frames < 400) {
      shown = advanceReveal(shown, 800, 0.016, false)
      frames += 1
    }
    expect(shown).toBe(800)
    // Network completion is separate from visual completion: a long buffer is
    // neither flushed in one frame nor left unfinished for many seconds.
    expect(frames).toBeGreaterThan(20)
    expect(frames).toBeLessThan(200)
  })

  it('adapts speed to the remaining buffer and clamps long frame pauses', () => {
    const small = advanceReveal(0, 20, 0.016, true)
    const large = advanceReveal(0, 4000, 0.016, true)
    expect(large).toBeGreaterThan(small)
    // A 5-second background pause must not reveal the whole response at once.
    expect(advanceReveal(0, 5000, 5, true)).toBeLessThan(500)
  })
})

/* ── Smooth autoscroll controller (Task 3) ──────────────────────────────── */

describe('smooth scroll follower', () => {
  let frames: Map<number, FrameRequestCallback>
  let nextFrameId: number
  let now: number

  function installFrames() {
    frames = new Map()
    nextFrameId = 1
    now = 0
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      const id = nextFrameId++
      frames.set(id, callback)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id)
    })
  }

  function runFrame(advanceMs = 16) {
    now += advanceMs
    const pending = [...frames.entries()]
    frames.clear()
    for (const [, callback] of pending) callback(now)
  }

  function makeScroller(contentHeight = 1000, clientHeight = 200) {
    const element = document.createElement('div')
    const state = { top: 0, contentHeight, clientHeight }
    Object.defineProperty(element, 'scrollHeight', {
      configurable: true,
      get: () => state.contentHeight,
    })
    Object.defineProperty(element, 'clientHeight', {
      configurable: true,
      get: () => state.clientHeight,
    })
    Object.defineProperty(element, 'scrollTop', {
      configurable: true,
      get: () => state.top,
      set: (value: number) => {
        state.top = value
      },
    })
    return { element, state }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('eases towards the target with time-based, frame-rate independent steps', () => {
    expect(easeScrollPosition(0, 100, 0)).toBe(0)
    expect(easeScrollPosition(50, 50, 0.016)).toBe(50)
    const step60 = easeScrollPosition(0, 800, 1 / 60)
    const step30 = easeScrollPosition(0, 800, 1 / 30)
    expect(step60).toBeGreaterThan(0)
    expect(step60).toBeLessThan(800)
    expect(step30).toBeGreaterThan(step60)
    // Two half-length steps never jump further than the eased full step.
    const twice = easeScrollPosition(easeScrollPosition(0, 800, 1 / 120), 800, 1 / 120)
    expect(twice).toBeCloseTo(step60, 3)
  })

  it('moves progressively and reaches the bottom in several frames', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(1000, 200)
    follower.attach(element)
    // The first follow after attach jumps (opening/restoring a conversation).
    follower.follow()
    expect(state.top).toBe(800)
    expect(frames.size).toBe(0)

    // A later growth animates smoothly towards the new bottom.
    state.contentHeight = 2000
    follower.noteContentChanged()
    expect(frames.size).toBe(1)
    runFrame()
    const afterOne = state.top
    expect(afterOne).toBeGreaterThan(800)
    expect(afterOne).toBeLessThan(1800)
    let guard = 0
    while (frames.size > 0 && guard < 200) {
      const before = state.top
      runFrame()
      expect(state.top).toBeGreaterThanOrEqual(before)
      guard += 1
    }
    expect(state.top).toBe(1800)
  })

  it('follows content growth while animating (target updates, no restart)', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(1000, 200)
    follower.attach(element)
    follower.follow()
    state.contentHeight = 1400
    follower.noteContentChanged()
    runFrame()
    state.contentHeight = 2400
    follower.noteContentChanged()
    expect(frames.size).toBe(1)
    let guard = 0
    while (frames.size > 0 && guard < 400) {
      runFrame()
      guard += 1
    }
    expect(state.top).toBe(2200)
  })

  it('stops immediately when the customer scrolls up and resumes only at the very bottom', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(1000, 200)
    follower.attach(element)
    follower.follow()
    state.contentHeight = 2000
    follower.noteContentChanged()
    runFrame()
    runFrame()
    expect(follower.isPinned).toBe(true)

    // The reader scrolls up: a real scroll event with a position we never wrote.
    state.top = 300
    follower.handleScroll()
    expect(follower.isPinned).toBe(false)
    expect(frames.size).toBe(0)

    // Growing content does not force the reader back to the bottom.
    state.contentHeight = 3000
    follower.noteContentChanged()
    expect(frames.size).toBe(0)
    expect(state.top).toBe(300)

    // Crossing a proximity threshold does not resume automatic following.
    state.top = 2750
    follower.handleScroll()
    expect(follower.isPinned).toBe(false)
    // Reaching the very bottom intentionally resumes following; because the
    // revealed content already fits, no unnecessary animation frame is created.
    state.top = 2800
    follower.handleScroll()
    expect(follower.isPinned).toBe(true)
    expect(frames.size).toBe(0)
    expect(state.top).toBe(2800)
  })

  it('ignores its own programmatic scroll events', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(1000, 200)
    follower.attach(element)
    follower.follow()
    state.contentHeight = 2000
    follower.noteContentChanged()
    runFrame()
    // The browser reports the scroll event caused by our own write.
    follower.handleScroll()
    expect(follower.isPinned).toBe(true)
    expect(frames.size).toBe(1)
  })

  it('a new message pins the view again after the reader scrolled up', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(1000, 200)
    follower.attach(element)
    follower.follow()
    state.top = 0
    follower.handleScroll()
    expect(follower.isPinned).toBe(false)
    state.contentHeight = 2200
    follower.pinToBottom()
    expect(follower.isPinned).toBe(true)
    let guard = 0
    while (frames.size > 0 && guard < 300) {
      runFrame()
      guard += 1
    }
    expect(state.top).toBe(2000)
  })

  it('jumps without interpolation under reduced motion', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(1000, 200)
    follower.attach(element)
    follower.setReducedMotion(true)
    follower.follow()
    expect(state.top).toBe(800)
    state.contentHeight = 1600
    follower.noteContentChanged()
    expect(state.top).toBe(1400)
    expect(frames.size).toBe(0)
  })

  it('cancels pending frames on detach (unmount cleanup)', () => {
    installFrames()
    const follower = new SmoothScrollFollower()
    const { element, state } = makeScroller(1000, 200)
    follower.attach(element)
    follower.follow()
    state.contentHeight = 2000
    follower.noteContentChanged()
    expect(frames.size).toBe(1)
    follower.detach()
    expect(frames.size).toBe(0)
    expect(state.top).toBe(800)
  })

  it('computes distance and pin threshold from real metrics', () => {
    expect(distanceFromBottom({ scrollTop: 700, scrollHeight: 1000, clientHeight: 200 })).toBe(100)
    expect(isNearBottom({ scrollTop: 700, scrollHeight: 1000, clientHeight: 200 })).toBe(false)
    expect(isNearBottom({ scrollTop: 750, scrollHeight: 1000, clientHeight: 200 })).toBe(true)
  })
})

/* ── Thinking indicator localisation (Task 4) ───────────────────────────── */

describe('thinking indicator localisation', () => {
  it('uses the exact requested localized texts', () => {
    expect(i18n.getFixedT('ru')('ai_chat.status.thinking')).toBe('Думает...')
    expect(i18n.getFixedT('en')('ai_chat.status.thinking')).toBe('Thinking...')
  })

  it('no longer ships the old placeholder text', () => {
    expect(i18n.getFixedT('ru')('ai_chat.status.pendingHint')).toBe('ai_chat.status.pendingHint')
    expect(i18n.getFixedT('en')('ai_chat.status.pendingHint')).toBe('ai_chat.status.pendingHint')
  })
})

/* ── Duration title (Task 6) ────────────────────────────────────────────── */

describe('agent execution duration', () => {
  function title(durationMs: number | null | undefined, locale: 'ru' | 'en') {
    const described = describeDuration(durationMs, locale)
    if (!described) return null
    return i18n.getFixedT(locale)(described.key, described.params)
  }

  it('formats sub-second durations with a localized decimal', () => {
    expect(title(400, 'ru')).toBe('Работал 0,4 с')
    expect(title(400, 'en')).toBe('Worked for 0.4s')
    expect(title(0, 'ru')).toBe('Работал 0,0 с')
  })

  it('formats seconds only', () => {
    expect(title(8000, 'ru')).toBe('Работал 8 с')
    expect(title(8000, 'en')).toBe('Worked for 8s')
    expect(title(45000, 'ru')).toBe('Работал 45 с')
    expect(title(45000, 'en')).toBe('Worked for 45s')
  })

  it('formats minutes and seconds', () => {
    expect(title(83000, 'ru')).toBe('Работал 1 мин 23 с')
    expect(title(83000, 'en')).toBe('Worked for 1m 23s')
  })

  it('formats hours, minutes and seconds and omits zero-valued units', () => {
    expect(title(3725000, 'ru')).toBe('Работал 1 ч 2 мин 5 с')
    expect(title(3725000, 'en')).toBe('Worked for 1h 2m 5s')
    expect(title(3600000, 'ru')).toBe('Работал 1 ч')
    expect(title(3660000, 'en')).toBe('Worked for 1h 1m')
    expect(title(3605000, 'ru')).toBe('Работал 1 ч 5 с')
    expect(title(60000, 'en')).toBe('Worked for 1m')
  })

  it('never invents timing for invalid or missing durations', () => {
    expect(describeDuration(null)).toBeNull()
    expect(describeDuration(undefined)).toBeNull()
    expect(describeDuration(Number.NaN)).toBeNull()
    expect(describeDuration(Number.POSITIVE_INFINITY)).toBeNull()
    expect(describeDuration(-5)).toBeNull()
    expect(title(null, 'ru')).toBeNull()
  })
})

/* ── Contracts and apply target (Task 9) ────────────────────────────────── */

describe('budget maximum contract', () => {
  const rawProduct = {
    product_id: 1,
    slug: 'cpu',
    name: 'CPU',
    category_slug: 'cpu',
    category_name: 'CPU',
    product_type_name: 'CPU',
    manufacturer_name: 'M',
    image_url: '/cpu.jpg',
    price_rub: '20000.00',
    short_specs: ['8 ядер'],
    is_active: true,
    availability: 'in_stock',
    stock_quantity: 3,
    product_url: '/products/cpu',
  }

  it('parses the authoritative budget maximum of proposals and change sets', () => {
    const proposal = parseBuildProposal({
      proposal_id: 'p1',
      title: 'Предложенная конфигурация',
      reason: '',
      items: [{ slot: 'cpu', product_id: 1, product: rawProduct }],
      missing_slots: [],
      total_price_rub: '20000.00',
      compatibility: null,
      baseline_signature: 'sig',
      apply_mode: 'fill_empty',
      editing_build_id: null,
      budget_max_rub: '150000.00',
    })
    expect(proposal?.budgetMaxRub).toBe(150000)

    const changeset = parseChangeSet({
      proposal_id: 'c1',
      title: 'Изменения',
      reason: '',
      baseline_signature: 'sig',
      changes: [],
      total_before: null,
      total_after: '20000.00',
      compatibility: null,
      reversal_of: null,
      apply_mode: 'review_replacements',
      budget_max_rub: '150000.00',
    })
    expect(changeset?.budgetMaxRub).toBe(150000)
  })

  it('omits the maximum when the payload has none (backward compatible)', () => {
    const proposal = parseBuildProposal({
      proposal_id: 'p1',
      title: 't',
      reason: '',
      items: [],
      missing_slots: [],
      total_price_rub: '0',
      compatibility: null,
      baseline_signature: 'sig',
      apply_mode: 'fill_empty',
      editing_build_id: null,
    })
    expect(proposal?.budgetMaxRub).toBeNull()
  })

  it('sends max_total_rub to the pre-application validation when present', () => {
    const target: ApplyTarget = {
      proposalId: 'p1',
      baselineSignature: 'sig',
      applyMode: 'fill_empty',
      totalPriceRub: 20000,
      slots: {
        cpu: 1,
        mobo: null,
        gpu: null,
        ram: null,
        storage: null,
        psu: null,
        case: null,
        cooling: null,
      },
      conflicts: [],
      replaceAll: false,
      budgetMaxRub: 150000,
    }
    const request = buildValidationRequest(target, 'sig')
    expect(request.max_total_rub).toBe(150000)
    expect(request.expected_total_rub).toBe(20000)

    const unconstrained = buildValidationRequest({ ...target, budgetMaxRub: null }, 'sig')
    expect(unconstrained.max_total_rub).toBeUndefined()
  })

  it('detects a proposal with no applicable changes', () => {
    useBuilderStore.getState().clearAll()
    const slots = {
      cpu: 1,
      mobo: null,
      gpu: null,
      ram: null,
      storage: null,
      psu: null,
      case: null,
      cooling: null,
    }
    const target: ApplyTarget = {
      proposalId: 'p1',
      baselineSignature: 'sig',
      applyMode: 'fill_empty',
      totalPriceRub: 20000,
      slots,
      conflicts: [],
      replaceAll: false,
    }
    expect(targetHasChanges(target)).toBe(true)
    expect(targetHasChanges({ ...target, stale: true })).toBe(false)
  })
})
