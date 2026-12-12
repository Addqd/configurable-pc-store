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

/**
 * The avatar slot while the session is still unresolved.
 *
 * It keeps the circle's box and radius but shows no identity at all: no photo, no
 * initials and, above all, no guest silhouette — a visitor whose session is being
 * restored is not a confirmed guest, and rendering the guest icon would flash it at
 * a signed-in user on every reload. The background is a plain surface token, so the
 * placeholder reads as "nothing known yet" rather than as an empty account.
 */
export function AvatarPlaceholder({ size = 'md' }: { size?: AvatarSize }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 overflow-hidden rounded-full bg-surface-3 ${SIZE_CLASSES[size]}`}
    />
  )
}

interface UserAvatarProps {
  /** The user's name, the source of the initials. */
  name: string
  /** The uploaded photo URL; empty, missing or unusable means initials. */
  src?: string | null
  size?: AvatarSize
  /** The image's alternative text; empty for a decorative avatar. */
  alt?: string
  /**
   * Renders the guest silhouette instead of initials or a photo.
   *
   * Set only where the application knows that nobody is signed in: an empty name is
   * not proof of a guest, because a real account may have an incomplete profile.
   */
  guest?: boolean
  ref?: Ref<HTMLSpanElement>
}

/**
 * The filled person silhouette of the guest avatar.
 *
 * It fills the whole circular avatar box instead of sitting inside it as a small
 * icon: a filled head and a broad, rounded torso that is clipped by the avatar's own
 * `rounded-full overflow-hidden`. Geometry is drawn in a 100 x 100 box, and
 * `currentColor` lets the existing `text-primary` token colour it in both themes.
 * Decorative only — the profile button already carries the accessible label.
 */
function GuestAvatarSilhouette() {
  return (
    <svg
      viewBox="0 0 100 100"
      width="100%"
      height="100%"
      aria-hidden="true"
      focusable="false"
      className="block h-full w-full"
    >
      <circle cx="50" cy="40" r="18" fill="currentColor" />
      <path
        d="M 0 87 C 10 75, 19 70, 28 70 C 42 78, 58 78, 72 70 C 81 70, 90 75, 100 87 L 100 110 L 0 110 Z"
        fill="currentColor"
      />
    </svg>
  )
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
export function UserAvatar({ name, src, size = 'md', alt = '', guest = false, ref }: UserAvatarProps) {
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
      {guest ? (
        <GuestAvatarSilhouette />
      ) : showPhoto ? (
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
