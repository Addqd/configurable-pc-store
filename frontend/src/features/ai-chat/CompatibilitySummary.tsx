import { useTranslation } from 'react-i18next'
import type { CompatibilityReportModel } from './types'

export function CompatibilitySummary({ report }: { report: CompatibilityReportModel }) {
  const { t } = useTranslation()
  const attention = report.items.filter((item) => item.status !== 'compatible')
  return (
    <section className="pc-ai-compat" data-status={report.overallStatus}>
      <div className="pc-ai-compat__head">
        <span className="pc-ai-compat__label">{t('ai_chat.compat.title')}</span>
        <span className="pc-ai-compat__status" data-status={report.overallStatus}>
          {t(`ai_chat.compat.status.${report.overallStatus}`)}
        </span>
      </div>
      <p className="pc-ai-compat__source">{t('ai_chat.compat.source')}</p>
      {attention.length > 0 && (
        <ul className="pc-ai-compat__items">
          {attention.slice(0, 5).map((item, index) => (
            <li key={`${item.check}-${item.productId ?? index}`} data-status={item.status}>
              <span className="pc-ai-compat__item-name">
                {item.productName ?? item.slot ?? item.check}
              </span>
              <span className="pc-ai-compat__item-state">
                {t(`ai_chat.compat.status.${item.status}`)}
                {item.message ? ` — ${item.message}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
