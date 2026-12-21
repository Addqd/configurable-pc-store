import { useTranslation } from 'react-i18next'
import { MarkdownContent } from './MarkdownContent'
import { pruneDuplicateTables } from './markdownTables'
import type { BuildChangeSetModel, Slot } from './types'
import { useFormatPrice } from '../../utils/useFormatPrice'

interface AIChangeCardProps {
  changeset: BuildChangeSetModel
}

/**
 * Explicit before/after change set (upgrades and rollback proposals). An empty
 * or unchanged change set never renders a card at all.
 */
export function AIChangeCard({ changeset }: AIChangeCardProps) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  if (changeset.changes.length === 0 || changeset.outcome === 'unchanged') return null
  const slotLabel = (slot: Slot) => t(`ai_chat.slots.${slot}`, { defaultValue: slot })
  const title =
    changeset.title ||
    (changeset.reversalOf ? t('ai_chat.changes.rollbackTitle') : t('ai_chat.changes.title'))
  const knownProductNames = changeset.changes
    .flatMap((change) => [change.oldProduct?.name, change.newProduct?.name])
    .filter((name): name is string => Boolean(name))
  const reasonContent = pruneDuplicateTables(changeset.reason, knownProductNames)

  return (
    <article className="pc-ai-build pc-ai-changes" data-testid="ai-build-changeset">
      <header className="pc-ai-build__header">
        <h3 className="pc-ai-build__title">{title}</h3>
        {reasonContent && (
          <MarkdownContent content={reasonContent} className="pc-ai-build__markdown" />
        )}
      </header>

      <ul className="pc-ai-changes__list">
        {changeset.changes.map((change) => {
          const oldOccupied = change.oldProductId !== null || change.oldProduct !== null
          const newOccupied = change.newProductId !== null || change.newProduct !== null
          const oldLabel = change.oldProduct
            ? change.oldProduct.name
            : oldOccupied
              ? t('ai_chat.build.productUnavailable')
              : t('ai_chat.apply.emptySlot')
          const newLabel = change.newProduct
            ? change.newProduct.name
            : change.operation === 'remove' || !newOccupied
              ? t('ai_chat.apply.removed')
              : t('ai_chat.build.productUnavailable')
          return (
            <li key={change.slot} className="pc-ai-changes__item" data-operation={change.operation}>
              <span className="pc-ai-changes__slot">{slotLabel(change.slot)}</span>
              <span className="pc-ai-changes__old">
                {oldLabel}
                {change.oldProduct && (
                  <span className="pc-ai-changes__price">{formatPrice(change.oldProduct.priceRub)}</span>
                )}
              </span>
              <span className="pc-ai-changes__arrow" aria-hidden="true">
                →
              </span>
              <span className="pc-ai-changes__new">
                {newLabel}
                {change.newProduct && (
                  <span className="pc-ai-changes__price">{formatPrice(change.newProduct.priceRub)}</span>
                )}
              </span>
            </li>
          )
        })}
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
    </article>
  )
}
