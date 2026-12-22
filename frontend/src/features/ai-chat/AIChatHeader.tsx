import { useTranslation } from 'react-i18next'
import { LuBot, LuMaximize2, LuMinimize2, LuTrash2, LuX } from 'react-icons/lu'
import { FiShield } from 'react-icons/fi'
import type { ChatMode } from './types'

interface AIChatHeaderProps {
  mode: Exclude<ChatMode, 'closed'>
  /** Whether there is any message to clear. */
  hasConversation: boolean
  onExpand: () => void
  onCollapse: () => void
  onClose: () => void
  onClear: () => void
  /** Overrides the subtitle key for the administrative assistant. */
  subtitleKey?: string
  /** Small shield variation of the robot tile used by the administrator chat. */
  shield?: boolean
}

/**
 * Product identity of the chat: robot tile, name, availability line and the panel
 * controls. The clear control is the one addition the reference does not show —
 * the task requires a clear-conversation action, and it is styled exactly like the
 * two controls next to it so the header keeps one rhythm.
 */
export function AIChatHeader({
  mode,
  hasConversation,
  onExpand,
  onCollapse,
  onClose,
  onClear,
  subtitleKey = 'ai_chat.subtitle',
  shield = false,
}: AIChatHeaderProps) {
  const { t } = useTranslation()
  const expanded = mode === 'expanded'

  return (
    <header className="pc-ai-header">
      <span className="pc-ai-header__tile" aria-hidden="true">
        <LuBot className="pc-ai-header__glyph" />
        {shield && <FiShield className="pc-ai-header__shield" data-testid="admin-chat-shield" />}
      </span>
      <div className="pc-ai-header__text">
        <h2 className="pc-ai-header__title">{t('ai_chat.name')}</h2>
        <p className="pc-ai-header__subtitle">
          <span className="pc-ai-header__dot" aria-hidden="true" />
          {t(subtitleKey)}
        </p>
      </div>
      <div className="pc-ai-header__actions">
        {hasConversation && (
          <button
            type="button"
            className="pc-ai-icon-button"
            onClick={onClear}
            aria-label={t('ai_chat.actions.clear')}
            title={t('ai_chat.actions.clear')}
          >
            <LuTrash2 aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="pc-ai-icon-button"
          onClick={expanded ? onCollapse : onExpand}
          aria-label={expanded ? t('ai_chat.actions.collapse') : t('ai_chat.actions.expand')}
          title={expanded ? t('ai_chat.actions.collapse') : t('ai_chat.actions.expand')}
        >
          {expanded ? <LuMinimize2 aria-hidden="true" /> : <LuMaximize2 aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="pc-ai-icon-button"
          onClick={onClose}
          aria-label={t('ai_chat.actions.close')}
          title={t('ai_chat.actions.close')}
        >
          <LuX aria-hidden="true" />
        </button>
      </div>
    </header>
  )
}
