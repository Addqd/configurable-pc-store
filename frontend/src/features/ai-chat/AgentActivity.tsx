import { useTranslation } from 'react-i18next'
import { LuChevronDown, LuCircleCheck, LuList, LuX } from 'react-icons/lu'
import { describeDuration } from './duration'
import { failureMessageKey } from './failureMessages'
import type { AgentActivity as AgentActivityRecord, ChatAgentId } from './types'

/** One activity row of either domain, rendered by the same presentation. */
type ActivityRecord = Omit<AgentActivityRecord, 'agent'> & { agent: ChatAgentId }

interface AgentActivityProps {
  activities: readonly ActivityRecord[]
  /** Whether the section is open. */
  open: boolean
  /** The run is still producing an answer. */
  running: boolean
  /**
   * Completed execution time of this answer's run in milliseconds, measured once
   * at run completion. `null`/missing (older restored history) keeps the neutral
   * completed title instead of inventing a duration.
   */
  durationMs?: number | null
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
export function AgentActivity({ activities, open, running, durationMs = null, onToggle }: AgentActivityProps) {
  const { t, i18n } = useTranslation()
  if (activities.length === 0) return null

  const done = activities.filter(
    (activity) => activity.state === 'completed' || activity.state === 'failed',
  ).length
  const duration = running ? null : describeDuration(durationMs, i18n.language === 'en' ? 'en' : 'ru')
  const title = running
    ? t('ai_chat.activity.titleRunning')
    : duration
      ? t(duration.key, duration.params)
      : t('ai_chat.activity.titleDone')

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
            {title}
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
  activity: ActivityRecord
  runFinished: boolean
}) {
  const { t } = useTranslation()
  const agent = activity.agent satisfies ChatAgentId
  const deterministic = activity.mode === 'deterministic'
  const preinvoked = activity.mode === 'preinvoked'
  const name = deterministic
    ? t('ai_chat.agents.value.deterministicName')
    : preinvoked
      ? t('ai_chat.agents.value.preinvokedName')
      : t(`ai_chat.agents.${agent}.name`)
  const operationLabel =
    deterministic && activity.operation
      ? t(`ai_chat.agents.value.operations.${activity.operation}`, {
          defaultValue: t('ai_chat.agents.value.deterministicOperationFallback'),
        })
      : null
  // A failed row explains the real typed failure category instead of implying
  // that compatibility itself failed for every unrelated error.
  const detail =
    activity.state === 'failed'
      ? t(failureMessageKey(activity.errorKind, agent, activity.recovered === true))
      : operationLabel
        ? operationLabel
        : preinvoked
          ? t(
              activity.state === 'completed'
                ? 'ai_chat.agents.value.preinvokedCompleted'
                : 'ai_chat.agents.value.preinvokedRunning',
            )
          : t(`ai_chat.agents.${agent}.${activity.state}`)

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

function ActivityStateIcon({ state }: { state: ActivityRecord['state'] }) {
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
