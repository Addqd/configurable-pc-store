import constructorFallback from '../assets/home/constructor.png'

/** Approved fallback cover for customer builds without a usable case photo. */
export const BUILD_COVER_FALLBACK = constructorFallback

const PLACEHOLDER_MARKERS = ['product-placeholder']

/**
 * Shared cover-selection rule for customer builds:
 * Priority 1 — the real case photograph URL supplied by the server;
 * Priority 2 — the approved `constructor.png` asset for a missing, empty,
 * placeholder or unusable URL. Ordinary catalog product images never pass
 * through this helper.
 */
export function buildCoverUrl(imageUrl?: string | null): string {
  if (typeof imageUrl !== 'string') return BUILD_COVER_FALLBACK
  const trimmed = imageUrl.trim()
  if (!trimmed) return BUILD_COVER_FALLBACK
  if (PLACEHOLDER_MARKERS.some((marker) => trimmed.includes(marker))) {
    return BUILD_COVER_FALLBACK
  }
  return trimmed
}

/** `onError` handler: a broken case photograph also falls back to constructor.png. */
export function applyBuildCoverFallback(img: HTMLImageElement): void {
  const fallback = new URL(BUILD_COVER_FALLBACK, window.location.href).href
  if (img.src !== fallback) img.src = BUILD_COVER_FALLBACK
}
