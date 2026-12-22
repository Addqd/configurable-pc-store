import { useTranslation } from 'react-i18next'
import { useGetAdminReportApiV1AdminStatsReportGet } from '../../api/generated/client'
import { adminErrorText, formatMoney, formatNumber, formatRating, periodRangeLabel } from '../../admin/params'
import { reportMetric, reportSections, type AnalyticsUrlState } from '../../admin/analyticsParams'
import { AdminError } from '../../components/admin/AdminFeedback'
import { AdminTableSkeleton } from '../../components/skeletons/AdminSkeletons'
import { adminCard } from '../../components/admin/adminStyles'

type ReportData = Record<string, unknown>

function scalar(value: unknown): string | null {
  if (value === null || value === undefined || typeof value === 'object') return null
  if (typeof value === 'boolean') return value ? '✓' : '—'
  return String(value)
}

function money(value: unknown): string | null {
  const number = Number(value)
  return Number.isFinite(number) ? formatMoney(number) : scalar(value)
}

/**
 * The composed report projection (`/api/v1/admin/stats/report`).
 *
 * A report destination of the administrative assistant opens the same
 * calculation the assistant used: the exact periods, filters, metric and
 * sections travel in the address, so a reload or a shared link reproduces the
 * numbers instead of a default range.
 */
export function AnalyticsReportPanel({ state }: { state: AnalyticsUrlState }) {
  const { t } = useTranslation()
  const sections = reportSections(state)
  const report = useGetAdminReportApiV1AdminStatsReportGet(
    {
      section: sections,
      date_from: state.dateFrom || undefined,
      date_to: state.dateTo || undefined,
      base_from: state.baseFrom || undefined,
      base_to: state.baseTo || undefined,
      category: state.category || undefined,
      manufacturer: state.manufacturer || undefined,
      product_ids: state.productIds.length > 0 ? state.productIds : undefined,
      threshold: state.threshold || undefined,
      metric: reportMetric(state),
    },
    { query: { enabled: state.report !== '', retry: false } },
  )

  if (state.report === '') return null
  if (report.isError) {
    return <AdminError message={adminErrorText(report.error)} onRetry={() => void report.refetch()} />
  }
  if (report.isLoading || !report.data) return <AdminTableSkeleton columns={[]} rows={4} />

  const data = report.data
  const reportSectionsList = data.sections ?? []
  const periodLabel = periodRangeLabel(data.date_from, data.date_to)
  const baseLabel = periodRangeLabel(data.base_from, data.base_to)

  return (
    <section className={`${adminCard} p-5 sm:p-6`} data-testid="analytics-report">
      <h3 className="text-lg font-semibold text-text-primary">
        {t(`admin.analytics.report_${state.report}`, { defaultValue: t('admin.analytics.report_title') })}
      </h3>
      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        <div className="flex gap-2">
          <dt className="text-text-secondary">{t('admin.analytics.report_period')}</dt>
          <dd className="font-medium text-text-primary" data-testid="analytics-report-period">
            {periodLabel || '—'}
          </dd>
        </div>
        {baseLabel && (
          <div className="flex gap-2">
            <dt className="text-text-secondary">{t('admin.analytics.report_base_period')}</dt>
            <dd className="font-medium text-text-primary" data-testid="analytics-report-base">
              {baseLabel}
            </dd>
          </div>
        )}
      </dl>

      <div className="mt-4 space-y-4">
        {reportSectionsList.map((section) => (
          <article
            key={section.section}
            className="rounded-xl border border-border bg-surface-2 p-4"
            data-testid={`analytics-report-section-${section.section}`}
          >
            <h4 className="text-sm font-semibold text-text-primary">
              {t(`admin.analytics.report_section_${section.section}`, { defaultValue: section.section })}
            </h4>
            {section.status !== 'ok' ? (
              <p className="mt-1 text-sm text-danger" role="status">
                {t('admin.analytics.report_unavailable')}
                {section.reason ? ` (${section.reason})` : ''}
              </p>
            ) : (
              <ReportSectionBody section={section.section} data={section.data as ReportData} />
            )}
          </article>
        ))}
      </div>
    </section>
  )
}

function ReportSectionBody({
  section,
  data: payload,
}: {
  section: string
  data: ReportData
}) {
  const { t } = useTranslation()
  if (section === 'sales_overview' || section === 'overview' || section === 'sales') {
    return (
      <dl className="mt-2 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Stat label={t('admin.analytics.kpi_units')} value={formatNumber(Number(payload.sold_units ?? 0))} />
        <Stat label={t('admin.analytics.kpi_orders')} value={formatNumber(Number(payload.completed_orders ?? 0))} />
        <Stat label={t('admin.analytics.kpi_revenue')} value={money(payload.revenue) ?? '—'} />
        <Stat
          label={t('admin.analytics.kpi_rating')}
          value={
            Number(payload.review_count ?? 0) > 0
              ? formatRating(Number(payload.average_rating ?? 0))
              : '—'
          }
        />
      </dl>
    )
  }
  if (section === 'period_comparison' || section === 'comparison' || section === 'periods') {
    return (
      <dl className="mt-2 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Stat label={t('admin.analytics.report_base_value')} value={money(payload.baseline_value) ?? '—'} />
        <Stat label={t('admin.analytics.report_current_value')} value={money(payload.current_value) ?? '—'} />
        <Stat label={t('admin.analytics.report_change')} value={money(payload.absolute_change) ?? '—'} />
        <Stat
          label={t('admin.analytics.report_percent')}
          value={
            payload.percent_change === null || payload.percent_change === undefined
              ? '—'
              : `${String(payload.percent_change)} %`
          }
        />
      </dl>
    )
  }
  const entries = Object.entries(payload).filter(([, value]) => scalar(value) !== null)
  if (entries.length === 0) {
    return <p className="mt-1 text-sm text-text-secondary">{t('admin.analytics.report_empty')}</p>
  }
  return (
    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
      {entries.map(([key, value]) => (
        <div key={key} className="flex justify-between gap-2">
          <dt className="text-text-secondary">{key}</dt>
          <dd className="font-medium text-text-primary">{scalar(value)}</dd>
        </div>
      ))}
    </dl>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-text-secondary">{label}</dt>
      <dd className="mt-0.5 text-base font-semibold text-text-primary" data-testid="analytics-report-value">
        {value}
      </dd>
    </div>
  )
}
