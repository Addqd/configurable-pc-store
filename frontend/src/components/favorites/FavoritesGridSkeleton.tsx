import { Skeleton } from '../ui/skeleton'
import { SkeletonRegion } from '../skeletons/SkeletonRegion'
import { CATALOG_CARD_XL } from '../catalogCardGeometry'
import { PAGE_SIZE } from '../../data/catalogModel'

/** One card placeholder with the exact geometry of `FavoriteProductCard`. */
function FavoriteCardSkeleton() {
  return (
    <div className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-surface">
      {/* Neutral media placeholder: the same 4:3 slot every loaded card reserves,
          including the 3:2 frame a prebuilt card renders inside it. */}
      <Skeleton className="aspect-[4/3] w-full rounded-none" />
      <div className={`flex flex-1 flex-col p-2.5 ${CATALOG_CARD_XL.padding}`}>
        <Skeleton className={`mb-0.5 h-4 w-1/3 ${CATALOG_CARD_XL.category}`} />
        <div className={`flex min-h-[6.25rem] flex-1 flex-col justify-between ${CATALOG_CARD_XL.reservedBlock}`}>
          <div className="mb-1 space-y-1 xl:mb-[4.71px] xl:space-y-[4.71px]">
            <Skeleton className="h-3 w-full xl:h-[14.14px]" />
            <Skeleton className="h-3 w-4/5 xl:h-[14.14px]" />
          </div>
          <div className={`mb-1 min-h-[2rem] space-y-1 xl:space-y-[4.71px] ${CATALOG_CARD_XL.characteristics}`}>
            <Skeleton className="h-2.5 w-3/4 xl:h-[12.96px]" />
            <Skeleton className="h-2.5 w-2/3 xl:h-[12.96px]" />
          </div>
          <Skeleton className={`h-4 w-16 ${CATALOG_CARD_XL.rating}`} />
        </div>
        <Skeleton className={`mt-1 mb-1.5 h-5 w-20 ${CATALOG_CARD_XL.price}`} />
        <Skeleton className={`h-8 w-full ${CATALOG_CARD_XL.cartButton}`} />
      </div>
    </div>
  )
}

/**
 * Loading placeholder of the favorites grid: one full page of `PAGE_SIZE` cards in
 * the same six-column `xl` tracks as the loaded grid, so the swap to real products
 * causes no layout shift and cannot drift from the catalog page.
 */
export function FavoritesGridSkeleton({ count = PAGE_SIZE }: { count?: number }) {
  return (
    <SkeletonRegion
      className="flex flex-wrap justify-center gap-3"
      testId="favorites-grid-skeleton"
    >
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          className="w-[calc((100%-0.75rem)/2)] min-w-0 sm:w-[calc((100%-1.5rem)/3)] md:w-[calc((100%-2.25rem)/4)] lg:w-[calc((100%-3rem)/5)] xl:w-[calc((100%-3.75rem)/6)]"
        >
          <FavoriteCardSkeleton />
        </div>
      ))}
    </SkeletonRegion>
  )
}
