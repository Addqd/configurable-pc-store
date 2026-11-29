import { Skeleton } from '../ui/skeleton'
import { SkeletonRegion } from '../skeletons/SkeletonRegion'

/** One card placeholder with the exact geometry of `FavoriteProductCard`. */
function FavoriteCardSkeleton() {
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-surface">
      <Skeleton className="aspect-[4/3] w-full rounded-none" />
      <div className="flex flex-1 flex-col p-2.5">
        <Skeleton className="mb-0.5 h-4 w-1/3" />
        <div className="mb-1 min-h-[2.5rem] space-y-1">
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-4/5" />
        </div>
        <div className="mb-1 min-h-[2rem] space-y-1">
          <Skeleton className="h-2.5 w-3/4" />
          <Skeleton className="h-2.5 w-2/3" />
        </div>
        <Skeleton className="mt-auto h-5 w-16" />
        <Skeleton className="mt-1 mb-1.5 h-5 w-20" />
        <Skeleton className="h-8 w-full" />
      </div>
    </div>
  )
}

/**
 * Loading placeholder of the favorites grid: one full page of 49 cards in the same
 * tracks as the loaded grid, so the swap to real products causes no layout shift.
 */
export function FavoritesGridSkeleton({ count = 49 }: { count?: number }) {
  return (
    <SkeletonRegion
      className="flex flex-wrap justify-center gap-3"
      testId="favorites-grid-skeleton"
    >
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          className="w-[calc((100%-0.75rem)/2)] min-w-0 sm:w-[calc((100%-1.5rem)/3)] md:w-[calc((100%-2.25rem)/4)] lg:w-[calc((100%-3rem)/5)] xl:w-[calc((100%-4.5rem)/7)]"
        >
          <FavoriteCardSkeleton />
        </div>
      ))}
    </SkeletonRegion>
  )
}
