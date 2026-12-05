import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import placeholder from '../assets/placeholder.jpg'
import type { EnrichedProduct } from '../data/productDetails'
import { Skeleton, SkeletonText } from './ui/skeleton'
import { useImageLoadState } from './ui/useImageLoadState'

interface ProductGalleryProps {
  product: EnrichedProduct
}

/** Exactly how much the main picture grows while the pointer is over it. */
const ZOOM_SCALE = 1.7

/** Resting origin: every exit and every picture change returns to the centre. */
const ZOOM_ORIGIN_REST = '50% 50%'

/**
 * One gallery picture with its loading placeholder.
 *
 * The box is sized by the `<img>` exactly as before (`aspect-square` for the main
 * picture, the thumbnail box for the miniatures), and the placeholder covers it
 * absolutely, so nothing shifts when the picture paints. A failed request ends the
 * placeholder and falls back to the existing placeholder image.
 *
 * `imageRef` and `onSettled` exist for the pointer zoom of the main picture: the
 * loading hook keeps its own callback ref (cache detection still runs) and the
 * caller only receives the same node in addition, plus a reset whenever the
 * picture settles into `loaded` or `error`.
 */
function GalleryImage({ url, alt, className, imageRef, onSettled }: {
  url: string
  alt: string
  className: string
  imageRef?: RefObject<HTMLImageElement | null>
  onSettled?: () => void
}) {
  const { state, imgRef, onLoad, onError } = useImageLoadState()
  // Compose: the hook's ref must stay attached, so it is called first and never
  // replaced; the caller's ref is a plain object write next to it.
  const setRef = useCallback((node: HTMLImageElement | null) => {
    imgRef(node)
    if (imageRef) imageRef.current = node
  }, [imgRef, imageRef])
  return <>
    {state === 'loading' && <Skeleton className="absolute inset-0 rounded-none" />}
    <img
      ref={setRef}
      src={url}
      alt={alt}
      className={className}
      onLoad={() => { onLoad(); onSettled?.() }}
      onError={(event) => {
        onError()
        if (!event.currentTarget.src.endsWith(placeholder)) event.currentTarget.src = placeholder
        onSettled?.()
      }}
    />
  </>
}

export function ProductGallery({ product }: ProductGalleryProps) {
  const { t } = useTranslation()
  const [active, setActive] = useState(0)
  // Server order is already sorted by sort_order; the first image is the cover.
  const images = product.gallery.length > 0 ? product.gallery : [{ url: placeholder }]
  const current = images[active] ?? images[0]
  // The zoom target. The picture is the only node that ever gets scaled; the
  // viewport that clips it stays untransformed, which is also the node the
  // pointer coordinates are measured against.
  const mainImageRef = useRef<HTMLImageElement | null>(null)
  // Hover zoom is a fine-pointer affordance only; `matchMedia` is the single
  // source that decides it, so a touch or coarse pointer never scales the picture.
  const [canZoom, setCanZoom] = useState(false)

  const resetZoom = useCallback(() => {
    const image = mainImageRef.current
    if (!image) return
    image.style.transform = 'scale(1)'
    image.style.transformOrigin = ZOOM_ORIGIN_REST
  }, [])

  useEffect(() => {
    // Not every environment can answer the query (jsdom has no `matchMedia`);
    // without an answer the picture simply stays unscaled.
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(hover: hover) and (pointer: fine)')
    const sync = () => {
      setCanZoom(query.matches)
      // Losing the capability removes the handlers, so an already enlarged picture
      // would stay enlarged with no pointer left to shrink it again. Reset it in
      // the same turn the capability is lost.
      if (!query.matches) resetZoom()
    }
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [resetZoom])

  // Direct style writes: a pointer move must not schedule a React render. The
  // origin is taken from the untransformed viewport (`currentTarget`), never from
  // the scaled picture, and is clamped so an edge-of-box pointer cannot push the
  // origin outside the image.
  //
  // Touch input never hovers: on a hybrid device that also has a mouse, a finger
  // dragging across the picture must not leave it enlarged. Only an explicit
  // `touch` pointer type is rejected; a mouse, a hovering pen and synthetic
  // events without a type all keep tracking.
  const trackPointer = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const image = mainImageRef.current
    if (!image) return
    if (event.pointerType === 'touch') return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const x = Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100))
    const y = Math.min(100, Math.max(0, ((event.clientY - rect.top) / rect.height) * 100))
    image.style.transformOrigin = `${x}% ${y}%`
    image.style.transform = `scale(${ZOOM_SCALE})`
  }, [])

  // A different picture is a different surface: the previous zoom never carries
  // over to it. Before paint, so the new picture is never shown pre-scaled.
  useLayoutEffect(() => {
    resetZoom()
  }, [active, current.url, resetZoom])

  // Unmounting must not leave a scaled node behind for the next mount to inherit.
  useEffect(() => resetZoom, [resetZoom])

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
      <div
        className="relative min-w-0 flex-1 overflow-hidden rounded-2xl border border-border bg-surface"
        onPointerEnter={canZoom ? trackPointer : undefined}
        onPointerMove={canZoom ? trackPointer : undefined}
        onPointerLeave={canZoom ? resetZoom : undefined}
        // A cancelled interaction (a system gesture, a lost device, a scroll taking
        // over) has no leave event; without this the picture would stay enlarged.
        onPointerCancel={canZoom ? resetZoom : undefined}
      >
        <GalleryImage
          key={current.url}
          url={current.url}
          alt={current.alt?.trim() || product.name}
          className="aspect-square w-full object-contain transition-transform duration-[170ms] ease-out motion-reduce:transition-none"
          imageRef={mainImageRef}
          onSettled={resetZoom}
        />
      </div>
      <div className="flex shrink-0 flex-row gap-2 sm:flex-col">
        {images.map((image, index) => (
          <button
            key={`${product.slug}-thumb-${index}`}
            type="button"
            onClick={() => setActive(index)}
            aria-label={t('product.image_show', { index: index + 1, total: images.length })}
            aria-pressed={active === index}
            className={`h-16 w-16 shrink-0 overflow-hidden rounded-lg border bg-surface p-1 transition-colors sm:h-20 sm:w-20 ${index === active ? 'border-primary' : 'border-border hover:border-border-hover'}`}
          >
            <span className="relative block h-full w-full">
              <ThumbnailImage key={image.url} url={image.url} />
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

function ThumbnailImage({ url }: { url: string }) {
  const { state, imgRef, onLoad, onError } = useImageLoadState()
  return <>
    {state === 'loading' && <SkeletonText className="absolute inset-0 rounded-none" />}
    <img
      ref={imgRef}
      src={url}
      alt=""
      className="h-full w-full object-contain"
      onLoad={onLoad}
      onError={(event) => {
        onError()
        if (!event.currentTarget.src.endsWith(placeholder)) event.currentTarget.src = placeholder
      }}
    />
  </>
}
