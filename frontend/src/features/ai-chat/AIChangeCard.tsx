import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ApplyPanel } from './ApplyPanel'
import { CompatibilitySummary } from './CompatibilitySummary'
import { targetFromChangeSet } from './applyProposal'
import type { BuildChangeSetModel, Slot } from './types'
import { useFormatPrice } from '../../utils/useFormatPrice'

interface AIChangeCardProps {
  changeset: BuildChangeSetModel
  text?: string
  children?: ReactNode
}

/** Explicit before/after change set (upgrades and rollback proposals). */
export function AIChangeCard({ changeset, text, children }: AIChangeCardProps) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const slotLabel = (slot: Slot) => t(`builder.components.${slot}`, { defaultValue: slot })
  const title = changeset.title || (changeset.reversalOf ? t('ai_chat.changes.rollbackTitle') : t('ai_chat.changes.title'))
  const explanation = text?.trim() ?? ''
  const showExplanation = explanation.length > 0 && explanation !== changeset.reason.trim()

  return (
    <article className="pc-ai-build pc-ai-changes" data-testid="ai-build-changeset">
      <header className="pc-ai-build__header">
        <h3 className="pc-ai-build__title">{title}</h3>
        {changeset.reason && <p className="pc-ai-build__text">{changeset.reason}</p>}
        {showExplanation && <p className="pc-ai-build__text">{explanation}</p>}
      </header>

      <ul className="pc-ai-changes__list">
        {changeset.changes.map((change) => (
          <li key={change.slot} className="pc-ai-changes__item" data-operation={change.operation}>
            <span className="pc-ai-changes__slot">{slotLabel(change.slot)}</span>
            <span className="pc-ai-changes__old">
              {change.oldProduct?.name ?? t('ai_chat.apply.emptySlot')}
              {change.oldProduct && (
                <span className="pc-ai-changes__price">{formatPrice(change.oldProduct.priceRub)}</span>
              )}
            </span>
            <span className="pc-ai-changes__arrow" aria-hidden="true">
              →
            </span>
            <span className="pc-ai-changes__new">
              {change.newProduct?.name ?? t('ai_chat.apply.removed')}
              {change.newProduct && (
                <span className="pc-ai-changes__price">{formatPrice(change.newProduct.priceRub)}</span>
              )}
            </span>
          </li>
        ))}
      </ul>

      {(changeset.totalBefore !== null || changeset.totalAfter !== null) && (
        <div className="pc-ai-build__total">
          <span>{t('ai_chat.changes.total')}</span>
          <strong>
            {changeset.totalBefore !== null && (
              <span className="pc-ai-changes__total-before">{formatPrice(changeset.totalBefore)}</span>
            )}
            {changeset.totalBefore !== null && changeset.totalAfter !== null && (
              <span aria-hidden="true"> → </span>
            )}
            {changeset.totalAfter !== null && <span>{formatPrice(changeset.totalAfter)}</span>}
          </strong>
        </div>
      )}

      {changeset.compatibility ? (
        <CompatibilitySummary report={changeset.compatibility} />
      ) : (
        <p className="pc-ai-compat__unchecked" data-status="unknown">
          {t('ai_chat.compat.unchecked')}
        </p>
      )}

      {changeset.changes.length > 0 && (
        <ApplyPanel
          makeTarget={() => targetFromChangeSet(changeset)}
          labelKey="ai_chat.apply.changes"
        />
      )}

      {children}
    </article>
  )
}
