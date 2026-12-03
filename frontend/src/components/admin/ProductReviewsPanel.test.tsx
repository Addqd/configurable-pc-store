import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ProductReviewsPanel } from './ProductReviewsPanel'
import { render } from '../../test-utils'
import { Toaster } from '../ui/sonner'
import {
  adminReviewFixture, callsTo, jsonResponse, noContent, requestBody, reviewFixture, reviewsPageFixture,
  stubAdminFetch,
} from '../../test-admin-api'

function setup() {
  const handler = (url: URL, init: RequestInit) => {
    const method = init.method ?? 'GET'
    if (url.pathname === '/api/v1/admin/reviews' && method === 'GET') return jsonResponse(reviewsPageFixture())
    if (url.pathname === '/api/v1/admin/products/7/reviews' && method === 'POST') {
      return jsonResponse({ ...reviewFixture, id: 90, source: 'admin', user_id: null, author_name: 'Новый клиент', reviewer_name: 'Новый клиент' }, 201)
    }
    const patch = /^\/api\/v1\/admin\/reviews\/(\d+)$/.exec(url.pathname)
    if (patch && method === 'PATCH') {
      const body = requestBody(init) as Record<string, unknown>
      return jsonResponse({ ...(patch[1] === '5' ? adminReviewFixture : reviewFixture), ...body })
    }
    if (url.pathname === '/api/v1/admin/reviews/1' && method === 'DELETE') return noContent()
    return undefined
  }
  const fetchMock = stubAdminFetch({ handler })
  render(<><ProductReviewsPanel productId={7} /><Toaster /></>)
  return fetchMock
}

/**
 * Moscow wall clock of a timestamp, computed by the test itself: the assertions
 * below must not be derived from the helper under test.
 */
function moscowWallClock(value: string): { date: string; time: string } {
  const date = new Date(value)
  return {
    date: new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(date),
    time: new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(date),
  }
}

const fieldValue = (editor: HTMLElement, label: string) =>
  (within(editor).getByLabelText(label) as HTMLInputElement).value

/** The editor is a real dialog overlay, not an inline panel above the table. */
const editorDialog = () => screen.getByRole('dialog')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('product review administration', () => {
  it('opens the creation form inside a modal dialog with current date/time, no delete and the required primary label', async () => {
    setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getByRole('button', { name: 'Добавить отзыв' }))

    const editor = editorDialog()
    expect(editor.getAttribute('aria-modal')).toBe('true')
    expect(within(editor).getByRole('heading', { name: 'Добавление отзыва' })).toBeTruthy()
    expect((within(editor).getByLabelText('Имя клиента') as HTMLInputElement).value).toBe('')
    expect((within(editor).getByLabelText('Текст отзыва') as HTMLTextAreaElement).value).toBe('')
    expect(within(editor).getByText('0 из 5')).toBeTruthy()
    expect((within(editor).getByLabelText('Дата') as HTMLInputElement).value).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect((within(editor).getByLabelText('Время') as HTMLInputElement).value).toMatch(/^\d{2}:\d{2}$/)
    expect(within(editor).getByRole('button', { name: 'Добавить отзыв' })).toBeTruthy()
    expect(within(editor).queryByRole('button', { name: 'Удалить отзыв' })).toBeNull()
    expect(within(editor).getByLabelText('Имя клиента').getAttribute('aria-required')).toBe('true')
    expect(within(editor).getByRole('radiogroup').getAttribute('aria-required')).toBe('true')
  })

  it('creates an administrative review with the submitted values', async () => {
    const fetchMock = setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getByRole('button', { name: 'Добавить отзыв' }))
    const editor = editorDialog()

    fireEvent.change(within(editor).getByLabelText('Имя клиента'), { target: { value: 'Новый клиент' } })
    fireEvent.click(within(editor).getByRole('radio', { name: 'Оценка 5 из 5' }))
    fireEvent.change(within(editor).getByLabelText('Текст отзыва'), { target: { value: 'Всё отлично!' } })
    const entered = { date: fieldValue(editor, 'Дата'), time: fieldValue(editor, 'Время') }
    fireEvent.click(within(editor).getByRole('button', { name: 'Добавить отзыв' }))

    expect(await screen.findByText('Отзыв создан')).toBeTruthy()
    const post = callsTo(fetchMock, '/api/v1/admin/products/7/reviews').find(([, init]) => init.method === 'POST')
    const body = requestBody(post?.[1] ?? {}) as Record<string, unknown>
    expect(body.author_name).toBe('Новый клиент')
    expect(body.rating).toBe(5)
    expect(body.body).toBe('Всё отлично!')
    expect(body.is_published).toBe(true)
    expect(body.store_reply).toBeNull()
    // The stored instant is exactly the Moscow wall clock that was on screen.
    expect(typeof body.displayed_at).toBe('string')
    expect(moscowWallClock(body.displayed_at as string)).toEqual(entered)
  })

  it('starts a new review from the current Moscow date and time, not the device clock', async () => {
    // A New York device is a different calendar day for part of every Moscow day.
    vi.stubEnv('TZ', 'America/New_York')
    setup()
    await screen.findByText('Клиент 1')

    const before = moscowWallClock(new Date().toISOString())
    fireEvent.click(screen.getByRole('button', { name: 'Добавить отзыв' }))
    const after = moscowWallClock(new Date().toISOString())

    const editor = editorDialog()
    const shown = { date: fieldValue(editor, 'Дата'), time: fieldValue(editor, 'Время') }
    // The minute the dialog opened is either the one before or the one after.
    expect([before, after]).toContainEqual(shown)
    // Control: the device clock really is offset from Moscow in this test.
    expect(new Date().getTimezoneOffset()).not.toBe(-180)
  })

  it('opens an existing review with the Moscow date and time of its timestamp', async () => {
    vi.stubEnv('TZ', 'America/New_York')
    setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])

    const editor = editorDialog()
    // 2026-11-17T14:30:00Z is 17:30 in Moscow and 09:30 on the stubbed device.
    expect(fieldValue(editor, 'Дата')).toBe('2026-11-17')
    expect(fieldValue(editor, 'Время')).toBe('17:30')
    expect(new Date(reviewFixture.displayed_at).getHours()).toBe(9)
  })

  it('populates edit mode, locks customer content and keeps the stored timestamp when it was not edited', async () => {
    const fetchMock = setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])

    const editor = editorDialog()
    expect((within(editor).getByLabelText('Имя клиента') as HTMLInputElement).value).toBe('Клиент 1')
    expect((within(editor).getByLabelText('Имя клиента') as HTMLInputElement).disabled).toBe(true)
    expect((within(editor).getByLabelText('Текст отзыва') as HTMLTextAreaElement).disabled).toBe(true)
    expect(within(editor).getByText(/Отзыв написан клиентом/)).toBeTruthy()
    expect(within(editor).getByRole('button', { name: 'Удалить отзыв' })).toBeTruthy()

    fireEvent.change(within(editor).getByLabelText('Ответ магазина'), { target: { value: 'Новый ответ' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Сохранить изменения' }))

    expect(await screen.findByText('Ответ магазина сохранён')).toBeTruthy()
    const patch = callsTo(fetchMock, '/api/v1/admin/reviews/1').find(([, init]) => init.method === 'PATCH')
    const body = requestBody(patch?.[1] ?? {}) as Record<string, unknown>
    // #6: only the field that actually changed travels, plus the precondition.
    // `displayed_at` is omitted so the stored seconds survive an unrelated edit, and
    // `is_published` is omitted because it was not touched: re-sending it would
    // overwrite a concurrent publication change by another administrator.
    expect(Object.keys(body).sort()).toEqual(['expected_updated_at', 'store_reply'])
    expect(body.store_reply).toBe('Новый ответ')
    expect(body.expected_updated_at).toBe(reviewFixture.updated_at)
  })

  it('sends the Moscow instant when only the time control was changed', async () => {
    const fetchMock = setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])

    const editor = editorDialog()
    fireEvent.change(within(editor).getByLabelText('Время'), { target: { value: '09:15' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Сохранить изменения' }))

    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/admin/reviews/1').some(([, init]) => init.method === 'PATCH')).toBe(true))
    const patch = callsTo(fetchMock, '/api/v1/admin/reviews/1').find(([, init]) => init.method === 'PATCH')
    const body = requestBody(patch?.[1] ?? {}) as Record<string, unknown>
    // 09:15 Moscow on the stored Moscow day (17.11.2026) is 06:15 UTC.
    expect(body.displayed_at).toBe('2026-11-17T06:15:00.000Z')
  })

  it('sends the Moscow instant when only the date control was changed', async () => {
    const fetchMock = setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])

    const editor = editorDialog()
    fireEvent.change(within(editor).getByLabelText('Дата'), { target: { value: '2026-11-18' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Сохранить изменения' }))

    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/admin/reviews/1').some(([, init]) => init.method === 'PATCH')).toBe(true))
    const patch = callsTo(fetchMock, '/api/v1/admin/reviews/1').find(([, init]) => init.method === 'PATCH')
    const body = requestBody(patch?.[1] ?? {}) as Record<string, unknown>
    // The unchanged time stays 17:30 Moscow, so the new day is 14:30 UTC.
    expect(body.displayed_at).toBe('2026-11-18T14:30:00.000Z')
  })

  it('keeps the stored timestamp when only content, rating or publication changed', async () => {
    const fetchMock = setup()
    await screen.findByText('Клиент 5')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[1])

    const editor = editorDialog()
    // An administrator-authored review has editable content, but the timestamp
    // is still only sent when its controls change.
    expect((within(editor).getByLabelText('Имя клиента') as HTMLInputElement).disabled).toBe(false)
    expect(fieldValue(editor, 'Время')).toBe('17:30')
    fireEvent.change(within(editor).getByLabelText('Текст отзыва'), { target: { value: 'Обновлённый текст' } })
    fireEvent.click(within(editor).getByRole('radio', { name: 'Оценка 3 из 5' }))
    fireEvent.click(within(editor).getByRole('switch', { name: 'Публикация' }))
    fireEvent.click(within(editor).getByRole('button', { name: 'Сохранить изменения' }))

    await waitFor(() => expect(callsTo(fetchMock, '/api/v1/admin/reviews/5').some(([, init]) => init.method === 'PATCH')).toBe(true))
    const patch = callsTo(fetchMock, '/api/v1/admin/reviews/5').find(([, init]) => init.method === 'PATCH')
    const body = requestBody(patch?.[1] ?? {}) as Record<string, unknown>
    // `author_name` is unchanged here, so it is not re-sent (#6).
    expect(Object.keys(body).sort()).toEqual(['body', 'expected_updated_at', 'is_published', 'rating'])
    expect(body.rating).toBe(3)
    expect(body.is_published).toBe(false)
    // The unchanged shop reply is not re-sent (#6).
    expect(body.store_reply).toBeUndefined()
  })

  it('does not rewrite a stored timestamp that carries seconds', async () => {
    const stored = { ...reviewFixture, displayed_at: '2026-11-17T14:30:47Z', created_at: '2026-11-17T14:30:47Z' }
    const fetchMock = stubAdminFetch({
      handler: (url, init) => {
        const method = init.method ?? 'GET'
        if (url.pathname === '/api/v1/admin/reviews' && method === 'GET') {
          return jsonResponse(reviewsPageFixture([stored]))
        }
        if (url.pathname === '/api/v1/admin/reviews/1' && method === 'PATCH') {
          return jsonResponse({ ...stored, ...(requestBody(init) as Record<string, unknown>) })
        }
        return undefined
      },
    })
    render(<><ProductReviewsPanel productId={7} /><Toaster /></>)
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])

    const editor = editorDialog()
    expect(fieldValue(editor, 'Время')).toBe('17:30')
    fireEvent.change(within(editor).getByLabelText('Ответ магазина'), { target: { value: 'Спасибо, рады стараться!' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Сохранить изменения' }))

    expect(await screen.findByText('Ответ магазина сохранён')).toBeTruthy()
    const patch = callsTo(fetchMock, '/api/v1/admin/reviews/1').find(([, init]) => init.method === 'PATCH')
    const body = requestBody(patch?.[1] ?? {}) as Record<string, unknown>
    // Omitting the field is what preserves the stored `:47` seconds.
    expect('displayed_at' in body).toBe(false)
  })

  it('rejects an emptied date control instead of sending a malformed timestamp', async () => {
    const fetchMock = setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])

    const editor = editorDialog()
    fireEvent.change(within(editor).getByLabelText('Дата'), { target: { value: '' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Сохранить изменения' }))

    expect(within(editor).getByText('Проверьте заполнение полей.')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBe(editor)
    expect(callsTo(fetchMock, '/api/v1/admin/reviews/1').some(([, init]) => init.method === 'PATCH')).toBe(false)
  })

  it('deletes only after confirming in the shared deletion modal', async () => {
    const fetchMock = setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])
    const editor = editorDialog()
    fireEvent.click(within(editor).getByRole('button', { name: 'Удалить отзыв' }))

    expect(screen.getByRole('heading', { name: 'Удалить отзыв?' })).toBeTruthy()
    expect(screen.getByText(/Этот отзыв будет безвозвратно удалён/)).toBeTruthy()
    expect(callsTo(fetchMock, '/api/v1/admin/reviews/1').some(([, init]) => init.method === 'DELETE')).toBe(false)

    // The confirmation is the topmost dialog; the editor stays underneath it.
    const confirmation = screen.getAllByRole('dialog').at(-1) as HTMLElement
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Удалить' }))
    expect(await screen.findByText('Отзыв удалён')).toBeTruthy()
    await waitFor(() => {
      expect(callsTo(fetchMock, '/api/v1/admin/reviews/1').some(([, init]) => init.method === 'DELETE')).toBe(true)
    })
  })
})

describe('#10 review editor protects its moderation draft', () => {
  it('closes an unchanged editor without asking', async () => {
    setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])
    await screen.findByRole('dialog')

    fireEvent.click(within(editorDialog()).getByRole('button', { name: 'Отмена' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText('Покинуть страницу?')).toBeNull()
  })

  it('asks before discarding a changed reply and keeps it on «continue editing»', async () => {
    setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])
    const editor = await screen.findByRole('dialog')
    fireEvent.change(within(editor).getByLabelText('Ответ магазина'), { target: { value: 'Черновик ответа' } })

    fireEvent.click(within(editorDialog()).getByRole('button', { name: 'Отмена' }))

    // The discard confirmation is a nested dialog above the editor, which stays mounted.
    expect(await screen.findByText('Покинуть страницу?')).toBeTruthy()
    expect(screen.getAllByRole('dialog')).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Остаться' }))

    await waitFor(() => expect(screen.queryByText('Покинуть страницу?')).toBeNull())
    // The draft survives: read the field directly, since two dialogs shared the role.
    expect((screen.getByLabelText('Ответ магазина') as HTMLTextAreaElement).value).toBe('Черновик ответа')
  })

  it('closes once when the discard is confirmed', async () => {
    setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])
    const editor = await screen.findByRole('dialog')
    fireEvent.change(within(editor).getByLabelText('Ответ магазина'), { target: { value: 'Черновик ответа' } })

    fireEvent.click(within(editorDialog()).getByRole('button', { name: 'Отмена' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Закрыть без сохранения' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('does not stack the discard confirmation on the delete confirmation', async () => {
    setup()
    await screen.findByText('Клиент 1')
    fireEvent.click(screen.getAllByRole('button', { name: 'Изменить' })[0])
    const editor = await screen.findByRole('dialog')
    fireEvent.change(within(editor).getByLabelText('Ответ магазина'), { target: { value: 'Черновик ответа' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Удалить отзыв' }))
    await screen.findByText('Удалить отзыв?')

    // While the deletion confirmation owns the screen, a close attempt must not
    // open a second overlay.
    fireEvent.keyDown(document, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByText('Покинуть страницу?')).toBeNull())
  })
})