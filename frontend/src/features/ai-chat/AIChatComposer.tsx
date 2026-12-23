import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { LuArrowUp, LuPaperclip, LuSquare, LuX } from 'react-icons/lu'
import {
  AI_ATTACHMENT_MAX_COUNT,
  getAttachmentPreviewUrl,
  releaseAttachmentPreviews,
  selectAttachmentFilesChecked,
  type RejectedAttachment,
  type SelectedAttachment,
} from './attachments'
import type { ChatAttachment } from './types'

interface AIChatComposerProps {
  draft: string
  onDraftChange: (draft: string) => void
  /** A mock response is being produced: sending is unavailable, cancel is not. */
  processing: boolean
  /** Localized placeholder of the active panel mode. */
  placeholder: string
  /**
   * Starts a run. Returns `null` when the send was rejected (for example a run
   * is already pending), so the composer keeps the attachment instead of
   * losing it.
   */
  onSend: (input: { text: string; attachments: ChatAttachment[] }) => string | null | void
  onCancel: () => void
  /**
   * Incremented by the panel when the input must take the keyboard (the
   * conversation opened, expanded, or a suggestion was chosen). The composer keeps
   * ownership of its own element instead of handing a ref to a parent.
   */
  focusToken: number
}

/** One customer photograph: JPEG, PNG or WebP only. */
const ACCEPT = 'image/png,image/jpeg,image/webp'

/** Height at which the field stops growing and scrolls internally (matches the CSS). */
const MAX_INPUT_HEIGHT = 132

export function AIChatComposer({
  draft,
  onDraftChange,
  processing,
  placeholder,
  onSend,
  onCancel,
  focusToken,
}: AIChatComposerProps) {
  const { t } = useTranslation()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [attachments, setAttachments] = useState<SelectedAttachment[]>([])
  const [rejections, setRejections] = useState<RejectedAttachment[]>([])
  const feedbackId = useId()

  // An attachment the visitor picked for a conversation that was cleared in the
  // meantime must not keep its object URL alive. Only unmounting revokes the
  // previews still held here: a change of the list must never revoke the previews
  // that stay in it, and a sent attachment keeps its preview in the message.
  const attachmentsRef = useRef(attachments)
  useEffect(() => {
    attachmentsRef.current = attachments
  }, [attachments])
  /**
   * Bumped whenever a pending selection is superseded (newer pick, removal,
   * send, unmount) so an asynchronous decode result can never be applied late.
   */
  const selectionSeq = useRef(0)
  const mountedRef = useRef(true)
  useEffect(
    () => () => {
      mountedRef.current = false
      selectionSeq.current += 1
      releaseAttachmentPreviews(attachmentsRef.current.map((item) => item.attachment.id))
    },
    [],
  )

  useEffect(() => {
    if (focusToken <= 0) return
    textareaRef.current?.focus({ preventScroll: true })
  }, [focusToken])

  /**
   * Grows the field to its content, up to the maximum height.
   *
   * `scrollHeight` excludes the borders, while the field is `border-box`: adding the
   * border back is what stops the one-pixel grow/shrink loop the old arithmetic
   * produced on every keystroke.
   */
  const resize = useCallback(() => {
    const element = textareaRef.current
    if (!element) return
    const styles = getComputedStyle(element)
    const borderY =
      (Number.parseFloat(styles.borderTopWidth) || 0) + (Number.parseFloat(styles.borderBottomWidth) || 0)
    element.style.height = 'auto'
    const next = Math.min(element.scrollHeight + borderY, MAX_INPUT_HEIGHT)
    element.style.height = `${next}px`
    // Only a field that really overflows scrolls, and its scrollbar stays hidden.
    element.style.overflowY = element.scrollHeight + borderY > MAX_INPUT_HEIGHT ? 'auto' : 'hidden'
  }, [])

  useEffect(() => {
    resize()
  }, [draft, resize])

  const handleFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    // Let the same file be chosen again after it was rejected or removed.
    event.target.value = ''
    if (files.length === 0) return
    const seq = selectionSeq.current + 1
    selectionSeq.current = seq
    // One photograph per request: choosing a new one replaces the previous
    // attachment and revokes its preview immediately.
    const existing = attachmentsRef.current
    const replacing = existing.length >= AI_ATTACHMENT_MAX_COUNT
    if (replacing) {
      releaseAttachmentPreviews(existing.map((item) => item.attachment.id))
      setAttachments([])
    }
    const baseCount = replacing ? 0 : existing.length
    const selection = await selectAttachmentFilesChecked(files, baseCount)
    if (!mountedRef.current || seq !== selectionSeq.current) {
      // A newer pick, a removal, a send, a conversation reset or unmount
      // superseded this decode: release its previews and File references.
      releaseAttachmentPreviews(selection.items.map((item) => item.attachment.id))
      return
    }
    setAttachments((current) => [...(replacing ? [] : current), ...selection.items])
    setRejections(selection.rejections)
  }

  const removeAttachment = (id: string) => {
    selectionSeq.current += 1
    releaseAttachmentPreviews([id])
    setAttachments((current) => current.filter((item) => item.attachment.id !== id))
  }

  const submit = () => {
    if (processing) return
    const text = draft.trim()
    if (!text && attachments.length === 0) return
    const sent = onSend({ text, attachments: attachments.map((item) => item.attachment) })
    // A rejected send (for example a run already pending) keeps the attachment.
    if (sent === null) return
    selectionSeq.current += 1
    // The previews now belong to the sent message, so they are kept, not revoked.
    setAttachments([])
    setRejections([])
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return
    // An Enter that confirms an IME composition is not a send: the visitor is still
    // composing a word (Chrome reports keyCode 229 for those events).
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    submit()
  }

  const rejectionText = (rejection: RejectedAttachment): string => {
    const key =
      rejection.reason === 'type'
        ? 'ai_chat.composer.rejectType'
        : rejection.reason === 'size'
          ? 'ai_chat.composer.rejectSize'
          : rejection.reason === 'mismatch'
            ? 'ai_chat.composer.rejectMismatch'
            : rejection.reason === 'decode'
              ? 'ai_chat.composer.rejectDecode'
              : 'ai_chat.composer.rejectCount'
    return t(key, { name: rejection.name, count: AI_ATTACHMENT_MAX_COUNT })
  }

  return (
    <div className="pc-ai-composer">
      {attachments.length > 0 && (
        <ul className="pc-ai-composer__attachments">
          {attachments.map((item) => (
            <li key={item.attachment.id} className="pc-ai-attachment">
              {getAttachmentPreviewUrl(item.attachment.id) && (
                <img
                  className="pc-ai-attachment__preview"
                  src={getAttachmentPreviewUrl(item.attachment.id) ?? undefined}
                  alt={item.attachment.name}
                />
              )}
              <span className="pc-ai-attachment__name" title={item.attachment.name}>
                {item.attachment.name}
              </span>
              <button
                type="button"
                className="pc-ai-attachment__remove"
                onClick={() => removeAttachment(item.attachment.id)}
                aria-label={t('ai_chat.composer.removeAttachment', { name: item.attachment.name })}
              >
                <LuX aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="pc-ai-composer__row">
        <input
          ref={fileInputRef}
          type="file"
          className="pc-ai-composer__file"
          accept={ACCEPT}
          onChange={(event) => void handleFiles(event)}
          tabIndex={-1}
          aria-hidden="true"
        />
        <button
          type="button"
          className="pc-ai-composer__attach"
          onClick={() => fileInputRef.current?.click()}
          disabled={processing}
          aria-label={t('ai_chat.composer.attach')}
          title={t('ai_chat.composer.attach')}
          aria-describedby={rejections.length > 0 ? feedbackId : undefined}
        >
          <LuPaperclip aria-hidden="true" />
        </button>

        <textarea
          ref={textareaRef}
          className="pc-ai-composer__input"
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label={t('ai_chat.composer.inputLabel')}
          rows={1}
        />

        {processing ? (
          <button
            type="button"
            className="pc-ai-composer__send"
            onClick={onCancel}
            aria-label={t('ai_chat.composer.stop')}
            title={t('ai_chat.composer.stop')}
          >
            <LuSquare aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            className="pc-ai-composer__send"
            onClick={submit}
            aria-label={t('ai_chat.composer.send')}
            title={t('ai_chat.composer.send')}
          >
            <LuArrowUp aria-hidden="true" />
          </button>
        )}
      </div>

      <p
        id={feedbackId}
        className="pc-ai-composer__feedback"
        role="status"
        aria-live="polite"
        data-visible={rejections.length > 0 ? 'true' : 'false'}
      >
        {rejections.map((rejection) => (
          <span key={rejection.id} className="pc-ai-composer__feedback-line">
            {rejectionText(rejection)}
          </span>
        ))}
      </p>
    </div>
  )
}
