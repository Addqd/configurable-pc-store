import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { i18n } from '../../i18n'
import { AIChatComposer } from './AIChatComposer'
import {
  getAttachmentFile,
  releaseAttachmentFiles,
  resetAttachmentRegistry,
} from './attachments'

/**
 * Composer attachment races:
 *  - rapid replacement: a late decode of a superseded pick is discarded and its
 *    preview/File references are released;
 *  - rejected send: the attachment is kept instead of silently lost.
 */

function pngFile(name: string): File {
  const file = new File(['x'], name, { type: 'image/png' })
  Object.defineProperty(file, 'size', { value: 1024 })
  return file
}

interface Deferred {
  resolve: (value: { width: number; height: number; close: () => void }) => void
  reject: (error: Error) => void
}

let decoders: Deferred[] = []
let created = 0
let revoked: string[] = []

function renderComposer(onSend: (input: unknown) => string | null) {
  const props = {
    draft: 'Найди похожую',
    onDraftChange: vi.fn(),
    processing: false,
    placeholder: 'Напишите сообщение...',
    onSend,
    onCancel: vi.fn(),
    focusToken: 0,
  }
  render(<AIChatComposer {...props} />)
  return props
}

function fileInput(): HTMLInputElement {
  return document.querySelector('input[type="file"]') as HTMLInputElement
}

beforeEach(async () => {
  await i18n.changeLanguage('ru')
  resetAttachmentRegistry()
  decoders = []
  created = 0
  revoked = []
  URL.createObjectURL = vi.fn(() => {
    created += 1
    return `blob:test/${created}`
  })
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url)
  })
  vi.stubGlobal('createImageBitmap', (_blob: Blob) =>
    new Promise((resolve, reject) => {
      decoders.push({ resolve, reject })
    }),
  )
})

afterEach(() => {
  cleanup()
  resetAttachmentRegistry()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('composer attachment races', () => {
  it('discards and releases a superseded decode after a rapid replacement', async () => {
    renderComposer(() => 'run-1')
    fireEvent.change(fileInput(), { target: { files: [pngFile('first.png')] } })
    // The second pick arrives while the first decode is still pending.
    fireEvent.change(fileInput(), { target: { files: [pngFile('second.png')] } })
    expect(decoders).toHaveLength(2)

    // The stale first decode resolves after the newer second one.
    decoders[1].resolve({ width: 32, height: 24, close: vi.fn() })
    await waitFor(() => expect(screen.getByText('second.png')).toBeTruthy())
    decoders[0].resolve({ width: 32, height: 24, close: vi.fn() })

    expect(screen.queryByText('first.png')).toBeNull()
    expect(screen.getByText('second.png')).toBeTruthy()
    // Only the surviving attachment keeps a File reference; the superseded one
    // was released together with its object URL.
    await waitFor(() => expect(revoked.length).toBeGreaterThanOrEqual(1))
  })

  it('keeps the attachment when the send is rejected', async () => {
    const onSend = vi.fn(() => null)
    renderComposer(onSend)
    fireEvent.change(fileInput(), { target: { files: [pngFile('gpu.png')] } })
    decoders[0].resolve({ width: 32, height: 24, close: vi.fn() })
    await waitFor(() => expect(screen.getByText('gpu.png')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Отправить сообщение' }))
    expect(onSend).toHaveBeenCalledTimes(1)
    // The rejected send (for example a run already pending) must not drop it.
    expect(screen.getByText('gpu.png')).toBeTruthy()
  })

  it('clears the attachment after a successful send and keeps the preview for the message', async () => {
    const onSend = vi.fn(() => 'run-2')
    renderComposer(onSend)
    fireEvent.change(fileInput(), { target: { files: [pngFile('gpu.png')] } })
    decoders[0].resolve({ width: 32, height: 24, close: vi.fn() })
    await waitFor(() => expect(screen.getByText('gpu.png')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Отправить сообщение' }))
    expect(onSend).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByText('gpu.png')).toBeNull())
    // The sent attachment preview was not revoked; the binary reference is
    // released by the adapter after processing.
    expect(revoked).toHaveLength(0)
    const sent = (onSend.mock.calls[0] as unknown[])[0] as {
      attachments: { id: string }[]
    }
    expect(getAttachmentFile(sent.attachments[0].id)).not.toBeNull()
    releaseAttachmentFiles([sent.attachments[0].id])
    expect(getAttachmentFile(sent.attachments[0].id)).toBeNull()
  })
})
