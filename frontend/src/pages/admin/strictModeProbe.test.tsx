import { StrictMode, useEffect, useRef } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

/**
 * The development lifecycle contract behind the product form's `mountedRef`.
 *
 * `main.tsx` mounts the application inside `<StrictMode>`, which runs an extra
 * setup → cleanup → setup cycle for every effect. `AdminProductFormPage` keeps its
 * mounted flag in a ref so a late "load latest version" response cannot be applied
 * after the form is gone, and that flag must still read «mounted» after the extra
 * cycle — otherwise a valid recovery response is dropped on a mounted form.
 *
 * React Router's `RouterProvider` commits route elements in a later pass, so a
 * component rendered through the router does not receive the double cycle in a
 * jsdom test. The contract is therefore asserted directly, with the exact effect
 * shape used by the page, mounted in a real `<StrictMode>` — no simulated cleanup
 * and no manual ref mutation.
 */

/** The shape the page used before the fix: cleanup only, setup never restores. */
function AsymmetricProbe({ report }: { report: (mounted: boolean) => void }) {
  const mountedRef = useRef(true)
  useEffect(() => () => {
    mountedRef.current = false
  }, [])
  useEffect(() => { report(mountedRef.current) })
  return null
}

/** The fixed shape: setup restores the flag on every mount cycle. */
function SymmetricProbe({ report }: { report: (mounted: boolean) => void }) {
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useEffect(() => { report(mountedRef.current) })
  return null
}

/** Collects every report a probe emits, so the last one is its settled state. */
function probeHost(Probe: (props: { report: (mounted: boolean) => void }) => null) {
  const reports: boolean[] = []
  render(<StrictMode><span data-testid="host" /><Probe report={(mounted) => reports.push(mounted)} /></StrictMode>)
  return reports
}

describe('StrictMode mounted-ref lifecycle', () => {
  afterEach(() => { cleanup() })

  it('an asymmetric effect leaves the flag false on a mounted component', async () => {
    const reports = probeHost(AsymmetricProbe)
    await waitFor(() => expect(screen.getByTestId('host')).toBeTruthy())
    await waitFor(() => expect(reports.length).toBeGreaterThan(1))

    // Documents the original defect: the last setup reported «unmounted».
    expect(reports.at(-1)).toBe(false)
  })

  it('a symmetric effect keeps reporting «mounted» after the extra cycle', async () => {
    const reports = probeHost(SymmetricProbe)
    await waitFor(() => expect(screen.getByTestId('host')).toBeTruthy())
    await waitFor(() => expect(reports.length).toBeGreaterThan(1))

    // The fixed contract: every setup restores true, so the settled state is true.
    expect(reports.at(-1)).toBe(true)
    expect(reports).not.toContain(false)
  })
})
