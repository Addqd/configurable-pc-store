import { useTranslation } from 'react-i18next'
import type { BaoProposalView } from './adminApi'

interface AdminChangePanelProps {
  proposal: BaoProposalView
  pending: boolean
  onApply: (proposalId: string) => void
  onUndo: (proposalId: string) => void
  onDiscard: (proposalId: string) => void
}

const STATE_KEYS: Record<BaoProposalView['state'], string> = {
  ready: 'admin.ai.stateReady',
  pending: 'admin.ai.statePending',
  applied: 'admin.ai.stateApplied',
  unchanged: 'admin.ai.stateUnchanged',
  undone: 'admin.ai.stateUndone',
  restorable: 'admin.ai.stateRestorable',
  conflict: 'admin.ai.stateConflict',
  partial: 'admin.ai.statePartial',
  expired: 'admin.ai.stateExpired',
  discarded: 'admin.ai.stateDiscarded',
}

function display(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'да' : 'нет'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/**
 * One proposal card: the exact changes as "было → станет" and the single action
 * offered by the server-side state. Nothing here writes on its own — a click
 * invokes the protected endpoint, which re-validates the administrator, the
 * proposal revision and the current stored values.
 */
export function AdminChangePanel({ proposal, pending, onApply, onUndo, onDiscard }: AdminChangePanelProps) {
  const { t } = useTranslation()
  const actions = proposal.allowed_actions
  const applied = proposal.state === 'applied'
  const applyLabel = applied
    ? t('admin.ai.restore')
    : proposal.operation.endsWith('.create')
      ? t('admin.ai.apply')
      : t('admin.ai.applyChanges')

  return (
    <article className="pc-ai-change" data-testid={`admin-change-panel-${proposal.proposal_id}`} data-state={proposal.state}>
      <header className="pc-ai-change__header">
        <p className="pc-ai-change__title">{proposal.target.title}</p>
        <p className="pc-ai-change__state">{t(STATE_KEYS[proposal.state])}</p>
      </header>
      {proposal.changes.length > 0 && (
        <ul className="pc-ai-change__list">
          {proposal.changes.map((change) => (
            <li key={change.field} className="pc-ai-change__row">
              <span className="pc-ai-change__label">{change.label}</span>
              <span className="pc-ai-change__values">
                <span className="pc-ai-change__before">{display(change.before)}</span>
                <span aria-hidden="true"> → </span>
                <span className="pc-ai-change__after">
                  {display(change.after)}
                  {change.unit ? ` ${change.unit}` : ''}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {proposal.note && <p className="pc-ai-change__note">{proposal.note}</p>}
      <div className="pc-ai-change__actions">
        {actions.includes('apply') && (
          <button
            type="button"
            className="pc-ai-change__button pc-ai-change__button--primary"
            disabled={pending}
            onClick={() => onApply(proposal.proposal_id)}
          >
            {applyLabel}
          </button>
        )}
        {actions.includes('undo') && (
          <button
            type="button"
            className="pc-ai-change__button"
            disabled={pending}
            onClick={() => onUndo(proposal.proposal_id)}
          >
            {t('admin.ai.undo')}
          </button>
        )}
        {actions.includes('discard') && (
          <button
            type="button"
            className="pc-ai-change__button"
            disabled={pending}
            onClick={() => onDiscard(proposal.proposal_id)}
          >
            {t('admin.ai.discard')}
          </button>
        )}
      </div>
    </article>
  )
}
