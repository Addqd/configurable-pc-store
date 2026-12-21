import { useTranslation } from 'react-i18next'
import { LuSparkles } from 'react-icons/lu'
import { MarkdownContent } from './MarkdownContent'
import { pruneDuplicateTables } from './markdownTables'

/**
 * The approved assistant answer card: distinct surface, thin border, rounded
 * corners, internal padding and safe Markdown body. The single "PC Builder AI"
 * heading is rendered by the message shell, never duplicated here.
 */
export function AIAnswerCard({
  text,
  running = false,
  knownProductNames = [],
  showLabel = true,
}: {
  text: string
  running?: boolean
  /** Product names already rendered as validated cards next to this answer. */
  knownProductNames?: readonly string[]
  showLabel?: boolean
}) {
  const { t } = useTranslation()
  const content = pruneDuplicateTables(text, knownProductNames)
  return (
    <article className="pc-ai-answer" data-testid="ai-answer-card">
      {showLabel && (
        <p className="pc-ai-answer__label">
          <LuSparkles className="pc-ai-message__spark" aria-hidden="true" />
          <span>{t(running ? 'ai_chat.status.working' : 'ai_chat.name')}</span>
        </p>
      )}
      <MarkdownContent content={content} />
    </article>
  )
}
