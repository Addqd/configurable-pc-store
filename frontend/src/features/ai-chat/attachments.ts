import type { AttachmentKind, ChatAttachment } from './types'

/**
 * Local file selection for the chat composer.
 *
 * Phase 1 is deliberately local-only: a chosen image never leaves the browser, is
 * never uploaded and is never written to storage. The only thing the store and
 * `sessionStorage` ever see is the metadata of `ChatAttachment`; the binary stays
 * in an object URL held by the in-memory registry below and is revoked as soon as
 * the preview is dropped, the conversation is cleared or the host unmounts.
 *
 * `document` is a prepared contract for a later phase. `classifyFile` already
 * decides the kind, but no document type is accepted yet, so an unsupported file
 * gets the readable "only images" feedback instead of silently doing nothing.
 */

/** Phase-1 limits: a small, predictable set of image types and a bounded size. */
export const AI_IMAGE_MIME_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]
export const AI_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024
export const AI_ATTACHMENT_MAX_COUNT = 4

/** Why a chosen file was not attached. Rendered as localized, accessible feedback. */
export type AttachmentRejection = 'type' | 'size' | 'count'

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

/**
 * Unique id of one chosen attachment.
 *
 * The random part matters: the counter restarts with the page, and an id that
 * collided with an attachment restored from `sessionStorage` would let the local
 * preview registry serve the new file's picture for the older, persisted chip.
 */
function nextAttachmentId(): string {
  counter += 1
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Date.now().toString(36)
  return `attachment-${random}-${counter}`
}

/**
 * Kind of a chosen file, or `null` when this phase cannot handle it.
 *
 * Images are accepted; documents are recognised as the reserved `document` kind
 * but are not supported yet, so they return `null` like any other file.
 */
export function classifyFile(file: File): AttachmentKind | null {
  return AI_IMAGE_MIME_TYPES.includes(file.type) ? 'image' : null
}

/** Cheap pre-flight check for one file; the count limit is applied by the caller. */
export function validateFile(file: File): AttachmentRejection | null {
  if (!classifyFile(file)) return 'type'
  if (file.size > AI_ATTACHMENT_MAX_BYTES) return 'size'
  return null
}

/** Object URLs of the current conversation, keyed by attachment id. */
const previewUrls = new Map<string, string>()

function createPreviewUrl(file: File): string | null {
  // jsdom and some hardened browsers do not implement `createObjectURL`; a missing
  // preview must never break the selection itself.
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

/**
 * Validates a batch of chosen files against the remaining slots of the composer.
 * Accepted files get an object URL; rejected ones produce readable feedback.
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
    items.push({
      attachment: { id, kind, name, size: file.size, mimeType: file.type },
      previewUrl,
    })
  }

  return { items, rejections }
}

/** Revokes the object URLs of the given attachments and forgets them. */
export function releaseAttachmentPreviews(ids: readonly string[]): void {
  for (const id of ids) {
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

/** Drops every preview of this tab — used on conversation reset and on unmount. */
export function releaseAllAttachmentPreviews(): void {
  releaseAttachmentPreviews([...previewUrls.keys()])
}

/** Test-only seam: the registry is module state, like the real browser object URLs. */
export function resetAttachmentRegistry(): void {
  releaseAllAttachmentPreviews()
}
