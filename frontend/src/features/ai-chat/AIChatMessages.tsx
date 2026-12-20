import { useCallback, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { LuSparkles } from 'react-icons/lu'
import { AIAnswerCard } from './AIAnswerCard'
import { AIBuildCard } from './AIBuildCard'
import { AIChangeCard } from './AIChangeCard'
import { AIProductCard } from './AIProductCard'
import { AgentActivity } from './AgentActivity'
import { CompatibilitySummary } from './CompatibilitySummary'
import { getAttachmentPreviewUrl } from './attachments'
import type { ChatMessage, ChatMode, ProductCardModel } from './types'

interface AIChatMessagesProps {
  messages: readonly ChatMessage[]
  /** False while the session phase is unresolved: nothing private may be shown. */
  ready: boolean
  /** Panel mode, so a pinned view stays pinned after a geometry change. */
  mode: Exclude<ChatMode, 'closed'>
  /** Starters of the welcome state. */
  suggestions: readonly string[]
  onSuggestion: (text: string) => void
  onToggleActivities: (messageId: string) => void
}

/** Distance from the bottom within which the view is treated as "following". */
const PIN_THRESHOLD_PX = 64

export function AIChatMessages({
  messages,
  ready,
  mode,
  suggestions,
  onSuggestion,
  onToggleActivities,
}: AIChatMessagesProps) {
  const { t } = useTranslation()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const pinnedRef = useRef(true)
  const frameRef = useRef<number | null>(null)
  const lastCountRef = useRef(0)

  const handleScroll = useCallback(() => {
    const element = scrollerRef.current
    if (!element) return
    pinnedRef.current = element.scrollHeight - element.scrollTop - element.clientHeight <= PIN_THRESHOLD_PX
  }, [])

  /**
   * Follows the bottom at most once per frame and only while the view is pinned.
   */
  const followBottom = useCallback(() => {
    if (frameRef.current !== null) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      const element = scrollerRef.current
      if (!element || !pinnedRef.current) return
      element.scrollTop = element.scrollHeight
    })
  }, [])

  useEffect(() => {
    const grew = messages.length > lastCountRef.current
    const previous = messages[messages.length - 2]
    lastCountRef.current = messages.length
    if (grew && previous?.role === 'user') pinnedRef.current = true
    if (pinnedRef.current) followBottom()
  }, [messages, followBottom])

  useEffect(() => {
    if (pinnedRef.current) followBottom()
  }, [mode, followBottom])

  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    },
    [],
  )

  return (
    <div
      ref={scrollerRef}
      className="pc-ai-messages"
      onScroll={handleScroll}
      role="log"
      aria-live="polite"
      aria-relevant="additions text"
      aria-label={t('ai_chat.conversation')}
    >
      {ready && messages.length === 0 && <AIChatWelcome suggestions={suggestions} onSuggestion={onSuggestion} />}
      {ready &&
        messages.map((message) =>
          message.role === 'user' ? (
            <UserMessage key={message.id} message={message} />
          ) : (
            <AssistantMessage
              key={message.id}
              message={message}
              onToggleActivities={onToggleActivities}
            />
          ),
        )}
    </div>
  )
}

function AIChatWelcome({
  suggestions,
  onSuggestion,
}: {
  suggestions: readonly string[]
  onSuggestion: (text: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="pc-ai-welcome">
      <span className="pc-ai-welcome__icon" aria-hidden="true">
        <LuSparkles />
      </span>
      <p className="pc-ai-welcome__title">{t('ai_chat.welcome.title')}</p>
      <p className="pc-ai-welcome__text">{t('ai_chat.welcome.text')}</p>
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

function UserMessage({ message }: { message: ChatMessage }) {
  const { t } = useTranslation()
  return (
    <div className="pc-ai-message pc-ai-message--user">
      <div className="pc-ai-bubble">
        {message.attachments.length > 0 && (
          <ul className="pc-ai-bubble__attachments">
            {message.attachments.map((attachment) => {
              const preview = getAttachmentPreviewUrl(attachment.id)
              return (
                <li key={attachment.id} className="pc-ai-attachment pc-ai-attachment--sent">
                  {preview && (
                    <img className="pc-ai-attachment__preview" src={preview} alt={attachment.name} />
                  )}
                  <span className="pc-ai-attachment__name" title={attachment.name}>
                    {attachment.name}
                  </span>
                  {!preview && (
                    <span className="pc-ai-attachment__note">{t('ai_chat.composer.previewUnavailable')}</span>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {message.text.length > 0 && <p className="pc-ai-bubble__text">{message.text}</p>}
      </div>
    </div>
  )
}

function dedupeProducts(messages: readonly ChatMessage[]): ProductCardModel[] {
  const seen = new Set<number>()
  const products: ProductCardModel[] = []
  for (const message of messages) {
    for (const result of message.results) {
      if (result.kind !== 'products') continue
      for (const product of result.products) {
        if (seen.has(product.productId)) continue
        seen.add(product.productId)
        products.push(product)
      }
    }
  }
  return products
}

function AssistantMessage({
  message,
  onToggleActivities,
}: {
  message: ChatMessage
  onToggleActivities: (messageId: string) => void
}) {
  const { t } = useTranslation()
  const running = message.status === 'pending'
  const proposal = message.results.find((result) => result.kind === 'build_proposal')
  const changeset = message.results.find((result) => result.kind === 'build_changeset')
  const reports = message.results.filter((result) => result.kind === 'compatibility_report')
  const products = dedupeProducts([message])
  const hasActivity = message.activities.length > 0
  const hasStructured = Boolean(proposal || changeset)

  const activity = hasActivity ? (
    <AgentActivity
      activities={message.activities}
      open={message.activitiesOpen}
      running={running}
      onToggle={() => onToggleActivities(message.id)}
    />
  ) : null

  const text = message.text.trim()

  return (
    <div className="pc-ai-message pc-ai-message--assistant">
      {(hasStructured || reports.length > 0) && (
        <p className="pc-ai-message__label">
          <LuSparkles className="pc-ai-message__spark" aria-hidden="true" />
          <span>{t(running ? 'ai_chat.status.working' : 'ai_chat.name')}</span>
        </p>
      )}

      {activity && !hasStructured && activity}

      {!hasStructured && text.length > 0 && <AIAnswerCard text={message.text} running={running} />}

      {proposal && proposal.kind === 'build_proposal' && (
        <AIBuildCard proposal={proposal.proposal} text={message.text}>
          {activity}
        </AIBuildCard>
      )}

      {changeset && changeset.kind === 'build_changeset' && (
        <AIChangeCard changeset={changeset.changeset} text={message.text}>
          {!proposal ? activity : null}
        </AIChangeCard>
      )}

      {!hasStructured &&
        reports.map((report) =>
          report.kind === 'compatibility_report' ? (
            <CompatibilitySummary key={report.id} report={report.report} />
          ) : null,
        )}

      {running && !hasStructured && text.length === 0 && (
        <p className="pc-ai-message__hint">{t('ai_chat.status.pendingHint')}</p>
      )}

      {products.length > 0 && (
        <section className="pc-ai-products">
          <h4 className="pc-ai-products__title">{t('ai_chat.products.title')}</h4>
          <div className="pc-ai-products__grid">
            {products.map((product) => (
              <AIProductCard key={product.productId} product={product} />
            ))}
          </div>
        </section>
      )}

      {message.status === 'failed' && (
        <p className="pc-ai-status-note" data-tone="error" role="status">
          {t(message.errorKey ?? 'ai_chat.errors.failed')}
        </p>
      )}
      {message.status === 'cancelled' && (
        <p className="pc-ai-status-note" data-tone="muted" role="status">
          {t('ai_chat.status.cancelled')}
        </p>
      )}
    </div>
  )
}
