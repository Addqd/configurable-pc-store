import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { AIChatComposer } from '../AIChatComposer'
import { AIChatHeader } from '../AIChatHeader'
import { AIChatLauncher } from '../AIChatLauncher'
import { MarkdownContent } from '../MarkdownContent'
import { ThinkingIndicator } from '../ThinkingIndicator'
import { AIProductCard } from '../AIProductCard'
import { AdminChangePanel } from './AdminChangePanel'
import { buildAdminNavigationPath, productCardAdminPath, type AdminNavigationBlock } from './adminNavigation'
import { useAdminChatStore, type BaoActivity, type BaoBlock, type BaoMessage, type BaoProductCard } from './adminChatStore'
import '../aiChat.css'

const SCRIM_ENTER = { duration: 0.22, ease: 'easeOut' } as const
const SCRIM_EXIT = { duration: 0.16, ease: 'easeOut' } as const
const INSTANT = { duration: 0 } as const
const LAYOUT_TRANSITION = { duration: 0.3, ease: [0.2, 0, 0, 1] } as const

function cardModel(card: BaoProductCard) {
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

function ActivityRow({ activity }: { activity: BaoActivity }) {
  const { t } = useTranslation()
  return (
    <li className="pc-ai-activity__row" data-state={activity.state}>
      <span className="pc-ai-activity__name">{t(`admin.ai.agent_${activity.agent}`)}</span>
      <span className="pc-ai-activity__status">
        {t(activity.state === 'completed' ? 'admin.ai.activityDone' : activity.state === 'failed' ? 'admin.ai.activityFailed' : 'admin.ai.activityRunning')}
      </span>
    </li>
  )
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
    return (
      <div className="pc-ai-cards">
        {block.products.map((card) => (
          <AIProductCard key={card.product_id} product={cardModel(card)} to={productCardAdminPath(card)} />
        ))}
      </div>
    )
  }
  if (block.kind === 'navigation') {
    const navigation = block as AdminNavigationBlock
    const path = navigation.state === 'ready' ? buildAdminNavigationPath(navigation.destination, navigation.params) : null
    if (!path) return null
    return (
      <button
        type="button"
        className="pc-ai-navigation"
        data-testid={`admin-navigation-${navigation.destination}`}
        onClick={() => onNavigate(path)}
      >
        {t(navigation.label_key, { defaultValue: t('admin.ai.open_report') })}
      </button>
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

function MessageView({
  message,
  pendingProposalId,
  onNavigate,
}: {
  message: BaoMessage
  pendingProposalId: string | null
  onNavigate: (path: string) => void
}) {
  const { t } = useTranslation()
  if (message.role === 'user') {
    return (
      <div className="pc-ai-message pc-ai-message--user" data-role="user">
        <div className="pc-ai-message__bubble">{message.text}</div>
      </div>
    )
  }
  return (
    <div className="pc-ai-message pc-ai-message--assistant" data-role="assistant" data-status={message.status}>
      {message.activities.length > 0 && (
        <ul className="pc-ai-activity" aria-live="polite">
          {message.activities.map((activity) => (
            <ActivityRow key={activity.id} activity={activity} />
          ))}
        </ul>
      )}
      {message.status === 'pending' && message.text.length === 0 && (
        <ThinkingIndicator label={t('admin.ai.thinking')} />
      )}
      {message.text.length > 0 && <MarkdownContent content={message.text} />}
      {message.blocks.map((block, index) => (
        <BlockView
          key={`${block.kind}-${index}`}
          block={block}
          pendingProposalId={pendingProposalId}
          onNavigate={onNavigate}
        />
      ))}
      {message.status === 'failed' && message.errorKey && (
        <p className="pc-ai-message__error" role="alert">
          {t(message.errorKey)}
        </p>
      )}
    </div>
  )
}

/**
 * The administrative assistant widget. Mounted once inside the verified admin
 * shell: a guest or a customer never reaches it, and its state is separate from
 * the storefront chat.
 */
export function AdminAIHost() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const shouldReduceMotion = useReducedMotion()
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const [suggestionFocus, setSuggestionFocus] = useState(0)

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
  const refreshProposals = useAdminChatStore((state) => state.refreshProposals)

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
      setSuggestionFocus((value) => value + 1)
    },
    [pendingRunId, send, pathname],
  )

  const suggestions = [
    t('admin.ai.suggestion1'),
    t('admin.ai.suggestion2'),
    t('admin.ai.suggestion3'),
    t('admin.ai.suggestion4'),
    t('admin.ai.suggestion5'),
  ]
  const expanded = mode === 'expanded'
  const transition = shouldReduceMotion ? INSTANT : LAYOUT_TRANSITION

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
            <div className="pc-ai-messages" data-testid="admin-chat-messages">
              {messages.length === 0 ? (
                <div className="pc-ai-welcome">
                  <p className="pc-ai-welcome__title">{t('admin.ai.welcome')}</p>
                  <div className="pc-ai-suggestions">
                    {suggestions.map((suggestion, index) => (
                      <button
                        key={suggestion}
                        type="button"
                        className="pc-ai-suggestion"
                        data-active={index === suggestionFocus % suggestions.length}
                        onClick={() => handleSuggestion(suggestion)}
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((message) => (
                  <MessageView
                    key={message.id}
                    message={message}
                    pendingProposalId={pendingProposalId}
                    onNavigate={handleNavigate}
                  />
                ))
              )}
            </div>
            <AIChatComposer
              key={threadId}
              draft={draft}
              onDraftChange={setDraft}
              processing={pendingRunId !== null}
              placeholder={t(expanded ? 'admin.ai.placeholderExpanded' : 'admin.ai.placeholder')}
              onSend={({ text }) => {
                if (!text.trim()) return null
                send({ text, page: pathname })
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
