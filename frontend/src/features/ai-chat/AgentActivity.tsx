import { useTranslation } from 'react-i18next'
import { LuChevronDown, LuCircleCheck, LuList, LuX } from 'react-icons/lu'
import type { AgentActivity as AgentActivityRecord, AgentId } from './types'

interface AgentActivityProps {
  activities: readonly AgentActivityRecord[]
  /** Whether the section is open. */
  open: boolean
  /** The run is still producing an answer. */
  running: boolean
  onToggle: () => void
}

/**
 * The visible work of the three specialised agents.
 *
 * Only identity, order and state are rendered — the human-readable sentence comes
 * from localization, so no prompt, chain of thought, tool argument or framework
 * identifier can ever reach the screen. While the run is active the section shows
 * the per-agent progress icons and the "N из M этапов" counter; once the run has
 * finished it becomes the compact result list with the accent bars the expanded
 * reference shows, and the visitor can fold it away.
 */
export function AgentActivity({ activities, open, running, onToggle }: AgentActivityProps) {
  const { t } = useTranslation()
  if (activities.length === 0) return null

  const done = activities.filter(
    (activity) => activity.state === 'completed' || activity.state === 'failed',
  ).length

  return (
    <section className="pc-ai-activity" data-open={open ? 'true' : 'false'}>
      <button
        type="button"
        className="pc-ai-activity__header"
        onClick={onToggle}
        aria-expanded={open}
      >
        <span className="pc-ai-activity__heading">
          {!running && <LuList className="pc-ai-activity__heading-icon" aria-hidden="true" />}
          <span className="pc-ai-activity__heading-text">
            {t(running ? 'ai_chat.activity.titleRunning' : 'ai_chat.activity.titleDone')}
          </span>
        </span>
        <span className="pc-ai-activity__meta">
          {running ? (
            <span className="pc-ai-activity__counter">
              {t('ai_chat.activity.counter', { done, total: activities.length })}
            </span>
          ) : (
            <LuChevronDown
              className="pc-ai-activity__chevron"
              data-open={open ? 'true' : 'false'}
              aria-hidden="true"
            />
          )}
        </span>
      </button>

      {open && (
        <ol className="pc-ai-activity__list">
          {activities.map((activity) => (
            <AgentActivityRow key={activity.id} activity={activity} runFinished={!running} />
          ))}
        </ol>
      )}
    </section>
  )
}

function AgentActivityRow({
  activity,
  runFinished,
}: {
  activity: AgentActivityRecord
  runFinished: boolean
}) {
  const { t } = useTranslation()
  const agent = activity.agent satisfies AgentId
  const name = t(`ai_chat.agents.${agent}.name`)
  const detail = t(`ai_chat.agents.${agent}.${activity.state}`)

  return (
    <li className="pc-ai-activity__row" data-state={activity.state}>
      {runFinished ? (
        <span className="pc-ai-activity__bar" aria-hidden="true" />
      ) : (
        <ActivityStateIcon state={activity.state} />
      )}
      <span className="pc-ai-activity__body">
        <span className="pc-ai-activity__agent">
          {runFinished
            ? t('ai_chat.activity.finishedRow', {
                agent: name,
                state: t(`ai_chat.activityState.${activity.state}`),
              })
            : name}
        </span>
        <span className="pc-ai-activity__detail">{detail}</span>
      </span>
    </li>
  )
}

function ActivityStateIcon({ state }: { state: AgentActivityRecord['state'] }) {
  if (state === 'completed') {
    return <LuCircleCheck className="pc-ai-activity__icon" data-state="completed" aria-hidden="true" />
  }
  if (state === 'failed') {
    return <LuX className="pc-ai-activity__icon" data-state="failed" aria-hidden="true" />
  }
  if (state === 'running') {
    return <span className="pc-ai-activity__spinner" data-state="running" aria-hidden="true" />
  }
  return <span className="pc-ai-activity__dot" data-state="pending" aria-hidden="true" />
}
