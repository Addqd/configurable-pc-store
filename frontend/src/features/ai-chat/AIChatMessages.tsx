import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LuSparkles } from 'react-icons/lu'
import { AIBuildCard } from './AIBuildCard'
import { AIBuildPreview } from './AIBuildPreview'
import { AIProductCard } from './AIProductCard'
import { AgentActivity } from './AgentActivity'
import { getAttachmentPreviewUrl } from './attachments'
import type { ChatMessage, ChatMode, DemoBuild } from './types'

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
   * Coalescing matters while an answer streams: a burst of text deltas then costs a
   * single scroll per painted frame instead of one forced layout per token.
   */
  const followBottom = useCallback(() => {
    if (frameRef.current !== null) return
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      const element = scrollerRef.current
      // The visitor may have scrolled away between the schedule and this frame.
      if (!element || !pinnedRef.current) return
      element.scrollTop = element.scrollHeight
    })
  }, [])

  // A message the visitor just sent always brings the view back to the bottom;
  // everything else only follows while the visitor is already at the bottom, so
  // reading an earlier part of the conversation is never interrupted. A send adds
  // the user message and its pending answer together, so the user message is the
  // second-to-last entry of the new tail.
  useEffect(() => {
    const grew = messages.length > lastCountRef.current
    const previous = messages[messages.length - 2]
    lastCountRef.current = messages.length
    if (grew && previous?.role === 'user') pinnedRef.current = true
    if (pinnedRef.current) followBottom()
  }, [messages, followBottom])

  // A geometry change (compact ↔ expanded) keeps a pinned view at the bottom instead
  // of leaving it in the middle of the conversation.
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

function AssistantMessage({
  message,
  onToggleActivities,
}: {
  message: ChatMessage
  onToggleActivities: (messageId: string) => void
}) {
  const { t } = useTranslation()
  const [previewOpen, setPreviewOpen] = useState(false)
  const running = message.status === 'pending'

  const build = message.results.find((result) => result.kind === 'build')?.build as DemoBuild | undefined
  const productResult = message.results.find((result) => result.kind === 'products')
  const products = productResult?.kind === 'products' ? productResult.products : []
  const hasActivity = message.activities.length > 0
  const standaloneActivity = hasActivity && !build

  const activity = hasActivity ? (
    <AgentActivity
      activities={message.activities}
      open={message.activitiesOpen}
      running={running}
      onToggle={() => onToggleActivities(message.id)}
    />
  ) : null

  return (
    <div className="pc-ai-message pc-ai-message--assistant">
      <p className="pc-ai-message__label">
        <LuSparkles className="pc-ai-message__spark" aria-hidden="true" />
        <span>{t(running ? 'ai_chat.status.picking' : 'ai_chat.name')}</span>
      </p>

      {standaloneActivity && activity}

      {!build && message.text.trim().length > 0 && (
        <>
          <p className="pc-ai-message__text">{message.text}</p>
          {!running && <p className="pc-ai-demo-note">{t('ai_chat.demo.note')}</p>}
        </>
      )}

      {build && (
        <AIBuildCard build={build} text={message.text}>
          {activity}
        </AIBuildCard>
      )}

      {build && (
        <div className="pc-ai-result-actions">
          <p className="pc-ai-demo-note">{t('ai_chat.demo.note')}</p>
          <button
            type="button"
            className="pc-ai-button pc-ai-button--ghost"
            onClick={() => setPreviewOpen((open) => !open)}
            aria-expanded={previewOpen}
          >
            {t('ai_chat.build.preview')}
          </button>
        </div>
      )}
      {build && previewOpen && (
        <AIBuildPreview build={build} onClose={() => setPreviewOpen(false)} />
      )}

      {running && !build && (
        <p className="pc-ai-message__hint">{t('ai_chat.status.pendingHint')}</p>
      )}

      {products.length > 0 && (
        <section className="pc-ai-products">
          <h4 className="pc-ai-products__title">{t('ai_chat.products.title')}</h4>
          <div className="pc-ai-products__grid">
            {products.map((product) => (
              <AIProductCard key={product.id} product={product} />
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
