import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/features/ai-chat/aiChat.css'), 'utf8')
const ruAi = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src/i18n/locales/ru.ai.json'), 'utf8'),
)
const enAi = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src/i18n/locales/en.ai.json'), 'utf8'),
)

function ruleBody(selector: string): string {
  const index = css.indexOf(selector)
  expect(index, `selector ${selector} must exist`).toBeGreaterThanOrEqual(0)
  const open = css.indexOf('{', index)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

describe('expanded desktop chat sizing', () => {
  it('enlarges the expanded dialog moderately and preserves compact dimensions', () => {
    const expanded = ruleBody('.pc-ai-panel--expanded {')
    expect(expanded).toContain('width: min(1080px, calc(100vw - 96px))')
    expect(expanded).toContain('height: min(800px, calc(100dvh - 96px))')
    expect(expanded).toContain('margin: auto')

    const compact = ruleBody('.pc-ai-panel--compact {')
    expect(compact).toContain('width: 440px')
    expect(compact).toContain('height: 600px')
  })

  it('widens assistant content to approximately 780px', () => {
    const assistant = ruleBody('.pc-ai-message--assistant {')
    expect(assistant).toContain('max-width: min(100%, 780px)')
  })
})

describe('AI product card availability alignment', () => {
  it('always places availability beneath the price in a bottom-anchored column', () => {
    const meta = ruleBody('.pc-ai-product__meta {')
    expect(meta).toContain('flex-direction: column')
    expect(meta).toContain('margin-top: auto')
    expect(meta).not.toContain('flex-wrap: wrap')
    expect(meta).not.toContain('space-between')

    const body = ruleBody('.pc-ai-product__body {\n  display: flex;')
    expect(body).toContain('flex-direction: column')
    expect(body).toContain('flex: 1 1 auto')
  })

  it('keeps both stock state styles available', () => {
    expect(css).toContain(".pc-ai-product__stock[data-availability='in_stock']")
    expect(css).toContain(".pc-ai-product__stock[data-availability='out_of_stock']")
  })
})

describe('localized confirmation and attachment errors', () => {
  it('contains Russian and English recovery and validation keys', () => {
    for (const dictionary of [ruAi, enAi]) {
      const apply = dictionary.ai_chat.apply
      for (const key of [
        'confirmationPending',
        'confirmationRetry',
        'confirmationPriceChanged',
        'confirmationUnauthorized',
        'confirmationNetwork',
        'confirmationServerError',
        'confirmationStale',
        'alreadyAppliedConfiguration',
        'alreadyAppliedChanges',
      ]) {
        expect(apply[key], key).toBeTruthy()
      }
      const composer = dictionary.ai_chat.composer
      for (const key of ['rejectType', 'rejectSize', 'rejectCount', 'rejectMismatch', 'rejectDecode']) {
        expect(composer[key], key).toBeTruthy()
      }
    }
  })
})
