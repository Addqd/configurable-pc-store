import type { AttachmentKind, ChatAttachment } from './types'

/**
 * Local file selection for the chat composer (native visual product search).
 *
 * The customer photograph stays in browser memory only: the store and
 * `sessionStorage` ever see the metadata of `ChatAttachment`. The decoded
 * preview lives in an object URL and the selected `File` lives in a
 * request-scoped in-memory registry; both are released as soon as the
 * attachment is removed, replaced, the conversation is cleared, the component
 * unmounts or the image request finished processing. Image bytes are never
 * serialized into persisted chat state.
 */

/** One customer photograph per visual-search request. */
export const AI_IMAGE_MIME_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
]
export const AI_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024
export const AI_ATTACHMENT_MAX_COUNT = 1

const ALLOWED_EXTENSIONS: Record<string, readonly string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
}

/** Why a chosen file was not attached. Rendered as localized, accessible feedback. */
export type AttachmentRejection = 'type' | 'size' | 'count' | 'mismatch' | 'decode'

export interface SelectedAttachment {
  attachment: ChatAttachment
  /** Object URL of the local preview, or `null` when the browser cannot create one. */
  previewUrl: string | null
}

export interface RejectedAttachment {
  id: string
  name: string
  reason: AttachmentRejection
}

export interface AttachmentSelection {
  items: SelectedAttachment[]
  rejections: RejectedAttachment[]
}

let counter = 0

function nextAttachmentId(): string {
  counter += 1
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Date.now().toString(36)
  return `attachment-${random}-${counter}`
}

/** Kind of a chosen file, or `null` when this request cannot handle it. */
export function classifyFile(file: File): AttachmentKind | null {
  return AI_IMAGE_MIME_TYPES.includes(file.type) ? 'image' : null
}

/** True when the filename extension obviously contradicts the declared MIME type. */
export function extensionMatchesMime(file: File): boolean {
  const name = file.name || ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return true
  const extension = name.slice(dot + 1).toLowerCase()
  if (!extension) return true
  const allowed = ALLOWED_EXTENSIONS[file.type] ?? []
  return allowed.includes(extension)
}

/** Cheap pre-flight check for one file; the count limit is applied by the caller. */
export function validateFile(file: File): AttachmentRejection | null {
  if (!classifyFile(file)) return 'type'
  if (!extensionMatchesMime(file)) return 'mismatch'
  if (file.size > AI_ATTACHMENT_MAX_BYTES) return 'size'
  return null
}

/** Object URLs of the current conversation, keyed by attachment id. */
const previewUrls = new Map<string, string>()
/** Selected binary files of the current request, keyed by attachment id. */
const attachmentFiles = new Map<string, File>()

function createPreviewUrl(file: File): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null
  try {
    return URL.createObjectURL(file)
  } catch {
    return null
  }
}

/** Preview URL of an attachment of this tab, or `null` for a restored/unknown one. */
export function getAttachmentPreviewUrl(id: string): string | null {
  return previewUrls.get(id) ?? null
}

/** Binary of an attachment of this tab (never persisted, never serialized). */
export function getAttachmentFile(id: string): File | null {
  return attachmentFiles.get(id) ?? null
}

/** Drops only the binary reference; the preview of a sent message is kept. */
export function releaseAttachmentFiles(ids: readonly string[]): void {
  for (const id of ids) attachmentFiles.delete(id)
}

/**
 * Validates a batch of chosen files against the remaining slots of the composer.
 * Accepted files get a preview URL and a transient File reference; rejected ones
 * produce readable feedback.
 */
export function selectAttachmentFiles(
  files: readonly File[],
  existingCount: number,
): AttachmentSelection {
  const items: SelectedAttachment[] = []
  const rejections: RejectedAttachment[] = []

  for (const file of files) {
    const id = nextAttachmentId()
    const name = file.name || 'file'
    const kind = classifyFile(file)
    if (!kind) {
      rejections.push({ id, name, reason: 'type' })
      continue
    }
    if (!extensionMatchesMime(file)) {
      rejections.push({ id, name, reason: 'mismatch' })
      continue
    }
    if (file.size > AI_ATTACHMENT_MAX_BYTES) {
      rejections.push({ id, name, reason: 'size' })
      continue
    }
    if (existingCount + items.length >= AI_ATTACHMENT_MAX_COUNT) {
      rejections.push({ id, name, reason: 'count' })
      continue
    }
    const previewUrl = createPreviewUrl(file)
    if (previewUrl) previewUrls.set(id, previewUrl)
    attachmentFiles.set(id, file)
    items.push({
      attachment: { id, kind, name, size: file.size, mimeType: file.type },
      previewUrl,
    })
  }

  return { items, rejections }
}

interface DecodableBitmap {
  width: number
  height: number
  close?: () => void
}

/**
 * Verifies the selected file is a decodable image (early usability check; the
 * backend remains authoritative). Uses the browser decoder when available.
 */
export async function canDecodeImage(file: File): Promise<boolean> {
  const createBitmap = (
    globalThis as { createImageBitmap?: (blob: Blob) => Promise<DecodableBitmap> }
  ).createImageBitmap
  if (typeof createBitmap === 'function') {
    try {
      const bitmap = await createBitmap(file)
      const ok = bitmap.width > 1 && bitmap.height > 1
      bitmap.close?.()
      return ok
    } catch {
      return false
    }
  }
  if (typeof Image === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    // Non-browser environment without a decoder: backend validation is authoritative.
    return true
  }
  return await new Promise<boolean>((resolve) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image.naturalWidth > 1 && image.naturalHeight > 1)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      resolve(false)
    }
    image.src = url
  })
}

/**
 * Full picker pipeline: sync validation + real decode check. Files that cannot
 * be decoded are rejected and their preview/File references are released.
 */
export async function selectAttachmentFilesChecked(
  files: readonly File[],
  existingCount: number,
): Promise<AttachmentSelection> {
  const selection = selectAttachmentFiles(files, existingCount)
  const accepted: SelectedAttachment[] = []
  const rejections = [...selection.rejections]
  for (const item of selection.items) {
    const file = attachmentFiles.get(item.attachment.id)
    if (!file || !(await canDecodeImage(file))) {
      releaseAttachmentPreviews([item.attachment.id])
      rejections.push({
        id: item.attachment.id,
        name: item.attachment.name,
        reason: 'decode',
      })
      continue
    }
    accepted.push(item)
  }
  return { items: accepted, rejections }
}

/** Revokes the object URLs and File references of the given attachments. */
export function releaseAttachmentPreviews(ids: readonly string[]): void {
  for (const id of ids) {
    attachmentFiles.delete(id)
    const url = previewUrls.get(id)
    if (!url) continue
    previewUrls.delete(id)
    try {
      URL.revokeObjectURL(url)
    } catch {
      // A URL the browser already dropped needs no second revocation.
    }
  }
}

/** Drops every preview and File of this tab — conversation reset and unmount. */
export function releaseAllAttachmentPreviews(): void {
  attachmentFiles.clear()
  releaseAttachmentPreviews([...previewUrls.keys()])
}

/** Test-only seam: the registry is module state, like the real browser object URLs. */
export function resetAttachmentRegistry(): void {
  attachmentFiles.clear()
  releaseAllAttachmentPreviews()
}
