import type { ReactNode } from 'react'

/**
 * The one approved scrollbar appearance of the store (the catalog filter list in
 * `BuilderProductSelector.tsx`): an 8px (`w-2`) track in `bg-surface-2` with a
 * rounded `bg-border-hover` thumb.
 *
 * It is exported as a class string so an element that already owns its scrolling
 * (the catalog filters) can adopt exactly the same appearance without being
 * wrapped in an extra container.
 */
export const customScrollbarClass =
  '[&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border-hover [&::-webkit-scrollbar-track]:bg-surface-2'

export interface CustomScrollAreaProps {
  /** Any content. The container knows nothing about what it scrolls. */
  children: ReactNode
  /**
   * The height after which the content starts to scroll. Omit it for a flexible
   * box that only takes the space it is given (`min-h-0` + `flex-1` in the parent).
   */
  maxHeight?: number | string
  className?: string
  id?: string
  role?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  tabIndex?: number
}

/**
 * A content-independent scroll container with the approved scrollbar.
 *
 * `overflow-y-auto` is deliberate: a list that fits its height must not show a
 * scrollbar at all, while an overflowing list shows exactly the approved one.
 * The scrollbar itself is the browser's, so wheel, trackpad, keyboard and touch
 * scrolling, scroll position synchronisation and content-size changes keep
 * working natively. Nothing here is specific to dropdowns — pass any children.
 */
export function CustomScrollArea({
  children,
  maxHeight,
  className = '',
  id,
  role,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  tabIndex,
}: CustomScrollAreaProps) {
  return (
    <div
      id={id}
      role={role}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      tabIndex={tabIndex}
      style={maxHeight === undefined ? undefined : { maxHeight }}
      className={`min-h-0 overflow-y-auto overscroll-contain ${customScrollbarClass} ${className}`.trim()}
    >
      {children}
    </div>
  )
}
