import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AI_ATTACHMENT_MAX_BYTES,
  classifyFile,
  getAttachmentPreviewUrl,
  releaseAllAttachmentPreviews,
  releaseAttachmentPreviews,
  resetAttachmentRegistry,
  selectAttachmentFiles,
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
})

describe('attachment validation', () => {
  it('accepts images and refuses everything else', () => {
    expect(classifyFile(imageFile('photo.png'))).toBe('image')
    expect(classifyFile(imageFile('photo.jpg', 'image/jpeg'))).toBe('image')
    expect(classifyFile(imageFile('photo.webp', 'image/webp'))).toBe('image')
    expect(classifyFile(imageFile('photo.gif', 'image/gif'))).toBe('image')
    expect(classifyFile(imageFile('doc.pdf', 'application/pdf'))).toBeNull()
    expect(classifyFile(imageFile('page.html', 'text/html'))).toBeNull()
    expect(classifyFile(imageFile('vector.svg', 'image/svg+xml'))).toBeNull()
  })

  it('refuses a file above the size limit', () => {
    expect(validateFile(imageFile('ok.png', 'image/png', AI_ATTACHMENT_MAX_BYTES))).toBeNull()
    expect(validateFile(imageFile('big.png', 'image/png', AI_ATTACHMENT_MAX_BYTES + 1))).toBe('size')
  })

  it('reports one reason per rejected file and respects the count limit', () => {
    const selection = selectAttachmentFiles(
      [
        imageFile('first.png'),
        imageFile('notes.pdf', 'application/pdf'),
        imageFile('huge.png', 'image/png', AI_ATTACHMENT_MAX_BYTES + 1),
        imageFile('second.png'),
        imageFile('third.png'),
        imageFile('fourth.png'),
        imageFile('fifth.png'),
      ],
      0,
    )

    expect(selection.items.map((item) => item.attachment.name)).toEqual([
      'first.png',
      'second.png',
      'third.png',
      'fourth.png',
    ])
    expect(selection.rejections.map((rejection) => [rejection.name, rejection.reason])).toEqual([
      ['notes.pdf', 'type'],
      ['huge.png', 'size'],
      ['fifth.png', 'count'],
    ])
  })

  it('counts the attachments that are already in the composer', () => {
    const selection = selectAttachmentFiles([imageFile('one.png'), imageFile('two.png')], 3)
    expect(selection.items).toHaveLength(1)
    expect(selection.rejections.map((rejection) => rejection.reason)).toEqual(['count'])
  })
})

describe('local preview registry', () => {
  it('creates a preview URL for an accepted image and revokes it on release', () => {
    const { items } = selectAttachmentFiles([imageFile('photo.png')], 0)
    const id = items[0].attachment.id
    expect(getAttachmentPreviewUrl(id)).toBe('blob:test/0')

    releaseAttachmentPreviews([id])
    expect(getAttachmentPreviewUrl(id)).toBeNull()
    expect(revoked).toEqual(['blob:test/0'])
  })

  it('revokes every remaining preview on a conversation reset', () => {
    selectAttachmentFiles([imageFile('a.png'), imageFile('b.png')], 0)
    releaseAllAttachmentPreviews()
    expect(created.every((url) => revoked.includes(url))).toBe(true)
  })

  it('never creates a preview for a rejected file', () => {
    const { items } = selectAttachmentFiles([imageFile('notes.pdf', 'application/pdf')], 0)
    expect(items).toHaveLength(0)
    expect(created).toHaveLength(0)
  })
})
