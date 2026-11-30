import { Skeleton } from '../ui/skeleton'
import { SkeletonRegion } from '../skeletons/SkeletonRegion'

/**
 * Initial loading state of `/account/reviews`.
 *
 * Page-specific on purpose: the card geometry here (product column + review column)
 * differs from every shared skeleton, and the shared storefront skeletons must not be
 * changed for a single new page. Each placeholder mirrors one element of the real
 * card, so the list does not jump when the data arrives.
 */
export function MyReviewsSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <SkeletonRegion className="space-y-3" testId="my-reviews-skeleton">
      {Array.from({ length: cards }, (_, index) => (
        <div
          key={index}
          className="pc-my-review-skeleton-card grid grid-cols-[minmax(0,33%)_minmax(0,1fr)] items-start gap-6 rounded-2xl border border-border bg-surface p-4"
        >
          <div className="flex items-center gap-4">
            <Skeleton className="h-[96px] w-[124px] shrink-0 rounded-xl" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="mt-1 h-5 w-24" />
              <Skeleton className="mt-1 h-4 w-20" />
            </div>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-3">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-20" />
            </div>
            <div className="mt-3 space-y-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-11/12" />
            </div>
            <div className="mt-3 flex gap-2.5 rounded-xl bg-surface-3 px-3 py-2.5">
              <Skeleton className="h-[18px] w-[18px] shrink-0 rounded-sm" />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-4 w-full" />
              </div>
            </div>
          </div>
        </div>
      ))}
    </SkeletonRegion>
  )
}
