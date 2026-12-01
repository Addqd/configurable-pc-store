import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import i18n from '../i18n'
import { useAccountStore } from '../stores/accountStore'
import { useThemeStore } from '../stores/themeStore'
import { useUIStore } from '../stores/uiStore'
import { LanguageSwitcher } from './LanguageSwitcher'

afterEach(async () => { cleanup(); await i18n.changeLanguage('ru'); localStorage.removeItem('pc-builder-lang') })

describe('LanguageSwitcher RUS/ENG', () => {
  it('opens exactly the two existing options', async () => {
    await i18n.changeLanguage('ru')
    render(<LanguageSwitcher />)
    fireEvent.click(screen.getByRole('button', { name: /язык|language/i }))
    const choices = screen.getAllByRole('menuitemradio')
    expect(choices).toHaveLength(2)
    expect(choices.map((choice) => choice.textContent)).toEqual(['RUS', 'ENG'])
    expect(choices.map((choice) => choice.getAttribute('aria-checked'))).toEqual([
      'true',
      'false',
    ])
  })

  it('keeps the narrow panel anchored to the trigger right edge', async () => {
    await i18n.changeLanguage('ru')
    render(<LanguageSwitcher />)
    fireEvent.click(screen.getByRole('button', { name: /язык|language/i }))
    const panel = screen.getByRole('menu')
    // Nominal 96px panel, still right-aligned and 4px below the trigger.
    expect(panel.className).toContain('w-24')
    expect(panel.className).toContain('right-0')
    expect(panel.className).toContain('top-full')
    expect(panel.className).toContain('mt-1')
    expect(panel.className).not.toContain('w-32')
  })

  it('opens the two vertical options and persists selection without reload', async () => {
    await i18n.changeLanguage('ru')
    render(<LanguageSwitcher />)
    const toggle = screen.getByRole('button', { name: /язык|language/i })
    fireEvent.click(toggle)
    const choices = screen.getAllByRole('menuitemradio')
    expect(choices).toHaveLength(2)
    fireEvent.click(choices[1])
    expect(i18n.language).toBe('en')
    expect(localStorage.getItem('pc-builder-lang')).toBe('en')
    expect(screen.queryByRole('menuitemradio')).toBeNull()
  })

  it('closes with Escape and restores focus', async () => {
    await i18n.changeLanguage('ru')
    render(<LanguageSwitcher />)
    const toggle = screen.getByRole('button', { name: /язык|language/i })
    fireEvent.click(toggle)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menuitemradio')).toBeNull()
    expect(document.activeElement).toBe(toggle)
  })

  it('switches the language without resetting account, theme or UI state', async () => {
    await i18n.changeLanguage('ru')
    // Representative state that a language switch must leave untouched.
    useAccountStore.setState({
      accounts: { '42': { account: { id: '42', email: 'a@example.test', username: 'a', displayName: 'A', avatar: '', createdAt: 0 } } },
      activeAccountId: '42',
    })
    useThemeStore.setState({ isDark: true })
    useUIStore.setState({ authModalOpen: false })

    render(<LanguageSwitcher />)
    fireEvent.click(screen.getByRole('button', { name: /язык|language/i }))
    fireEvent.click(screen.getAllByRole('menuitemradio')[1])

    await waitFor(() => expect(i18n.language).toBe('en'))
    // Only the language (and its saved choice) changes.
    expect(useAccountStore.getState().activeAccountId).toBe('42')
    expect(useThemeStore.getState().isDark).toBe(true)
    expect(useUIStore.getState().authModalOpen).toBe(false)
    expect(localStorage.getItem('pc-builder-lang')).toBe('en')

    // The chosen language is the saved one, so a reload restarts in English.
    useAccountStore.setState({ accounts: {}, activeAccountId: null })
    useThemeStore.setState({ isDark: false })
  })
})
