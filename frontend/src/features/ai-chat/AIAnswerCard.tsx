import { useTranslation } from 'react-i18next'
import { motion, useReducedMotion } from 'motion/react'
import { LuSparkles } from 'react-icons/lu'
import { MarkdownContent } from './MarkdownContent'
import { pruneDuplicateTables } from './markdownTables'
import { splitRevealBlocks } from './streamingText'

/**
 * The approved assistant answer card: distinct surface, thin border, rounded
 * corners, internal padding and safe Markdown body. The single "PC Builder AI"
 * heading is rendered by the message shell, never duplicated here.
 *
 * While a response is being revealed, newly introduced Markdown blocks get a
 * lightweight opacity animation (≈130 ms) with stable identities: already
 * displayed blocks remain visually stationary and are never remounted. Restored
 * or settled answers render with `initial={false}` so old content is never
 * replayed.
 */
export function AIAnswerCard({
  text,
  running = false,
  streaming = false,
  knownProductNames = [],
  showLabel = true,
}: {
  text: string
  running?: boolean
  /** True while the visual reveal is still in progress. */
  streaming?: boolean
  /** Product names already rendered as validated cards next to this answer. */
  knownProductNames?: readonly string[]
  showLabel?: boolean
}) {
  const { t } = useTranslation()
  const reduceMotion = useReducedMotion() ?? false
  const content = pruneDuplicateTables(text, knownProductNames)
  const blocks = splitRevealBlocks(content, streaming)
  const animate = streaming && !reduceMotion

  return (
    <article className="pc-ai-answer" data-testid="ai-answer-card" data-streaming={streaming}>
      {showLabel && (
        <p className="pc-ai-answer__label">
          <LuSparkles className="pc-ai-message__spark" aria-hidden="true" />
          <span>{t(running ? 'ai_chat.status.working' : 'ai_chat.name')}</span>
        </p>
      )}
      {blocks.length > 0 ? (
        blocks.map((block) => (
          <motion.div
            key={block.key}
            className="pc-ai-answer__block"
            data-active={block.active ? 'true' : 'false'}
            initial={animate ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            transition={animate ? { duration: 0.13, ease: 'easeOut' } : { duration: 0 }}
          >
            <MarkdownContent content={block.text} />
          </motion.div>
        ))
      ) : (
        <MarkdownContent content={content} />
      )}
    </article>
  )
}
