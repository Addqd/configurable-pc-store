import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { i18n } from '../../i18n'
import { DateFilterField } from './DateFilterField'

/**
 * The admin date filter keeps one date format (`dd.MM.yyyy`) in both languages; only
 * the placeholder that shows the format follows the interface language.
 */
afterEach(async () => {
  cleanup()
  await act(async () => { await i18n.changeLanguage('ru') })
})

const renderField = () => render(<DateFilterField id="admin-date-from" label="С даты" value="" onChange={() => {}} />)

describe('admin date filter field', () => {
  it('shows the Russian placeholder in the Russian interface', () => {
    renderField()
    expect(screen.getByPlaceholderText('ДД.ММ.ГГГГ')).toBeTruthy()
  })

  it('shows the English placeholder without changing the date format', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    renderField()

    const input = screen.getByPlaceholderText('DD.MM.YYYY') as HTMLInputElement
    expect(screen.queryByPlaceholderText('ДД.ММ.ГГГГ')).toBeNull()
    // The same established `dd.MM.yyyy` mask still formats a typed date.
    fireEvent.change(input, { target: { value: '01022026' } })
    expect(input.value).toBe('01.02.2026')
  })
})
