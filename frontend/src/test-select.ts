import { fireEvent, screen } from '@testing-library/react'

/**
 * Interaction helpers for the shared `Select` (`components/ui/select.tsx`) in
 * jsdom.
 *
 * The control is no longer a native `<select>`, so a test drives it the way a
 * person does — open, pick — instead of assigning `event.target.value`. Options
 * carry their value in `data-value`, which keeps the helpers independent from the
 * localized labels.
 */

/** Opens the control and clicks the option with this value. */
export function selectOption(trigger: HTMLElement, value: string): void {
  fireEvent.click(trigger)
  const option = screen
    .getAllByRole('option')
    .find((node) => node.getAttribute('data-value') === value)
  if (!option) throw new Error(`no option with value "${value}"`)
  fireEvent.click(option)
}

/** Opens the control and returns the values of its options, in order. */
export function openOptionValues(trigger: HTMLElement): Array<string | null> {
  fireEvent.click(trigger)
  const values = screen.getAllByRole('option').map((node) => node.getAttribute('data-value'))
  fireEvent.keyDown(trigger, { key: 'Escape' })
  return values
}

/** The value the control currently holds, read without opening the panel. */
export function selectedOptionValue(trigger: HTMLElement): string | null {
  return trigger.getAttribute('data-value')
}
