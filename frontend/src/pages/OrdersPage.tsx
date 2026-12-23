import { useTranslation } from 'react-i18next'
import { buildSlotLabel } from '../i18n/characteristics'
import { localeDate } from '../i18n/format'
import { useState } from 'react'
import { Link } from 'react-router'
import { StorefrontLayout } from '../components/layout/StorefrontLayout'
import { BackButton } from '../components/BackButton'
import { useAccountStore, selectActiveAccount, type Account } from '../stores/accountStore'
import type { Order, OrderItem, BuildComponent } from '../stores/cartStore'
import { useGetOrdersApiV1CartOrdersGet } from '../api/generated/client'
import type { OrderOut } from '../api/generated/model'
import { orderFromServer } from '../api/cartAdapter'
import { primaryQueryErrorStatus } from '../api/errorStatus'
import { ErrorPage } from '../components/error/ErrorPage'
import { useUIStore } from '../stores/uiStore'
import { formatPrice } from '../utils/formatPrice'
import placeholder from '../assets/placeholder.jpg'
import { BUILD_COVER_FALLBACK } from '../utils/buildCover'
import { FiChevronDown, FiChevronUp, FiBox, FiCheckCircle, FiShoppingCart } from 'react-icons/fi'
import { SkeletonText } from '../components/ui/skeleton'
import { OrdersSkeleton } from '../components/skeletons/StoreSkeletons'

interface OrdersQueryState {
  data: OrderOut[] | undefined
  isLoading: boolean
  isError: boolean
}

function SnapshotImage({ src, alt, className, fallback = placeholder }: { src?: string; alt: string; className: string; fallback?: string }) {
  return <img src={src || fallback} alt={alt} loading="lazy"
    // Only replaces the source once: a broken fallback never loops.
    onError={(event) => {
      const target = new URL(fallback, window.location.href).href
      if (event.currentTarget.src !== target) event.currentTarget.src = fallback
    }}
    className={className} />
}

function PurchasedBuild({ components }: { components: BuildComponent[] }) {
  const { t, i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? 'ru'
  return (
    <div className="mt-2 mb-3 rounded-xl border border-primary/20 bg-surface-2 p-3 sm:p-4">
      <div className="mb-3 text-sm font-bold text-text-primary">{t('orders.build_composition')}</div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1">
        {components.map((component, index) => (
          <div key={`${component.category}-${component.name}-${index}`}
            className="grid grid-cols-[36px_minmax(0,1fr)] sm:grid-cols-[40px_minmax(0,1fr)] items-center gap-3 py-2 border-b border-border last:border-b-0 min-w-0">
            <SnapshotImage src={component.image} alt="" className="w-9 h-9 sm:w-10 sm:h-10 object-contain rounded-md bg-surface" />
            <div className="min-w-0">
              <p className="text-xs text-text-muted">{buildSlotLabel(component.category, language)}</p>
              <p className="text-xs sm:text-sm text-text-primary break-words">{component.name}</p>
              {component.quantity > 1 && <p className="text-xs text-text-muted">{t('orders.quantity', { count: component.quantity })}</p>}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function PurchasedItem({ item }: { item: OrderItem }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(true)
  const isBuild = Array.isArray(item.components) && item.components.length > 0
  return (
    <div className="border-b border-border last:border-0">
      <div className="grid grid-cols-[72px_minmax(0,1fr)] sm:grid-cols-[100px_minmax(0,1fr)_auto] items-center gap-3 sm:gap-5 px-3 sm:px-5 py-3 min-w-0">
        <div className="w-[72px] h-[68px] sm:w-[100px] sm:h-[72px] overflow-hidden rounded-lg bg-surface-2">
          {/* Custom builds fall back to constructor.png; ordinary products keep placeholder.jpg. */}
          <SnapshotImage src={item.image} alt={item.name} className="w-full h-full object-contain" fallback={isBuild ? BUILD_COVER_FALLBACK : placeholder} />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-text-primary break-words">{item.name}</p>
          {isBuild && <span className="inline-flex rounded-md bg-primary/10 text-primary text-xs px-2 py-1 mt-2">{t('cart.custom_build')}</span>}
        </div>
        <div className="col-start-2 sm:col-start-auto flex items-center gap-3 sm:gap-6 justify-between sm:justify-end">
          <span className="text-sm text-text-muted whitespace-nowrap">{t('orders.quantity', { count: item.quantity })}</span>
          <strong className="text-base text-text-primary whitespace-nowrap">{formatPrice(item.total)}</strong>
          {isBuild && (
            <button type="button" onClick={() => setExpanded((value) => !value)}
              aria-expanded={expanded} aria-label={expanded ? t('orders.hide_build_composition') : t('orders.show_build_composition')}
              className="w-8 h-8 shrink-0 rounded-lg flex items-center justify-center border border-border bg-surface-2 text-primary hover:bg-surface-3">
              {expanded ? <FiChevronUp /> : <FiChevronDown />}
            </button>
          )}
        </div>
      </div>
      {isBuild && expanded && <div className="px-3 sm:px-5"><PurchasedBuild components={item.components!} /></div>}
    </div>
  )
}

function OrderCard({ order, isExpanded, onToggle }: { order: Order; isExpanded: boolean; onToggle: () => void }) {
  const { t } = useTranslation()
  return (
    <article className="rounded-xl border border-border bg-surface p-3 sm:p-4 shadow-[0_5px_24px_var(--color-shadow)]">
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5 mb-3">
        <div className="flex items-center gap-4 flex-1 min-w-0">
          <div className="flex shrink-0 items-center justify-center w-12 h-12 rounded-xl bg-primary/10 text-primary">
            <FiBox className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-text-primary">{t('orders.order', { id: String(order.id).padStart(6, '0') })}</h2>
            <p className="text-sm text-text-muted">{t('orders.date_items', { date: localeDate(order.timestamp), items: t('common.items', { count: order.itemCount }) })}</p>
          </div>
        </div>
        <div className="flex items-center flex-wrap gap-3 sm:gap-4 justify-between sm:justify-end">
          <strong className="text-xl text-text-primary whitespace-nowrap">{formatPrice(order.total)}</strong>
          <span className="inline-flex gap-2 items-center rounded-lg bg-emerald-500/10 px-3 py-2 text-sm text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
            <FiCheckCircle />{t('orders.status')}
          </span>
          <button type="button" onClick={onToggle}
            aria-expanded={isExpanded} aria-label={isExpanded ? t('orders.collapse') : t('orders.expand')}
            className="shrink-0 w-9 h-9 rounded-lg border border-border bg-surface-2 text-text-primary flex items-center justify-center hover:bg-surface-3">
            {isExpanded ? <FiChevronUp /> : <FiChevronDown />}
          </button>
        </div>
      </div>
      {isExpanded && (
        <div className="rounded-xl border border-border overflow-hidden">
          {order.items.map((item, index) => <PurchasedItem key={`${order.id}-${item.id}-${index}`} item={item} />)}
        </div>
      )}
    </article>
  )
}

function OrdersContent({ account, orders }: { account: Account | null; orders: OrdersQueryState }) {
  const { t } = useTranslation()
  const openAuthModal = useUIStore((state) => state.openAuthModal)
  const [expandedId, setExpandedId] = useState<number | null | undefined>(undefined)

  if (!account) {
    return (
      <div className="pt-24 px-4">
        <div className="mx-auto w-full max-w-[1120px]">
          <BackButton className="mb-5" />
          <div className="max-w-md mx-auto w-full h-fit rounded-2xl border border-border bg-surface p-8 text-center">
          <h1 className="text-2xl font-bold text-text-primary mb-2">{t('orders.title')}</h1>
          <p className="text-text-muted mb-6">{t('orders.login_desc')}</p>
          <button type="button" onClick={() => openAuthModal('login')}
            className="rounded-lg bg-primary text-white dark:text-[#08090C] px-6 py-2.5 text-sm font-semibold hover:bg-primary-hover">{t('orders.login_btn')}</button>
          </div>
        </div>
      </div>
    )
  }

  const accountOrders = (orders.data ?? []).map(orderFromServer)
    .sort((a, b) => b.timestamp - a.timestamp || b.id - a.id)
  const openOrder = expandedId === undefined ? accountOrders[0]?.id : expandedId

  return (
    <div className="pt-24 px-4 pb-12">
      <div className="max-w-[1120px] mx-auto">
        <BackButton className="mb-5" />
        <div className="flex flex-wrap items-center gap-4 mb-6">
          <h1 className="text-3xl font-bold text-text-primary">{t('orders.title')}</h1>
          <span className="rounded-lg bg-surface-3 px-3 py-1.5 text-sm text-text-muted">{orders.isLoading ? <SkeletonText className="h-[21px] w-24 align-middle" /> : t('orders.total', { count: accountOrders.length })}</span>
        </div>
        {orders.isLoading ? <OrdersSkeleton /> : orders.isError && !orders.data ? <p role="alert">{t('common.load_error')}</p> : accountOrders.length === 0 ? (
          <div className="rounded-xl border border-border bg-surface px-6 py-12 text-center">
            <FiShoppingCart className="w-14 h-14 text-text-muted mx-auto mb-4" />
            <h2 className="text-xl font-bold text-text-primary mb-2">{t('orders.empty_title')}</h2>
            <p className="text-text-muted mb-6">{t('orders.empty_desc')}</p>
            <Link to="/catalog" className="inline-flex rounded-lg bg-primary text-white dark:text-[#08090C] px-5 py-2.5 font-medium hover:bg-primary-hover">{t('orders.go_catalog')}</Link>
          </div>
        ) : (
          <div className="space-y-4">
            {accountOrders.map((order) => (
              <OrderCard
                key={order.id} order={order} isExpanded={openOrder === order.id}
                onToggle={() => setExpandedId(openOrder === order.id ? null : order.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function OrdersPage() {
  const account = useAccountStore(selectActiveAccount)
  const orders = useGetOrdersApiV1CartOrdersGet({ query: { enabled: !!account, retry: false } })
  // The orders list is the whole page: without it the fullscreen page replaces the
  // storefront chrome instead of sitting inside the Header and the Footer.
  const errorStatus = account ? primaryQueryErrorStatus(orders) : null
  if (errorStatus) return <ErrorPage status={errorStatus} />
  return <StorefrontLayout><OrdersContent account={account} orders={orders} /></StorefrontLayout>
}
