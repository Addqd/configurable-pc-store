import { useTranslation } from 'react-i18next'
import { LuSparkles } from 'react-icons/lu'
import { MarkdownContent } from './MarkdownContent'

/**
 * The approved assistant answer card: distinct surface, thin border, rounded
 * corners, internal padding, PC Builder AI identity/icon and safe Markdown body.
 */
export function AIAnswerCard({ text, running = false }: { text: string; running?: boolean }) {
  const { t } = useTranslation()
  return (
    <article className="pc-ai-answer" data-testid="ai-answer-card">
      <p className="pc-ai-answer__label">
        <LuSparkles className="pc-ai-message__spark" aria-hidden="true" />
        <span>{t(running ? 'ai_chat.status.working' : 'ai_chat.name')}</span>
      </p>
      <MarkdownContent content={text} />
    </article>
  )
}
