import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { LuSparkles } from 'react-icons/lu'
import { AIChatComposer } from '../AIChatComposer'
import { AIChatHeader } from '../AIChatHeader'
import { AIChatLauncher } from '../AIChatLauncher'
import { AIAnswerCard } from '../AIAnswerCard'
import { AgentActivity } from '../AgentActivity'
import {
  ChatAssistantTurn,
  ChatProductGrid,
  ChatStatusNote,
  ChatUserMessage,
  ChatWelcome,
} from '../shared/ChatPresentation'
import { useRevealedText } from '../shared/useRevealedText'
import { SmoothScrollFollower } from '../scrollFollower'
import { AdminChangePanel } from './AdminChangePanel'
import {
  buildAdminNavigationPath,
  productCardAdminPath,
  type AdminNavigationBlock,
} from './adminNavigation'
import {
  useAdminChatStore,
  type BaoBlock,
  type BaoMessage,
  type BaoProductCard,
} from './adminChatStore'
import type { ChatAttachment, ProductCardModel } from '../types'
import '../aiChat.css'

const SCRIM_ENTER = { duration: 0.22, ease: 'easeOut' } as const
const SCRIM_EXIT = { duration: 0.16, ease: 'easeOut' } as const
const INSTANT = { duration: 0 } as const
const LAYOUT_TRANSITION = { duration: 0.3, ease: [0.2, 0, 0, 1] } as const

function cardModel(card: BaoProductCard): ProductCardModel {
  return {
    productId: card.product_id,
    slug: card.slug,
    name: card.name,
    categorySlug: card.category_slug,
    categoryName: card.category_name,
    productTypeName: null,
    manufacturerName: null,
    imageUrl: card.image_url,
    priceRub: Number(card.price_rub),
    shortSpecs: card.short_specs ?? [],
    isActive: card.is_active,
    availability: card.availability,
    stockQuantity: card.stock_quantity,
    productUrl: productCardAdminPath(card),
  }
}

function BlockView({
  block,
  pendingProposalId,
  onNavigate,
}: {
  block: BaoBlock
  pendingProposalId: string | null
  onNavigate: (path: string) => void
}) {
  const { t } = useTranslation()
  const applyBlock = useAdminChatStore((state) => state.applyBlock)
  const undoBlock = useAdminChatStore((state) => state.undoBlock)
  const discardBlock = useAdminChatStore((state) => state.discardBlock)

  if (block.kind === 'products') {
    const seen = new Set<number>()
    const models: ProductCardModel[] = []
    for (const card of block.products) {
      if (seen.has(card.product_id)) continue
      seen.add(card.product_id)
      models.push(cardModel(card))
    }
    return (
      <ChatProductGrid title={t('ai_chat.products.title')} products={models} />
    )
  }
  if (block.kind === 'navigation') {
    const navigation = block as AdminNavigationBlock
    const path =
      navigation.state === 'ready'
        ? buildAdminNavigationPath(navigation.destination, navigation.params)
        : null
    if (!path) return null
    return (
      <div className="pc-ai-admin-actions">
        <button
          type="button"
          className="pc-ai-change__button pc-ai-change__button--primary"
          data-testid={`admin-navigation-${navigation.destination}`}
          onClick={() => onNavigate(path)}
        >
          {t(navigation.label_key, { defaultValue: t('admin.ai.open_report') })}
        </button>
      </div>
    )
  }
  return (
    <AdminChangePanel
      proposal={block}
      pending={pendingProposalId === block.proposal_id}
      onApply={(id) => void applyBlock(id)}
      onUndo={(id) => void undoBlock(id)}
      onDiscard={(id) => void discardBlock(id)}
    />
  )
}

function BaoAssistantMessage({
  message,
  anchorActive,
  pendingProposalId,
  onNavigate,
  onToggleActivities,
  onRetry,
}: {
  message: BaoMessage
  anchorActive: boolean
  pendingProposalId: string | null
  onNavigate: (path: string) => void
  onToggleActivities: (messageId: string) => void
  onRetry: (messageId: string) => void
}) {
  const { t } = useTranslation()
  const running = message.status === 'pending'
  const { displayedText, revealInProgress, shouldReduceMotion } = useRevealedText(
    message.text,
    running,
  )
  const text = displayedText.trim()
  const hasVisibleText = text.length > 0
  const showThinking = running && !hasVisibleText
  const cardReveal = shouldReduceMotion
    ? { initial: false as const, transition: { duration: 0 } }
    : { initial: { opacity: 0 }, transition: { duration: 0.14, ease: 'easeOut' as const } }

  const visibleBlocks = useMemo(
    () => (running && !hasVisibleText ? [] : message.blocks),
    [message.blocks, running, hasVisibleText],
  )

  const activity =
    message.activities.length > 0 ? (
      <AgentActivity
        activities={message.activities}
        open={message.activitiesOpen}
        running={running}
        durationMs={message.durationMs ?? null}
        onToggle={() => onToggleActivities(message.id)}
      />
    ) : null

  const answer = hasVisibleText ? (
    <AIAnswerCard
      text={text}
      running={running}
      streaming={revealInProgress}
      showLabel={false}
    />
  ) : null

  const blocks = (
    <>
      {visibleBlocks.map((block, index) => (
        <motion.div key={`${block.kind}-${index}`} {...cardReveal} animate={{ opacity: 1 }}>
          <BlockView
            block={block}
            pendingProposalId={pendingProposalId}
            onNavigate={onNavigate}
          />
        </motion.div>
      ))}
    </>
  )

  const statusNote =
    message.status === 'failed' && message.errorKey ? (
      <ChatStatusNote
        tone="error"
        retryLabel={t('admin.ai.retry')}
        onRetry={message.retryable ? () => onRetry(message.id) : undefined}
      >
        {t(message.errorKey)}
      </ChatStatusNote>
    ) : message.status === 'cancelled' ? (
      <ChatStatusNote tone="muted">{t('ai_chat.status.cancelled')}</ChatStatusNote>
    ) : message.errorKey ? (
      <ChatStatusNote tone="error">{t(message.errorKey)}</ChatStatusNote>
    ) : message.status === 'failed' ? (
      <ChatStatusNote
        tone="error"
        retryLabel={t('admin.ai.retry')}
        onRetry={message.retryable ? () => onRetry(message.id) : undefined}
      >
        {t('admin.ai.error')}
      </ChatStatusNote>
    ) : null

  return (
    <ChatAssistantTurn
      messageId={message.id}
      anchorActive={anchorActive}
      showThinking={showThinking}
      thinkingLabel={t('admin.ai.thinking')}
      activity={activity}
      headingLabel={t(running ? 'ai_chat.status.working' : 'ai_chat.name')}
      answer={answer}
      blocks={blocks}
      statusNote={statusNote}
    />
  )
}

/**
 * The administrative assistant widget. Mounted once inside the verified admin
 * shell: a guest or a customer never reaches it, and its state is separate from
 * the storefront chat. Every visible element comes from the same shared
 * presentation components the storefront chat uses, so the appearance is
 * identical apart from the approved administrative differences.
 */
export function AdminAIHost() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const queryClient = useQueryClient()
  const shouldReduceMotion = useReducedMotion()
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [suggestionFocus] = useState(0)
  const [follower] = useState(() => new SmoothScrollFollower())
  const lastCountRef = useRef(0)

  const mode = useAdminChatStore((state) => state.mode)
  const messages = useAdminChatStore((state) => state.messages)
  const draft = useAdminChatStore((state) => state.draft)
  const pendingRunId = useAdminChatStore((state) => state.pendingRunId)
  const pendingProposalId = useAdminChatStore((state) => state.pendingProposalId)
  const threadId = useAdminChatStore((state) => state.threadId)
  const open = useAdminChatStore((state) => state.open)
  const close = useAdminChatStore((state) => state.close)
  const expand = useAdminChatStore((state) => state.expand)
  const collapse = useAdminChatStore((state) => state.collapse)
  const setDraft = useAdminChatStore((state) => state.setDraft)
  const send = useAdminChatStore((state) => state.send)
  const cancel = useAdminChatStore((state) => state.cancel)
  const clear = useAdminChatStore((state) => state.clear)
  const retry = useAdminChatStore((state) => state.retry)
  const toggleActivities = useAdminChatStore((state) => state.toggleActivities)
  const refreshProposals = useAdminChatStore((state) => state.refreshProposals)
  const setQueryClient = useAdminChatStore((state) => state.setQueryClient)

  // Applied proposals must refresh the real administrative queries.
  useEffect(() => {
    setQueryClient(queryClient)
    return () => setQueryClient(null)
  }, [queryClient, setQueryClient])

  const lastPathnameRef = useRef(pathname)
  useEffect(() => {
    if (lastPathnameRef.current === pathname) return
    lastPathnameRef.current = pathname
    const state = useAdminChatStore.getState()
    if (state.mode !== 'closed') state.close()
    if (state.mode === 'closed') void refreshProposals()
  }, [pathname, refreshProposals])

  useEffect(() => {
    if (mode === 'closed') return
    void refreshProposals()
  }, [mode, refreshProposals])

  // Returning to the window reconciles visible proposals with the server state.
  useEffect(() => {
    const onFocus = () => {
      if (useAdminChatStore.getState().mode === 'closed') return
      void refreshProposals()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshProposals])

  const handleNavigate = useCallback(
    (path: string) => {
      navigate(path)
      close()
    },
    [navigate, close],
  )

  const handleSuggestion = useCallback(
    (text: string) => {
      if (pendingRunId) return
      send({ text, page: pathname })
    },
    [pendingRunId, send, pathname],
  )

  // Shared scroll management: incoming text follows smoothly in reading order,
  // structured blocks never jump the reader and a manual scroll wins immediately.
  useEffect(() => {
    follower.setReducedMotion(shouldReduceMotion ?? false)
  }, [follower, shouldReduceMotion])

  useEffect(() => {
    const element = scrollerRef.current
    if (!element) return
    follower.setAnchorResolver(
      () => element.querySelector<HTMLElement>('[data-ai-reveal-anchor="true"]'),
    )
    follower.attach(element)
    return () => follower.detach()
  }, [follower])

  useEffect(() => {
    const element = scrollerRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => follower.noteContentChanged())
    observer.observe(element)
    for (const child of Array.from(element.children)) observer.observe(child)
    return () => observer.disconnect()
  }, [follower, messages.length, mode])

  useEffect(() => {
    const element = scrollerRef.current
    const grew = messages.length > lastCountRef.current
    const previous = messages[messages.length - 2]
    lastCountRef.current = messages.length
    if (!element) return
    if (grew && previous?.role === 'user') {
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

  const suggestions = [
    t('admin.ai.suggestion1'),
    t('admin.ai.suggestion2'),
    t('admin.ai.suggestion3'),
    t('admin.ai.suggestion4'),
    t('admin.ai.suggestion5'),
  ]
  const expanded = mode === 'expanded'
  const transition = shouldReduceMotion ? INSTANT : LAYOUT_TRANSITION
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id

  return (
    <div className="pc-ai-layer" data-testid="admin-ai-host">
      <AnimatePresence>
        {expanded && (
          <motion.div
            key="admin-ai-scrim"
            className="pc-ai-scrim"
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: shouldReduceMotion ? INSTANT : SCRIM_ENTER }}
            exit={{ opacity: 0, transition: shouldReduceMotion ? INSTANT : SCRIM_EXIT }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {mode === 'closed' ? (
          <AIChatLauncher key="admin-ai-launcher" onOpen={open} />
        ) : (
          <motion.div
            key="admin-ai-panel"
            ref={panelRef}
            layout
            transition={transition}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition }}
            exit={{ opacity: 0, transition }}
            role={expanded ? 'dialog' : 'region'}
            aria-modal={expanded ? true : undefined}
            aria-labelledby={titleId}
            tabIndex={-1}
            data-testid="admin-chat-panel"
            data-mode={mode}
            className={`pc-ai-panel ${expanded ? 'pc-ai-panel--expanded' : 'pc-ai-panel--compact'}`}
          >
            <span id={titleId} className="pc-ai-visually-hidden">
              {t('ai_chat.name')}
            </span>
            <AIChatHeader
              mode={mode}
              hasConversation={messages.length > 0}
              onExpand={expand}
              onCollapse={collapse}
              onClose={close}
              onClear={clear}
              subtitleKey="admin.ai.subtitle"
              shield
            />
            <div
              ref={scrollerRef}
              className="pc-ai-messages"
              data-testid="admin-chat-messages"
              onScroll={() => follower.handleScroll()}
              role="log"
              aria-live="polite"
              aria-relevant="additions text"
              aria-label={t('ai_chat.conversation')}
            >
              {messages.length === 0 ? (
                <ChatWelcome
                  icon={<LuSparkles />}
                  title={t('admin.ai.welcome')}
                  suggestions={suggestions}
                  onSuggestion={handleSuggestion}
                />
              ) : (
                messages.map((message) =>
                  message.role === 'user' ? (
                    <ChatUserMessage
                      key={message.id}
                      messageId={message.id}
                      text={message.text}
                      attachments={message.attachments}
                    />
                  ) : (
                    <BaoAssistantMessage
                      key={message.id}
                      message={message}
                      anchorActive={message.id === lastAssistantId}
                      pendingProposalId={pendingProposalId}
                      onNavigate={handleNavigate}
                      onToggleActivities={toggleActivities}
                      onRetry={retry}
                    />
                  ),
                )
              )}
            </div>
            <AIChatComposer
              key={threadId}
              draft={draft}
              onDraftChange={setDraft}
              processing={pendingRunId !== null}
              placeholder={t(expanded ? 'admin.ai.placeholderExpanded' : 'admin.ai.placeholder')}
              onSend={({ text, attachments }: { text: string; attachments: ChatAttachment[] }) => {
                if (!text.trim() && attachments.length === 0) return null
                send({ text, page: pathname, attachments })
                return null
              }}
              onCancel={cancel}
              focusToken={suggestionFocus * 2 + (expanded ? 2 : 1)}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
