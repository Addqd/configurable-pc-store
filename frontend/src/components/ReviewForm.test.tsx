import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ReviewForm } from './ReviewForm'
import { DiscardChangesDialog } from './DiscardChangesDialog'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const renderForm = (props: Partial<Parameters<typeof ReviewForm>[0]> = {}) => {
  const onClose = vi.fn()
  const onSubmit = vi.fn(() => Promise.resolve())
  render(<ReviewForm onSubmit={onSubmit} onClose={onClose} {...props} />)
  return { onClose, onSubmit }
}

const textField = () => screen.getByLabelText('Текст отзыва') as HTMLTextAreaElement

describe('#10 ReviewForm protects an unsaved review draft', () => {
  it('closes an unchanged form without asking', () => {
    const { onClose } = renderForm()

    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('asks before discarding typed text and keeps it on «continue editing»', async () => {
    const { onClose } = renderForm()
    fireEvent.change(textField(), { target: { value: 'Мой отзыв' } })

    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))

    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toBeTruthy()
    // Nothing is closed yet.
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Продолжить редактирование' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    // The draft, the rating and the form itself survive.
    expect(textField().value).toBe('Мой отзыв')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('discards once when the discard is confirmed', async () => {
    const { onClose } = renderForm()
    fireEvent.change(textField(), { target: { value: 'Мой отзыв' } })

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть форму' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Закрыть без сохранения' }))

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('treats a changed rating as unsaved work', async () => {
    const { onClose } = renderForm()

    fireEvent.click(screen.getByRole('button', { name: 'Оставить 3 звезды' }))
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))

    expect(await screen.findByRole('alertdialog')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('stops warning when the text is reverted to the original', () => {
    const { onClose } = renderForm()
    fireEvent.change(textField(), { target: { value: 'Мой отзыв' } })
    fireEvent.change(textField(), { target: { value: '' } })

    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))

    // No confirmation: the draft equals the baseline again.
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the draft and the form open when the submission fails', async () => {
    const onSubmit = vi.fn(() => Promise.reject(new Error('boom')))
    const onClose = vi.fn()
    render(<ReviewForm onSubmit={onSubmit} onClose={onClose} />)
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Иван' } })
    fireEvent.change(textField(), { target: { value: 'Мой отзыв' } })

    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(textField().value).toBe('Мой отзыв')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes without a warning after a confirmed submission', async () => {
    const { onClose, onSubmit } = renderForm()
    fireEvent.change(screen.getByLabelText('Имя'), { target: { value: 'Иван' } })
    fireEvent.change(textField(), { target: { value: 'Мой отзыв' } })

    fireEvent.click(screen.getByRole('button', { name: 'Отправить' }))

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

describe('#10 DiscardChangesDialog basics', () => {
  it('renders nothing when closed and a labelled alertdialog when open', () => {
    const { rerender } = render(
      <DiscardChangesDialog open={false} title="Покинуть?" description="Текст" onStay={() => {}} onDiscard={() => {}} />,
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()

    rerender(<DiscardChangesDialog open title="Покинуть?" description="Текст" onStay={() => {}} onDiscard={() => {}} />)
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
  })
})
