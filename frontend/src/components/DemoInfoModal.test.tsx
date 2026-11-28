import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DemoInfoModal } from './DemoInfoModal'
import i18n from '../i18n'

vi.mock('react-icons/fi', () => ({ FiX: () => <div data-testid="fi-x" /> }))

const BODY_1 =
  'Этот сайт является демонстрационным проектом, созданным для портфолио разработчика. Он предназначен для демонстрации навыков веб-разработки, работы с frontend и backend, разворачивания приложения на VPS, а также проектирования красивых интерфейсов (UI/UX).'
const BODY_2 =
  'Представленные товары, цены и прочий реалистичный функционал, в том числе демо-оплата - используются исключительно в демонстрационных целях. Сайт не осуществляет реальную продажу товаров, не получает никакой прибыли (по факту, только убытки за счет расходов на аренду серверов) и не несет цели ввести кого либо в заблуждение.'

const dialog = () => screen.queryByRole('dialog')

describe('DemoInfoModal', () => {
  beforeEach(() => {
    cleanup()
    document.body.style.overflow = ''
  })
  afterEach(async () => {
    cleanup()
    document.body.style.overflow = ''
    await act(async () => { await i18n.changeLanguage('ru') })
  })

  it('renders nothing while no entry is selected', () => {
    render(<DemoInfoModal titleKey={null} onClose={() => {}} />)
    expect(dialog()).toBeNull()
  })

  it('uses the selected footer key as the only dynamic part', () => {
    const { unmount } = render(<DemoInfoModal titleKey="footer.privacy" onClose={() => {}} />)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Политика конфиденциальности')
    expect(screen.getByText(BODY_1)).toBeTruthy()
    expect(screen.getByText(BODY_2)).toBeTruthy()
    unmount()

    render(<DemoInfoModal titleKey="footer.telegram" onClose={() => {}} />)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Telegram')
    expect(screen.getByText(BODY_1)).toBeTruthy()
    expect(screen.getByText(BODY_2)).toBeTruthy()
  })

  it('exposes the accessible dialog contract', () => {
    render(<DemoInfoModal titleKey="footer.offer" onClose={() => {}} />)
    const element = screen.getByRole('dialog')
    const heading = element.querySelector('h2')
    expect(element.getAttribute('aria-modal')).toBe('true')
    expect(heading?.id).toBeTruthy()
    expect(element.getAttribute('aria-labelledby')).toBe(heading?.id)
    expect(heading?.textContent).toBe('Публичная оферта')
    expect(screen.getByRole('button', { name: 'Закрыть' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Понятно' })).toBeTruthy()
  })

  it('moves the focus into the dialog on open and back on unmount', () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()
    const { unmount } = render(<DemoInfoModal titleKey="footer.faq" onClose={() => {}} />)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    unmount()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  it('locks the scroll while mounted and restores the previous value', () => {
    document.body.style.overflow = 'scroll'
    const { unmount } = render(<DemoInfoModal titleKey="footer.email" onClose={() => {}} />)
    expect(document.body.style.overflow).toBe('hidden')
    unmount()
    expect(document.body.style.overflow).toBe('scroll')
  })

  it('reports Escape and removes its document listener on unmount', () => {
    const onClose = vi.fn()
    const { unmount } = render(<DemoInfoModal titleKey="footer.phone" onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes on a backdrop press only', () => {
    const onClose = vi.fn()
    render(<DemoInfoModal titleKey="footer.warranty" onClose={onClose} />)
    const element = screen.getByRole('dialog')
    fireEvent.mouseDown(element)
    fireEvent.mouseDown(screen.getByText(BODY_2))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.mouseDown(element.parentElement as HTMLElement)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes from the close icon and from the confirmation button', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const { unmount } = render(<DemoInfoModal titleKey="footer.terms" onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()

    render(<DemoInfoModal titleKey="footer.terms" onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: 'Понятно' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('localises the confirmation and close controls', async () => {
    await act(async () => { await i18n.changeLanguage('en') })
    render(<DemoInfoModal titleKey="footer.delivery" onClose={() => {}} />)
    expect(dialog()?.querySelector('h2')?.textContent).toBe('Delivery and payment')
    expect(screen.getByRole('button', { name: 'Understood' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  })
})
