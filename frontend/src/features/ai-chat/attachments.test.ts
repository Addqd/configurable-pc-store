import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AI_ATTACHMENT_MAX_BYTES,
  AI_ATTACHMENT_MAX_COUNT,
  canDecodeImage,
  classifyFile,
  extensionMatchesMime,
  getAttachmentFile,
  getAttachmentPreviewUrl,
  releaseAllAttachmentPreviews,
  releaseAttachmentFiles,
  releaseAttachmentPreviews,
  resetAttachmentRegistry,
  selectAttachmentFiles,
  selectAttachmentFilesChecked,
  validateFile,
} from './attachments'

const imageFile = (name: string, type = 'image/png', size = 1024) => {
  const file = new File(['x'], name, { type })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

let created: string[] = []
let revoked: string[] = []

beforeEach(() => {
  created = []
  revoked = []
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${created.length}`
    created.push(url)
    return url
  })
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url)
  })
})

afterEach(() => {
  resetAttachmentRegistry()
  vi.unstubAllGlobals()
})

describe('attachment validation', () => {
  it('accepts JPEG, PNG and WebP and refuses everything else', () => {
    expect(classifyFile(imageFile('photo.png'))).toBe('image')
    expect(classifyFile(imageFile('photo.jpg', 'image/jpeg'))).toBe('image')
    expect(classifyFile(imageFile('photo.webp', 'image/webp'))).toBe('image')
    // GIF is not part of the supported visual-search formats.
    expect(classifyFile(imageFile('photo.gif', 'image/gif'))).toBeNull()
    expect(classifyFile(imageFile('doc.pdf', 'application/pdf'))).toBeNull()
    expect(classifyFile(imageFile('page.html', 'text/html'))).toBeNull()
    expect(classifyFile(imageFile('vector.svg', 'image/svg+xml'))).toBeNull()
  })

  it('rejects obvious extension and MIME mismatches', () => {
    expect(extensionMatchesMime(imageFile('photo.png', 'image/png'))).toBe(true)
    expect(extensionMatchesMime(imageFile('photo.jpeg', 'image/jpeg'))).toBe(true)
    expect(extensionMatchesMime(imageFile('photo', 'image/png'))).toBe(true)
    expect(extensionMatchesMime(imageFile('photo.txt', 'image/png'))).toBe(false)
    expect(extensionMatchesMime(imageFile('photo.png', 'image/jpeg'))).toBe(false)
    expect(validateFile(imageFile('photo.txt', 'image/png'))).toBe('mismatch')
    expect(validateFile(imageFile('photo.png', 'image/jpeg'))).toBe('mismatch')
  })

  it('refuses a file above the size limit', () => {
    expect(validateFile(imageFile('ok.png', 'image/png', AI_ATTACHMENT_MAX_BYTES))).toBeNull()
    expect(validateFile(imageFile('big.png', 'image/png', AI_ATTACHMENT_MAX_BYTES + 1))).toBe('size')
  })

  it('allows exactly one customer photograph per request and reports rejections', () => {
    expect(AI_ATTACHMENT_MAX_COUNT).toBe(1)
    const selection = selectAttachmentFiles(
      [
        imageFile('first.png'),
        imageFile('notes.pdf', 'application/pdf'),
        imageFile('huge.png', 'image/png', AI_ATTACHMENT_MAX_BYTES + 1),
        imageFile('mismatch.jpg', 'image/png'),
        imageFile('second.png'),
      ],
      0,
    )
    expect(selection.items.map((item) => item.attachment.name)).toEqual(['first.png'])
    expect(selection.rejections.map((rejection) => [rejection.name, rejection.reason])).toEqual([
      ['notes.pdf', 'type'],
      ['huge.png', 'size'],
      ['mismatch.jpg', 'mismatch'],
      ['second.png', 'count'],
    ])
  })

  it('counts the attachment already present in the composer', () => {
    const selection = selectAttachmentFiles([imageFile('two.png')], 1)
    expect(selection.items).toHaveLength(0)
    expect(selection.rejections.map((rejection) => rejection.reason)).toEqual(['count'])
  })
})

describe('decodable image check', () => {
  it('accepts a decodable image and rejects an undecodable one', async () => {
    const close = vi.fn()
    const createImageBitmap = vi.fn(async (blob: Blob) => {
      if (blob instanceof File && blob.name.startsWith('broken')) {
        throw new Error('decode failed')
      }
      return { width: 32, height: 24, close }
    })
    vi.stubGlobal('createImageBitmap', createImageBitmap)

    await expect(canDecodeImage(imageFile('good.png'))).resolves.toBe(true)
    expect(close).toHaveBeenCalled()
    await expect(canDecodeImage(imageFile('broken.png'))).resolves.toBe(false)

    const good = await selectAttachmentFilesChecked([imageFile('good.png')], 0)
    expect(good.items).toHaveLength(1)
    const broken = await selectAttachmentFilesChecked([imageFile('broken.png')], 0)
    expect(broken.items).toHaveLength(0)
    expect(broken.rejections.map((item) => item.reason)).toEqual(['decode'])
    // Rejected decode never leaks an object URL or a File reference.
    expect(revoked).toHaveLength(1)
    expect(getAttachmentFile(broken.rejections[0].id)).toBeNull()
  })
})

describe('local preview and binary registry', () => {
  it('keeps the metadata-only attachment and registers the transient File', () => {
    const file = imageFile('photo.png')
    const { items } = selectAttachmentFiles([file], 0)
    const attachment = items[0].attachment
    expect(Object.keys(attachment).sort()).toEqual(['id', 'kind', 'mimeType', 'name', 'size'])
    expect(getAttachmentFile(attachment.id)).toBe(file)
    expect(getAttachmentPreviewUrl(attachment.id)).toBe('blob:test/0')

    releaseAttachmentPreviews([attachment.id])
    expect(getAttachmentPreviewUrl(attachment.id)).toBeNull()
    expect(getAttachmentFile(attachment.id)).toBeNull()
    expect(revoked).toEqual(['blob:test/0'])
  })

  it('clears only the binary after processing, keeping the sent preview', () => {
    const { items } = selectAttachmentFiles([imageFile('photo.png')], 0)
    const id = items[0].attachment.id
    releaseAttachmentFiles([id])
    expect(getAttachmentFile(id)).toBeNull()
    expect(getAttachmentPreviewUrl(id)).toBe('blob:test/0')
  })

  it('revokes every remaining preview and File on reset', () => {
    selectAttachmentFiles([imageFile('a.png')], 0)
    releaseAllAttachmentPreviews()
    expect(created.every((url) => revoked.includes(url))).toBe(true)
  })

  it('never creates a preview for a rejected file', () => {
    const { items } = selectAttachmentFiles([imageFile('notes.pdf', 'application/pdf')], 0)
    expect(items).toHaveLength(0)
    expect(created).toHaveLength(0)
  })
})
