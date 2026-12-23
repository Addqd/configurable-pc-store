import { useTranslation } from 'react-i18next'
import { motion, useReducedMotion } from 'motion/react'
import { LuBot } from 'react-icons/lu'

const ENTER = { duration: 0.22, ease: 'easeOut' } as const
const EXIT = { duration: 0.16, ease: 'easeOut' } as const
const INSTANT = { duration: 0 } as const

/**
 * The closed state: the single entry point of the assistant.
 *
 * It shows the robot glyph only — no visible text — with the product name kept as
 * the accessible name and the tooltip. It uses the same teal gradient as the panel
 * header tile, so the closed and open states read as one product, and it lives in
 * the bottom-right corner lifted above the notification stack by the host.
 */
export function AIChatLauncher({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation()
  const shouldReduceMotion = useReducedMotion()
  const enter = shouldReduceMotion ? INSTANT : ENTER
  const exit = shouldReduceMotion ? INSTANT : EXIT

  return (
    <motion.button
      type="button"
      className="pc-ai-launcher"
      onClick={onOpen}
      aria-label={t('ai_chat.launcher.label')}
      title={t('ai_chat.launcher.label')}
      data-testid="ai-chat-launcher"
      initial={{ opacity: 0, scale: shouldReduceMotion ? 1 : 0.9 }}
      animate={{ opacity: 1, scale: 1, transition: enter }}
      exit={{ opacity: 0, scale: shouldReduceMotion ? 1 : 0.9, transition: exit }}
    >
      <LuBot className="pc-ai-launcher__glyph" aria-hidden="true" />
    </motion.button>
  )
}
