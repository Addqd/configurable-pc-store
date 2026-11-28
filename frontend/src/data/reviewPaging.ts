/**
 * Review list paging contract.
 *
 * The public review endpoint is requested with a fixed page size: the first page
 * is exactly what the section shows, and the «show more» control reveals whole
 * pages at once, so the list never grows by an odd half batch.
 */
export const REVIEW_PAGE_SIZE = 5

/** Reviews visible before the first «show more» click. */
export const INITIAL_VISIBLE_REVIEWS = REVIEW_PAGE_SIZE

/** Reviews revealed by one «show more» click. */
export const REVIEW_BATCH = 10

/** Pages requested by one click; `page_size` never changes mid-pagination. */
export const REVIEW_PAGES_PER_CLICK = REVIEW_BATCH / REVIEW_PAGE_SIZE
