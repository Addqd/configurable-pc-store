import { useState, type Ref } from 'react'
import { initials } from '../lib/initials'

/**
 * The three slots the signed-in user's avatar appears in. The scale, the circle and
 * the token colours are the review avatar's; only the box and its type size follow
 * the slot the avatar is rendered into.
 */
type AvatarSize = 'sm' | 'md' | 'lg'

const SIZE_CLASSES: Record<AvatarSize, string> = {
  /** Header profile control (32px). */
  sm: 'h-8 w-8 text-xs',
  /** Profile dropdown header (40px — the review avatar's own size). */
  md: 'h-10 w-10 text-sm',
  /** Profile page (144px). */
  lg: 'h-36 w-36 text-5xl',
}

interface UserAvatarProps {
  /** The user's name, the source of the initials. */
  name: string
  /** The uploaded photo URL; empty, missing or unusable means initials. */
  src?: string | null
  size?: AvatarSize
  /** The image's alternative text; empty for a decorative avatar. */
  alt?: string
  ref?: Ref<HTMLSpanElement>
}

/**
 * One avatar for the user: the uploaded photo when there is one, otherwise the same
 * circular initials avatar the product reviews render — `--color-primary-light`
 * background, `--color-primary` text, semibold, fully rounded. Both themes follow
 * from those tokens.
 *
 * The obsolete `assets/placeholder.jpg` product image is never a fallback: a missing
 * URL and a URL that fails to load both end in initials.
 */
export function UserAvatar({ name, src, size = 'md', alt = '', ref }: UserAvatarProps) {
  // Keyed by URL so a newly uploaded photo is attempted again instead of inheriting
  // the failure of the previous one.
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const photoSrc = src?.trim() ?? ''
  const showPhoto = photoSrc !== '' && failedSrc !== photoSrc
  return (
    <span
      ref={ref}
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary-light font-semibold text-primary ${SIZE_CLASSES[size]}`}
    >
      {showPhoto ? (
        <img
          src={photoSrc}
          alt={alt}
          onError={() => setFailedSrc(photoSrc)}
          className="h-full w-full bg-surface-3 object-cover"
        />
      ) : (
        <span aria-hidden="true">{initials(name)}</span>
      )}
    </span>
  )
}
