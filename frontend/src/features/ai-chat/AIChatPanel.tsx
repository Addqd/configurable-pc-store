import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useAIChatStore } from './aiChatStore'
import { AIChatComposer } from './AIChatComposer'
import { AIChatHeader } from './AIChatHeader'
import { AIChatMessages } from './AIChatMessages'
import type { ChatMode } from './types'
import './aiChat.css'

/** Elements that can receive keyboard focus inside the dialog, in DOM order. */
const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

/** Geometry change between the floating window and the centred dialog. */
const LAYOUT_TRANSITION = { duration: 0.3, ease: [0.2, 0, 0, 1] } as const
const INSTANT_TRANSITION = { duration: 0 } as const

interface AIChatPanelProps {
  mode: Exclude<ChatMode, 'closed'>
}

/**
 * The one conversation surface: the floating window and the centred dialog are the
 * same mounted element with different geometry classes, so the messages, the scroll
 * position and the input draft are never remounted or rebuilt.
 *
 * In the expanded state the panel is a real dialog: it traps the keyboard, locks
 * the page scroll without shifting the layout, closes on Escape and returns the
 * focus to the control the visitor came from. Escape is ignored whenever another
 * modal of the application owns the screen, so the existing dialog priority is
 * preserved.
 */
export function AIChatPanel({ mode }: AIChatPanelProps) {
  const { t } = useTranslation()
  const expanded = mode === 'expanded'
  const shouldReduceMotion = useReducedMotion()
  const titleId = useId()

  const messages = useAIChatStore((state) => state.messages)
  const threadId = useAIChatStore((state) => state.threadId)
  const ready = useAIChatStore((state) => state.ready)
  const draft = useAIChatStore((state) => state.draft)
  const processing = useAIChatStore((state) => state.pendingRunId !== null)
  const setDraft = useAIChatStore((state) => state.setDraft)
  const expand = useAIChatStore((state) => state.expand)
  const collapse = useAIChatStore((state) => state.collapse)
  const close = useAIChatStore((state) => state.close)
  const clearConversation = useAIChatStore((state) => state.clearConversation)
  const toggleActivities = useAIChatStore((state) => state.toggleActivities)
  const send = useAIChatStore((state) => state.send)
  const cancelRun = useAIChatStore((state) => state.cancelRun)

  const panelRef = useRef<HTMLDivElement>(null)
  const confirmCancelRef = useRef<HTMLButtonElement>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [suggestionFocus, setSuggestionFocus] = useState(0)
  /**
   * The composer takes the keyboard when the conversation opens, when it expands
   * and when a starter is chosen. Deriving the token during render keeps the panel
   * free of an effect that would only schedule a second render.
   */
  const focusToken = suggestionFocus * 2 + (expanded ? 2 : 1)

  const suggestions = [
    t('ai_chat.welcome.suggestion1'),
    t('ai_chat.welcome.suggestion2'),
    t('ai_chat.welcome.suggestion3'),
  ]

  useEffect(() => {
    if (!confirmOpen) return
    confirmCancelRef.current?.focus({ preventScroll: true })
  }, [confirmOpen])

  // Expanded dialog: scroll lock with a reserved scrollbar gutter (no layout shift)
  // and focus restoration when the dialog is collapsed, closed or unmounted.
  useEffect(() => {
    if (!expanded) return
    const focusedBefore = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const root = document.documentElement
    const previousBodyOverflow = document.body.style.overflow
    const previousGutter = root.style.scrollbarGutter
    const reservesGutter = root.clientWidth > 0 && window.innerWidth - root.clientWidth > 0
    document.body.style.overflow = 'hidden'
    if (reservesGutter) root.style.scrollbarGutter = 'stable'

    return () => {
      document.body.style.overflow = previousBodyOverflow
      if (reservesGutter) root.style.scrollbarGutter = previousGutter
      focusedBefore?.focus({ preventScroll: true })
    }
  }, [expanded])

  useEffect(() => {
    const isOwnPanel = (element: Element | null) => element === panelRef.current

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && !(event.key === 'Tab' && expanded)) return
      const panel = panelRef.current
      if (!panel) return
      // Another modal of the application owns the screen: its own Escape handling
      // and its own focus trap stay in charge.
      const otherModal = Array.from(
        document.querySelectorAll('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'),
      ).some((element) => !isOwnPanel(element))
      if (otherModal) return

      if (event.key === 'Escape') {
        event.preventDefault()
        if (confirmOpen) {
          setConfirmOpen(false)
          return
        }
        if (expanded) collapse()
        else close()
        return
      }

      // Focus trap: Tab cycles inside the dialog and can never reach the page.
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (element) => element.getClientRects().length > 0,
      )
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) return
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || active === panel)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [expanded, confirmOpen, collapse, close])

  const handleSuggestion = useCallback(
    (text: string) => {
      // A starter is a send, not a draft: the message becomes a user turn and the
      // mock run starts at once. `send` refuses a second run while one is pending.
      if (processing) return
      send({ text })
      setSuggestionFocus((value) => value + 1)
    },
    [processing, send],
  )

  const transition = shouldReduceMotion ? INSTANT_TRANSITION : LAYOUT_TRANSITION

  return (
    <motion.div
      ref={panelRef}
      // One animator only: Motion animates the panel's geometry change with `layout`.
      // The enter/exit part is opacity-only -- animating `scale` here would compete
      // with the scale transform the layout projection itself applies.
      layout
      transition={transition}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition }}
      exit={{ opacity: 0, transition }}
      role={expanded ? 'dialog' : 'region'}
      aria-modal={expanded ? true : undefined}
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="ai-chat-panel"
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
        onClear={() => setConfirmOpen(true)}
      />

      <AIChatMessages
        messages={messages}
        ready={ready}
        mode={mode}
        suggestions={suggestions}
        onSuggestion={handleSuggestion}
        onToggleActivities={toggleActivities}
      />

      <AnimatePresence>
        {confirmOpen && (
          <motion.div
            key="clear-confirm"
            className="pc-ai-confirm"
            role="alertdialog"
            aria-label={t('ai_chat.clear.title')}
            initial={{ opacity: 0, y: shouldReduceMotion ? 0 : 6 }}
            animate={{ opacity: 1, y: 0, transition }}
            exit={{ opacity: 0, y: shouldReduceMotion ? 0 : 6, transition }}
          >
            <p className="pc-ai-confirm__text">{t('ai_chat.clear.title')}</p>
            <p className="pc-ai-confirm__note">{t('ai_chat.clear.note')}</p>
            <div className="pc-ai-confirm__actions">
              <button
                ref={confirmCancelRef}
                type="button"
                className="pc-ai-button pc-ai-button--ghost"
                onClick={() => setConfirmOpen(false)}
              >
                {t('ai_chat.clear.cancel')}
              </button>
              <button
                type="button"
                className="pc-ai-button pc-ai-button--danger"
                onClick={() => {
                  clearConversation()
                  setConfirmOpen(false)
                }}
              >
                {t('ai_chat.clear.confirm')}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AIChatComposer
        // Clearing the conversation starts a new thread: the composer is rebuilt so
        // no chip of the previous conversation survives the reset.
        key={threadId}
        draft={draft}
        onDraftChange={setDraft}
        processing={processing}
        placeholder={t(
          expanded ? 'ai_chat.composer.placeholderExpanded' : 'ai_chat.composer.placeholder',
        )}
        onSend={send}
        onCancel={cancelRun}
        focusToken={focusToken}
      />
    </motion.div>
  )
}
