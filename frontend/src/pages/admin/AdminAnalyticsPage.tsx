import { useCallback } from 'react'
import { useSearchParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { FiBarChart2, FiPackage } from 'react-icons/fi'
import { AdminLayout } from '../../components/admin/AdminLayout'
import { AdminTabs, type AdminTab } from '../../components/admin/AdminTabs'
import { adminTabId, adminTabPanelId } from '../../components/admin/adminTabIds'
import { AnalyticsOverview } from '../../components/admin/AnalyticsOverview'
import { AnalyticsProducts } from '../../components/admin/AnalyticsProducts'
import { AnalyticsReportPanel } from '../../components/admin/AnalyticsReportPanel'
import { adminCard } from '../../components/admin/adminStyles'
import {
  readAnalyticsState, withAnalyticsParams, type AnalyticsPatch,
} from '../../admin/analyticsParams'

const TABS_ID = 'analytics-tabs'

/**
 * Analytics page whose whole selection lives in the address: the active view,
 * the product scope and the focused product, the metric, both comparison
 * periods, the granularity, the report and the product filters. Same-route
 * navigation, reload and browser back/forward therefore always leave the
 * controls, the query keys and the visible data in agreement.
 */
export function AdminAnalyticsPage() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const state = readAnalyticsState(searchParams)
  const view = state.view

  const patch = useCallback(
    (next: AnalyticsPatch) => {
      setSearchParams((current) => withAnalyticsParams(current, next))
    },
    [setSearchParams],
  )

  const tabs: readonly [AdminTab, AdminTab] = [
    { key: 'overview', label: t('admin.analytics.tab_overview'), icon: FiBarChart2, to: '' },
    { key: 'products', label: t('admin.analytics.tab_products'), icon: FiPackage, to: '' },
  ]

  // A product scope on the products tab opens the same product performance
  // projection the assistant used, so the numbers on screen are its numbers.
  const scopedReport = state.report === '' && view === 'products' && state.productIds.length > 0
  const reportState = state.report !== '' ? state : scopedReport ? { ...state, report: 'products' } : null

  return (
    <AdminLayout>
      <section className={`${adminCard} px-5 py-6 sm:px-8 sm:py-8`}>
        <h1 className="text-2xl font-semibold tracking-tight text-text-primary sm:text-3xl">
          {t('admin.analytics.title')}
        </h1>
        <p className="mt-1.5 text-sm text-text-secondary sm:text-base">{t('admin.analytics.subtitle')}</p>

        <div className="mt-6 border-b border-border">
          <AdminTabs
            tabs={tabs}
            activeKey={view}
            label={t('admin.analytics.title')}
            idPrefix={TABS_ID}
            onSelect={(tab) => patch({ view: tab.key === 'products' ? 'products' : undefined })}
          />
        </div>

        <div
          className="mt-6"
          id={adminTabPanelId(TABS_ID, view)}
          role="tabpanel"
          aria-labelledby={adminTabId(TABS_ID, view)}
        >
          <div className="space-y-6">
            {reportState && <AnalyticsReportPanel state={reportState} />}
            {view === 'overview' ? (
              <AnalyticsOverview state={state} onPatch={patch} />
            ) : (
              <AnalyticsProducts state={state} onPatch={patch} />
            )}
          </div>
        </div>
      </section>
    </AdminLayout>
  )
}
