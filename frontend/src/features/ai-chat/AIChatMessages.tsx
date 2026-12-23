import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion, useReducedMotion } from 'motion/react'
import { LuSparkles } from 'react-icons/lu'
import { AIAnswerCard } from './AIAnswerCard'
import { AIBuildCard } from './AIBuildCard'
import { AIChangeCard } from './AIChangeCard'
import { AgentActivity } from './AgentActivity'
import { ApplyPanel } from './ApplyPanel'
import { CompatibilitySummary } from './CompatibilitySummary'
import {
  ChatAssistantTurn,
  ChatProductGrid,
  ChatStatusNote,
  ChatUserMessage,
  ChatWelcome,
} from './shared/ChatPresentation'
import { useRevealedText } from './shared/useRevealedText'
import { SmoothScrollFollower } from './scrollFollower'
import type { ChatMessage, ChatMode, ProductCardModel } from './types'
import { useFormatPrice } from '../../utils/useFormatPrice'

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
  onRetryMessage?: (messageId: string) => void
}

export function AIChatMessages({
  messages,
  ready,
  mode,
  suggestions,
  onSuggestion,
  onToggleActivities,
  onRetryMessage,
}: AIChatMessagesProps) {
  const { t } = useTranslation()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const shouldReduceMotion = useReducedMotion() ?? false
  // One stable follower instance per mounted messages container.
  const [follower] = useState(() => new SmoothScrollFollower())
  const lastCountRef = useRef(0)

  const handleScroll = useCallback(() => {
    follower.handleScroll()
  }, [follower])

  useEffect(() => {
    follower.setReducedMotion(shouldReduceMotion)
  }, [follower, shouldReduceMotion])

  // Attached once: the single coordinated scrolling controller per container.
  // The reading anchor is the revealed boundary of the latest assistant turn.
  useEffect(() => {
    const element = scrollerRef.current
    if (!element) return
    follower.setAnchorResolver(
      () => element.querySelector<HTMLElement>('[data-ai-reveal-anchor="true"]'),
    )
    follower.attach(element)
    return () => follower.detach()
  }, [follower])

  // Any real growth of a message box (revealed text, cards, images) moves the
  // revealed-boundary target; unrevealed content never moves it.
  useEffect(() => {
    const element = scrollerRef.current
    if (!element) return
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => follower.noteContentChanged())
    observer.observe(element)
    for (const child of Array.from(element.children)) observer.observe(child)
    return () => observer.disconnect()
  }, [follower, messages.length, ready, mode])

  useEffect(() => {
    const element = scrollerRef.current
    const grew = messages.length > lastCountRef.current
    const previous = messages[messages.length - 2]
    lastCountRef.current = messages.length
    if (!element) return
    if (grew && previous?.role === 'user') {
      // New turn: show the user message and thinking indicator and keep the
      // beginning of the assistant response as the reading anchor.
      const userMessages = element.querySelectorAll<HTMLElement>('.pc-ai-message--user')
      const turn = userMessages[userMessages.length - 1] ?? null
      if (turn) {
        follower.pinTurnStart(turn)
        return
      }
    }
    follower.follow()
  }, [follower, messages])

  useEffect(() => {
    follower.follow()
  }, [follower, mode])

  const lastAssistantId = [...messages].reverse().find((message) => message.role === 'assistant')?.id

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
              anchorActive={message.id === lastAssistantId}
              onToggleActivities={onToggleActivities}
              onRetryMessage={onRetryMessage}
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
    <ChatWelcome
      icon={<LuSparkles />}
      title={t('ai_chat.welcome.title')}
      text={t('ai_chat.welcome.text')}
      suggestions={suggestions}
      onSuggestion={onSuggestion}
    />
  )
}

function UserMessage({ message }: { message: ChatMessage }) {
  return (
    <ChatUserMessage
      messageId={message.id}
      text={message.text}
      attachments={message.attachments}
    />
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

/**
 * One stable assistant turn layout, in the required DOM and visual order:
 * 1) thinking indicator (first assistant element while applicable)
 * 2) agent activity block (never inside a structured card)
 * 3) single PC Builder AI heading
 * 4) response text
 * 5) build proposal or proposed changes
 * 6) compatibility information
 * 7) product cards
 * 8) associated actions and status messages
 */
export function AssistantMessage({
  message,
  anchorActive = false,
  onToggleActivities,
  onRetryMessage,
}: {
  message: ChatMessage
  anchorActive?: boolean
  onToggleActivities: (messageId: string) => void
  onRetryMessage?: (messageId: string) => void
}) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const running = message.status === 'pending'
  const {
    displayedText,
    revealInProgress: textRevealInProgress,
    settled: textSettled,
    shouldReduceMotion,
  } = useRevealedText(message.text, running)
  const cardReveal = shouldReduceMotion
    ? { initial: false as const, transition: { duration: 0 } }
    : { initial: { opacity: 0 }, transition: { duration: 0.14, ease: 'easeOut' as const } }
  const proposal = message.results.find((result) => result.kind === 'build_proposal')
  const changeset = message.results.find((result) => result.kind === 'build_changeset')
  const unchangedResult = message.results.find((result) => result.kind === 'unchanged')
  const reports = message.results.filter((result) => result.kind === 'compatibility_report')
  const products = useMemo(() => dedupeProducts([message]), [message])
  const hasActivity = message.activities.length > 0

  const unchangedText =
    unchangedResult && unchangedResult.kind === 'unchanged'
      ? (unchangedResult.message ??
        (unchangedResult.totalRub !== null
          ? t('ai_chat.unchanged.withTotal', {
              total: formatPrice(unchangedResult.totalRub),
            })
          : t('ai_chat.unchanged.generic')))
      : ''

  const text = unchangedText || displayedText.trim()
  const hasVisibleText = text.length > 0
  // Early structured results are stored but only mounted once the visible
  // explanatory text (or the run completion) coordinates their appearance.
  const structuredReady = textSettled
  const proposalVisible = Boolean(proposal && structuredReady)
  const changesetVisible = Boolean(changeset && structuredReady)
  const showThinking = running && !hasVisibleText && !unchangedText

  const activity = hasActivity ? (
    <AgentActivity
      activities={message.activities}
      open={message.activitiesOpen}
      running={running}
      durationMs={message.durationMs ?? null}
      onToggle={() => onToggleActivities(message.id)}
    />
  ) : null

  const compatReport = proposalVisible && proposal?.kind === 'build_proposal'
    ? proposal.proposal.compatibility
    : changesetVisible && changeset?.kind === 'build_changeset'
      ? changeset.changeset.compatibility
      : null
  const canApplyProposal =
    proposalVisible &&
    proposal?.kind === 'build_proposal' &&
    (proposal.proposal.operation === 'modify_slots' ||
      proposal.proposal.operation === 'new_build' ||
      proposal.proposal.operation === 'rollback') &&
    proposal.proposal.items.some(
      (item) => (item.productId ?? item.product?.productId ?? null) !== null,
    )
  const canApplyChangeset =
    changesetVisible &&
    changeset?.kind === 'build_changeset' &&
    changeset.changeset.changes.length > 0 &&
    changeset.changeset.outcome === 'changes' &&
    (changeset.changeset.operation === 'modify_slots' ||
      changeset.changeset.operation === 'new_build' ||
      changeset.changeset.operation === 'rollback')

  const answer = hasVisibleText ? (
    <AIAnswerCard
      text={text}
      running={running}
      streaming={textRevealInProgress}
      showLabel={false}
      knownProductNames={products.map((product) => product.name)}
    />
  ) : null

  const blocks = (
    <>
      {proposalVisible && proposal?.kind === 'build_proposal' && (
        <motion.div {...cardReveal} animate={{ opacity: 1 }}>
          <AIBuildCard proposal={proposal.proposal} />
        </motion.div>
      )}

      {changesetVisible && changeset?.kind === 'build_changeset' && (
        <motion.div {...cardReveal} animate={{ opacity: 1 }}>
          <AIChangeCard changeset={changeset.changeset} />
        </motion.div>
      )}

      {compatReport && (
        <motion.div {...cardReveal} animate={{ opacity: 1 }}>
          <CompatibilitySummary report={compatReport} />
        </motion.div>
      )}

      {!proposalVisible &&
        !changesetVisible &&
        reports.map((report) =>
          report.kind === 'compatibility_report' ? (
            <motion.div key={report.id} {...cardReveal} animate={{ opacity: 1 }}>
              <CompatibilitySummary report={report.report} />
            </motion.div>
          ) : null,
        )}

      {products.length > 0 && (
        <motion.div {...cardReveal} animate={{ opacity: 1 }}>
          <ChatProductGrid title={t('ai_chat.products.title')} products={products} />
        </motion.div>
      )}

      {canApplyProposal && proposal?.kind === 'build_proposal' && (
        <ApplyPanel
          kind="proposal"
          proposal={proposal.proposal}
          labelKey="ai_chat.apply.configuration"
        />
      )}

      {canApplyChangeset && changeset?.kind === 'build_changeset' && (
        <ApplyPanel
          kind="changeset"
          changeset={changeset.changeset}
          labelKey="ai_chat.apply.changes"
        />
      )}
    </>
  )

  const statusNote =
    message.status === 'failed' ? (
      <ChatStatusNote
        tone="error"
        retryLabel={t('ai_chat.errors.retry')}
        onRetry={
          message.retryable && onRetryMessage
            ? () => onRetryMessage(message.id)
            : undefined
        }
      >
        {t(message.errorKey ?? 'ai_chat.errors.failed')}
      </ChatStatusNote>
    ) : message.status === 'cancelled' ? (
      <ChatStatusNote tone="muted">{t('ai_chat.status.cancelled')}</ChatStatusNote>
    ) : null

  return (
    <ChatAssistantTurn
      messageId={message.id}
      showThinking={showThinking}
      anchorActive={anchorActive}
      thinkingLabel={t('ai_chat.status.thinking')}
      activity={activity}
      headingLabel={t(running ? 'ai_chat.status.working' : 'ai_chat.name')}
      answer={answer}
      blocks={blocks}
      statusNote={statusNote}
    />
  )
}
