import { describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { afterEach } from 'vitest'
import { useOverlayMotion } from './modalMotion'

// `useReducedMotion` caches the media-query answer for the lifetime of the module
// that reads it, so the preference has to be emulated before the first render.
// This file therefore lives apart from the other Motion tests.
const queries: string[] = []
const originalMatchMedia = window.matchMedia ? window.matchMedia.bind(window) : undefined
window.matchMedia = ((query: string) => {
  queries.push(query)
  if (query.includes('prefers-reduced-motion')) {
    return {
      matches: true,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList
  }
  return originalMatchMedia ? originalMatchMedia(query) : ({ matches: false, media: query } as MediaQueryList)
}) as typeof window.matchMedia

/** Renders the shared configuration and exposes it to the assertions. */
function Probe({ report }: { report: (value: ReturnType<typeof useOverlayMotion>) => void }) {
  report(useOverlayMotion())
  return null
}

afterEach(cleanup)

describe('useOverlayMotion with prefers-reduced-motion', () => {
  it('reads the preference through Motion', () => {
    const seen: ReturnType<typeof useOverlayMotion>[] = []
    render(<Probe report={(value) => seen.push(value)} />)
    expect(queries.some((query) => query.includes('prefers-reduced-motion'))).toBe(true)
    expect(seen.length).toBeGreaterThan(0)
  })

  it('drops the travel and the timed fade of centred dialogs and drawers', () => {
    const seen: ReturnType<typeof useOverlayMotion>[] = []
    render(<Probe report={(value) => seen.push(value)} />)
    const motion = seen[seen.length - 1]
    expect(motion.enter).toEqual({ duration: 0 })
    expect(motion.exit).toEqual({ duration: 0 })
    expect(motion.shift).toBe(0)
    expect(motion.offscreenX).toBe(0)
  })
})
