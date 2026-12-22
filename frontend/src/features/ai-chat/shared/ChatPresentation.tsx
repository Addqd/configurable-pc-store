import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { LuSparkles } from 'react-icons/lu'
import { AIProductCard } from '../AIProductCard'
import { ThinkingIndicator } from '../ThinkingIndicator'
import { getAttachmentPreviewUrl } from '../attachments'
import type { ProductCardModel } from '../types'

/**
 * Shared chat presentation of both AI domains (storefront UXO and administrative
 * BAO). Both hosts render exactly these components, so the welcome layout, the
 * user bubble, the assistant turn order, the product grid and the status notes
 * are identical by construction - only the domain data differs.
 */

export function ChatWelcome({
  icon,
  title,
  text,
  suggestions,
  onSuggestion,
}: {
  icon: ReactNode
  title: string
  text?: string
  suggestions: readonly string[]
  onSuggestion: (text: string) => void
}) {
  return (
    <div className="pc-ai-welcome">
      <span className="pc-ai-welcome__icon" aria-hidden="true">
        {icon}
      </span>
      <p className="pc-ai-welcome__title">{title}</p>
      {text && <p className="pc-ai-welcome__text">{text}</p>}
      <ul className="pc-ai-welcome__suggestions">
        {suggestions.map((suggestion) => (
          <li key={suggestion}>
            <button
              type="button"
              className="pc-ai-welcome__suggestion"
              onClick={() => onSuggestion(suggestion)}
            >
              {suggestion}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export interface ChatAttachmentView {
  id: string
  name: string
}

export function ChatUserMessage({
  messageId,
  text,
  attachments = [],
}: {
  messageId: string
  text: string
  attachments?: readonly ChatAttachmentView[]
}) {
  const { t } = useTranslation()
  return (
    <div className="pc-ai-message pc-ai-message--user" data-message-id={messageId}>
      <div className="pc-ai-bubble">
        {attachments.length > 0 && (
          <ul className="pc-ai-bubble__attachments">
            {attachments.map((attachment) => {
              const preview = getAttachmentPreviewUrl(attachment.id)
              return (
                <li key={attachment.id} className="pc-ai-attachment pc-ai-attachment--sent">
                  {preview && (
                    <img
                      className="pc-ai-attachment__preview"
                      src={preview}
                      alt={attachment.name}
                    />
                  )}
                  <span className="pc-ai-attachment__name" title={attachment.name}>
                    {attachment.name}
                  </span>
                  {!preview && (
                    <span className="pc-ai-attachment__note">
                      {t('ai_chat.composer.previewUnavailable')}
                    </span>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {text.length > 0 && <p className="pc-ai-bubble__text">{text}</p>}
      </div>
    </div>
  )
}

/**
 * One stable assistant turn layout, in the required DOM and visual order:
 * 1) thinking indicator (first assistant element while applicable)
 * 2) agent activity block (never inside a structured card)
 * 3) single PC Builder AI heading
 * 4) response text
 * 5) structured blocks below the reading anchor
 * 6) error and retry presentation
 */
export function ChatAssistantTurn({
  messageId,
  showThinking,
  anchorActive = false,
  thinkingLabel,
  activity,
  headingLabel,
  headingTestId = 'ai-response-heading',
  answer,
  blocks,
  statusNote,
}: {
  messageId: string
  showThinking: boolean
  /** The revealed boundary of the latest assistant turn is the reading anchor. */
  anchorActive?: boolean
  thinkingLabel: string
  activity?: ReactNode
  headingLabel: string
  headingTestId?: string
  answer?: ReactNode
  blocks?: ReactNode
  statusNote?: ReactNode
}) {
  return (
    <div className="pc-ai-message pc-ai-message--assistant" data-message-id={messageId}>
      {showThinking && <ThinkingIndicator label={thinkingLabel} />}

      {activity}

      <div className="pc-ai-reveal">
        <p className="pc-ai-message__label" data-testid={headingTestId}>
          <LuSparkles className="pc-ai-message__spark" aria-hidden="true" />
          <span>{headingLabel}</span>
        </p>

        {answer}
      </div>

      <div
        className="pc-ai-reveal-anchor"
        aria-hidden="true"
        data-ai-reveal-anchor={anchorActive ? 'true' : 'false'}
      />

      {blocks}

      {statusNote}
    </div>
  )
}

export function ChatProductGrid({
  title,
  products,
  toFor,
}: {
  title: string
  products: readonly ProductCardModel[]
  toFor?: (product: ProductCardModel) => string | undefined
}) {
  if (products.length === 0) return null
  return (
    <section className="pc-ai-products">
      <h4 className="pc-ai-products__title">{title}</h4>
      <div className="pc-ai-products__grid">
        {products.map((product) => (
          <AIProductCard key={product.productId} product={product} to={toFor?.(product)} />
        ))}
      </div>
    </section>
  )
}

export function ChatStatusNote({
  tone = 'error',
  children,
  retryLabel,
  onRetry,
}: {
  tone?: 'error' | 'muted' | 'info'
  children: ReactNode
  retryLabel?: string
  onRetry?: () => void
}) {
  if (tone === 'muted') {
    return (
      <p className="pc-ai-status-note" data-tone="muted" role="status">
        {children}
      </p>
    )
  }
  return (
    <div className="pc-ai-status-note" data-tone={tone} role="status">
      <p>{children}</p>
      {onRetry && retryLabel && (
        <button
          type="button"
          className="pc-ai-button pc-ai-button--secondary"
          onClick={onRetry}
        >
          {retryLabel}
        </button>
      )}
    </div>
  )
}
