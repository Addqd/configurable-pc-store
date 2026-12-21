import { useTranslation } from 'react-i18next'
import type { CompatibilityItem, CompatibilityReportModel, Slot } from './types'

/**
 * One authoritative compatibility block. It separates:
 *  - whether a real backend check ran (`checked`),
 *  - whether the check covered the complete eight-slot build (`complete`),
 *  - component compatibility verdicts of that check.
 * Raw internal slot names and backend technical messages are never displayed.
 */
export function CompatibilitySummary({ report }: { report: CompatibilityReportModel }) {
  const { t } = useTranslation()
  const checked = report.checked !== false
  const missingSlots = report.missingSlots ?? []
  const complete = report.complete ?? (checked && missingSlots.length === 0)
  const slotLabel = (slot: Slot) => t(`ai_chat.slots.${slot}`, { defaultValue: slot })

  const itemLabel = (item: CompatibilityItem): string => {
    if (item.productName) return item.productName
    if (item.slot && item.slot in slotLabels) return slotLabel(item.slot as Slot)
    return t('ai_chat.compat.componentLabel')
  }
  const itemDetail = (item: CompatibilityItem): string => {
    const codeKey = item.code ? `ai_chat.compat.codes.${item.code}` : null
    if (codeKey) {
      const translated = t(codeKey, { defaultValue: '' })
      if (translated) return translated
    }
    return t(`ai_chat.compat.status.${item.status}`)
  }
  const attention = report.items.filter(
    (item) =>
      item.status !== 'compatible' &&
      item.code !== 'required_component_missing' &&
      item.code !== 'category_ok',
  )

  return (
    <section className="pc-ai-compat" data-status={report.overallStatus} data-checked={checked}>
      <div className="pc-ai-compat__head">
        <span className="pc-ai-compat__label">{t('ai_chat.compat.title')}</span>
        {checked ? (
          <span className="pc-ai-compat__status" data-status={report.overallStatus}>
            {t(`ai_chat.compat.status.${report.overallStatus}`)}
          </span>
        ) : (
          <span className="pc-ai-compat__status" data-status="unknown">
            {t('ai_chat.compat.unchecked')}
          </span>
        )}
      </div>
      {checked && (
        <p className="pc-ai-compat__source">
          {complete ? t('ai_chat.compat.source') : t('ai_chat.compat.incompleteSource')}
        </p>
      )}
      {!complete && missingSlots.length > 0 && (
        <ul className="pc-ai-compat__items pc-ai-compat__missing">
          {missingSlots.map((slot) => (
            <li key={slot} data-status="unknown">
              <span className="pc-ai-compat__item-name">
                {t(`ai_chat.compat.missing.${slot}`, {
                  defaultValue: t('ai_chat.compat.missing.generic', { slot: slotLabel(slot) }),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {attention.length > 0 && (
        <ul className="pc-ai-compat__items">
          {attention.slice(0, 5).map((item, index) => (
            <li key={`${item.code ?? item.status}-${item.productId ?? index}`} data-status={item.status}>
              <span className="pc-ai-compat__item-name">{itemLabel(item)}</span>
              <span className="pc-ai-compat__item-state">{itemDetail(item)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const slotLabels: Record<string, true> = {
  cpu: true,
  mobo: true,
  gpu: true,
  ram: true,
  storage: true,
  psu: true,
  case: true,
  cooling: true,
}
