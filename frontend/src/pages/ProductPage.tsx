import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import { BackButton } from '../components/BackButton'
import { StorefrontLayout } from '../components/layout/StorefrontLayout'
import { ProductGallery } from '../components/ProductGallery'
import { ProductInfo } from '../components/ProductInfo'
import { ProductDescription } from '../components/ProductDescription'
import { ProductSpecs } from '../components/ProductSpecs'
import { ProductReviews, type ReviewSort } from '../components/ProductReviews'
import { SimilarProducts } from '../components/SimilarProducts'
import { useAccountStore, selectActiveAccount, currentSessionIdentity, isCurrentSession } from '../stores/accountStore'
import { notifications } from '../lib/notifications'
import { useUIStore } from '../stores/uiStore'
import { useServerCart } from '../api/useServerCart'
import { productFromDetail } from '../api/catalogAdapter'
import { orderFromServer } from '../api/cartAdapter'
import { useOrderConfirmation } from '../api/useOrderConfirmation'
import { OrderSuccessModal } from '../components/OrderSuccessModal'
import { useProductReviews } from '../api/useProductReviews'
import type { EnrichedProduct, Review } from '../data/productDetails'
import { ReviewOut, type ReviewOut as ReviewResponse } from '../api/generated/model'
import { z } from 'zod'
import { copyToClipboard } from '../utils/copyToClipboard'
import { buyNowKey, clearBuyNowKey } from '../api/buyNowKey'
import { ApiError } from '../api/transport'
import { errorPageStatus } from '../api/errorStatus'
import { ErrorPage } from '../components/error/ErrorPage'
import { ProductPageSkeleton } from '../components/skeletons/StoreSkeletons'
import { DeleteConfirmationModal } from '../components/admin/DeleteConfirmationModal'
import {
  invalidateFavorite, invalidateOrders, invalidateProductReviews, invalidateProfileStats,
  FAVORITE_KEY, MY_REVIEW_KEY,
} from '../api/queryInvalidation'
import {
  useGetProductApiV1ProductsSlugGet, getMyReviewApiV1ProductsProductIdReviewsMyGet, isFavoritedApiV1FavoritesProductIdIsFavoritedGet,
  addFavoriteApiV1FavoritesProductIdPost, removeFavoriteApiV1FavoritesProductIdDelete,
  createReviewApiV1ProductsProductIdReviewsPost, updateReviewApiV1ProductsProductIdReviewsPatch,
  deleteReviewApiV1ProductsProductIdReviewsDelete,
  buyNowApiV1CartBuyNowPost,
} from '../api/generated/client'

const asReview = (item: ReviewResponse): Review => ({
  id: item.id, author: item.reviewer_name, authorId: String(item.user_id),
  // `displayed_at` is the date the store publishes; the stored `created_at` is
  // only a fallback for reviews the API has not given a displayed date.
  date: item.displayed_at ?? item.created_at, rating: item.rating, text: item.body,
  storeReply: item.store_reply,
})

export function ProductPage() {
  const { slug = '' } = useParams()
  const { t } = useTranslation()
  const product = useGetProductApiV1ProductsSlugGet(slug, { query: { enabled: !!slug, retry: false } })
  // Every branch below is one storefront shell with exactly one expanding main
  // region: the shared skeleton renders its own container (not a `main`), so it is
  // wrapped here instead of nesting a second main element.
  if (product.isLoading) return <StorefrontLayout><ProductPageSkeleton /></StorefrontLayout>
  // The product detail is the whole page: without it there is nothing to render, so a
  // status from the approved list replaces the page instead of sitting between the
  // Header and the Footer. Retained data (a failing background refetch) keeps the page.
  const errorStatus = !product.data && product.isError ? errorPageStatus(product.error) : null
  if (errorStatus) return <ErrorPage status={errorStatus} />
  if (!product.data) return <StorefrontLayout mainClassName="pt-24 text-center"><div role="alert">{product.isError ? t('common.load_error') : t('product.not_found')}</div></StorefrontLayout>
  return <ProductContent key={slug} product={productFromDetail(product.data)} />
}

function ProductContent({ product }: { product: EnrichedProduct }) {
  const { t } = useTranslation()
  const account = useAccountStore(selectActiveAccount)
  const openAuth = useUIStore(state => state.openAuthModal)
  const client = useQueryClient()
  const cart = useServerCart()
  // The confirmed purchase of this page: separate from the request state below,
  // so a failed background refresh can neither hide nor repeat the confirmation.
  const confirmation = useOrderConfirmation()
  const buying = useRef(false)
  const [buyPending, setBuyPending] = useState(false)
  /**
   * The quantity the visitor asked for (#22).
   *
   * The detail refetches in the background, so the stock can shrink while the page
   * is open. The requested number is therefore stored as-is and the value that is
   * displayed, added to the cart and bought is derived from the live stock during
   * render — no effect writes state after a render, and a lowered stock shows its
   * new maximum immediately. Every user change is already bounded by the stock of
   * that moment (`ProductInfo.clampQuantity`), so the stored request stays a real
   * user choice.
   */
  const [requestedQuantity, setRequestedQuantity] = useState(1)
  const stockQuantity = product.stockQuantity
  const quantity = typeof stockQuantity === 'number' && stockQuantity > 0
    ? Math.min(requestedQuantity, stockQuantity)
    : requestedQuantity
  const [sort, setSort] = useState<ReviewSort>('newest')
  const [actionError, setActionError] = useState(false)
  // Reviews are paginated and sorted by the server; only the revealed slice is rendered.
  const reviews = useProductReviews(product.id, sort)
  const visibleReviews = reviews.reviews.slice(0, reviews.visibleCount).map(asReview)
  const ownQuery = useQuery({ queryKey: MY_REVIEW_KEY(product.id), enabled: !!account, retry: false,
    queryFn: async ({ signal }) => ReviewOut.nullable().parse(await getMyReviewApiV1ProductsProductIdReviewsMyGet(product.id, { signal })) })
  const favorite = useQuery({ queryKey: FAVORITE_KEY(product.id), enabled: !!account, retry: false,
    queryFn: async ({ signal }) => z.object({ is_favorited: z.boolean() }).parse(await isFavoritedApiV1FavoritesProductIdIsFavoritedGet(product.id, { signal })) })
  /**
   * Replaces the former cache-wide refetch: a review changes the review lists, the
   * own review, the public rating and the profile counter — and nothing else (#20).
   */
  const refresh = () => invalidateProductReviews(client, product.id)
  /** The favourite views only: a favourite never touches reviews or the cart. */
  const refreshFavorite = () => invalidateFavorite(client, product.id)
  const reviewMutation = useMutation({ mutationFn: (review: { rating: number; text: string }) => ownQuery.data
    ? updateReviewApiV1ProductsProductIdReviewsPatch(product.id, { rating: review.rating, body: review.text })
    : createReviewApiV1ProductsProductIdReviewsPost(product.id, { rating: review.rating, body: review.text }),
  // Whether this submission creates or edits the own review is decided when the
  // operation starts, not when it settles. The same moment captures the session
  // the confirmation belongs to.
  onMutate: () => ({ session: currentSessionIdentity(), editing: !!ownQuery.data }),
  onSuccess: async (_data, _variables, context) => {
    if (!context?.session) return
    // A submitted customer review may still require moderation, so the message
    // only confirms the submission, never a publication. It precedes the refresh
    // because it reports the confirmed mutation, not the following refetch.
    notifications.success(context.editing ? 'notifications.review.updated' : 'notifications.review.created', { session: context.session })
    // The original completion contract: the mutation stays pending until the
    // affected queries have been refreshed.
    await refresh()
  },
  onError: (_error, _variables, context) => {
    if (!context?.session) return
    notifications.error(context.editing ? 'notifications.review.update_failed' : 'notifications.review.create_failed', { session: context.session })
  } })
  const deleteReview = useMutation({ mutationFn: () => deleteReviewApiV1ProductsProductIdReviewsDelete(product.id),
    onMutate: () => ({ session: currentSessionIdentity() }),
    onSuccess: async (_data, _variables, context) => {
      if (!context?.session) return
      notifications.success('notifications.review.deleted', { session: context.session })
      await refresh()
    },
    onError: (_error, _variables, context) => {
      if (!context?.session) return
      notifications.error('notifications.review.delete_failed', { session: context.session })
    } })
  /**
   * Confirmation state of deleting the caller's own review (#11).
   *
   * It lives here, next to the single DELETE mutation, so the review list only
   * reports the intent and the page owns exactly one dialog.
   */
  const [deleteReviewOpen, setDeleteReviewOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  /** Synchronous guard: two confirms in one tick must send one DELETE. */
  const deleteGuardRef = useRef(false)
  const isFavorite = favorite.data?.is_favorited === true
  /**
   * Confirms and performs the single DELETE of the caller's own review (#11).
   *
   * A second click in the same tick is rejected synchronously; a failure keeps the
   * dialog open with the error so the action can be retried, and nothing is removed
   * optimistically from the cached review list.
   */
  const confirmDeleteReview = async () => {
    if (deleteGuardRef.current) return
    const session = currentSessionIdentity()
    deleteGuardRef.current = true
    setDeleteError(null)
    try {
      await deleteReview.mutateAsync()
      if (isCurrentSession(session)) setDeleteReviewOpen(false)
    } catch {
      // The mutation callback already reported the failure; the dialog shows it too.
      if (isCurrentSession(session)) setDeleteError(t('reviews.delete_failed'))
    } finally {
      deleteGuardRef.current = false
    }
  }
  const favoriteMutation = useMutation({ mutationFn: async (addToFavorites: boolean) => {
    if (addToFavorites) await addFavoriteApiV1FavoritesProductIdPost(product.id)
    else await removeFavoriteApiV1FavoritesProductIdDelete(product.id)
  }, onMutate: (addToFavorites: boolean) => ({ session: currentSessionIdentity(), addToFavorites }),
  onSuccess: async (_data, _variables, context) => {
    if (!context?.session) return
    notifications.success(context.addToFavorites ? 'notifications.favorites.added' : 'notifications.favorites.removed', { session: context.session })
    // The favorite toggle stays pending (and disabled) until the refetched state
    // is on screen, so it can never be clicked while still showing the old one.
    await refreshFavorite()
  },
  onError: (_error, _variables, context) => {
    if (!context?.session) return
    notifications.error(context.addToFavorites ? 'notifications.favorites.add_failed' : 'notifications.favorites.remove_failed', { session: context.session })
  } })
  const current = { ...product, rating: reviews.loaded ? reviews.averageRating : product.rating, reviewCount: reviews.loaded ? reviews.total : product.reviewCount }
  const requireAccount = () => { if (account) return true; openAuth('login'); return false }
  const buy = async (count: number) => {
    if (buying.current || !requireAccount() || !account) return
    const accountId = account.id
    // The session that owns this purchase is captured before the first await, so
    // a slow answer can never be confirmed to another session.
    const session = currentSessionIdentity()
    const idempotencyKey = buyNowKey(accountId, product.id, count)
    buying.current = true
    setBuyPending(true)
    setActionError(false)
    // A new purchase replaces the previous confirmation instead of stacking a second one.
    confirmation.close()
    try {
      // The confirmation is the order the server actually created, never a locally
      // calculated total or a locally counted quantity.
      const response = await buyNowApiV1CartBuyNowPost({ product_id: product.id, quantity: count, idempotency_key: idempotencyKey })
      clearBuyNowKey(accountId, product.id, count)
      if (isCurrentSession(session)) {
        confirmation.confirm(orderFromServer(response.order), session)
        // A confirmed purchase changes the private order history and the purchase
        // gate of the review form — not the catalog (#20).
        void Promise.all([invalidateOrders(client), invalidateProfileStats(client)])
      }
    } catch (error) {
      if (isCurrentSession(session) && error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) clearBuyNowKey(accountId, product.id, count)
      if (isCurrentSession(session)) setActionError(true)
    }
    finally { buying.current = false; setBuyPending(false) }
  }
  const share = async () => {
    // The real result of the clipboard helper decides the message: a failed copy
    // is never reported as a success. Clipboard feedback carries no private data,
    // so it is intentionally public.
    const copied = await copyToClipboard(`${window.location.origin}/products/${product.slug}`)
    if (copied) notifications.info('notifications.clipboard.link_copied', { session: null })
    else notifications.error('notifications.clipboard.link_copy_failed', { session: null })
  }

  // `w-full` keeps the previous content width now that main is a flex item.
  return <>
  <StorefrontLayout
    mainClassName="mx-auto w-full max-w-[1320px] px-4 pb-8 pt-24"
  >
      <BackButton className="mb-5" />
      {(actionError || favorite.isError || ownQuery.isError) && <p role="alert" className="text-sm text-red-500">{t('common.load_error')}</p>}
      <div className="grid grid-cols-1 gap-6 rounded-2xl border border-border bg-surface p-4 sm:p-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]">
        <div className="min-w-0 lg:pr-4"><ProductGallery product={current} /></div>
        <ProductInfo product={current} quantity={quantity} isFavorite={isFavorite} buyPending={buyPending} favoriteDisabled={!!account && (!favorite.isSuccess || favoriteMutation.isPending)} onQuantityChange={setRequestedQuantity}
          onAddToCart={count => cart.addProduct(product.id, count)} onBuyNow={buy}
          onToggleFavorite={() => { if (requireAccount()) favoriteMutation.mutate(!isFavorite) }} onShare={share} />
      </div>
      <div className="mt-6"><ProductDescription product={current} /></div>
      <div className="mt-6"><ProductSpecs product={current} /></div>
      <div className="mt-6"><ProductReviews reviews={visibleReviews} rating={current.rating} reviewCount={current.reviewCount}
        loading={reviews.loading}
        error={reviews.error}
        onRetry={reviews.retry}
        hasMore={reviews.hasMore}
        onShowMore={() => void reviews.showMore()}
        loadingMore={reviews.loadingMore}
        moreError={reviews.moreError}
        sort={sort} onSortChange={setSort} ownReview={ownQuery.data ? asReview(ownQuery.data) : null} accountName={account?.displayName} reviewDisabled={!!account && (!ownQuery.isSuccess || reviewMutation.isPending)}
        onDeleteReview={() => { setDeleteError(null); setDeleteReviewOpen(true) }}
        onAddReview={async review => { if (!requireAccount()) throw new Error('Authentication required'); await reviewMutation.mutateAsync(review) }} /></div>
      <div className="mb-8 mt-6"><SimilarProducts productId={product.id} /></div>
  </StorefrontLayout>
  <OrderSuccessModal order={confirmation.order} revoked={confirmation.revoked} onClose={confirmation.dismissAndReload} />
  <DeleteConfirmationModal
    open={deleteReviewOpen}
    title={t('reviews.delete_title')}
    description={t('reviews.delete_desc')}
    warning={t('reviews.delete_warning')}
    confirmLabel={t('reviews.delete_confirm')}
    pending={deleteReview.isPending}
    error={deleteError}
    onCancel={() => { if (!deleteReview.isPending) { setDeleteReviewOpen(false); setDeleteError(null) } }}
    onConfirm={() => void confirmDeleteReview()}
  />
  </>
}
