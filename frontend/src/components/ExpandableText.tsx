import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'

/**
 * Lines that are fully readable while collapsed.
 *
 * The next line — the first one that is not fully readable — is the one faded
 * out, and it is what the control reveals.
 */
const DEFAULT_PREVIEW_LINES = 2

/** Height of the collapsed region, in line boxes. Lines beyond this stay hidden. */
const DEFAULT_COLLAPSED_LINES = 3

/**
 * Line count above which the control appears.
 *
 * A review needs a fourth line to earn a control: the three-line preview stays
 * fully readable without a blur or a button. A caller that collapses later
 * (the product description keeps four readable lines and shows five) raises this
 * threshold so that a text which fits its preview is never truncated at all.
 */
const DEFAULT_EXPAND_THRESHOLD_LINES = 3

/**
 * Rounding tolerance for the overflow comparison, in px.
 *
 * Line boxes rarely land on whole pixels (a 14px/1.625 body is 22.75px), and
 * `getBoundingClientRect` reports the used height. A text whose height differs
 * from the preview line boxes by less than this is not truncated and must not
 * get a control, so the comparison is made against a small allowance rather
 * than against exact equality.
 */
const OVERFLOW_TOLERANCE_PX = 1

/** `line-height: normal` is not resolvable to a number; this keeps the maths sane. */
function usedLineHeight(style: CSSStyleDeclaration): number {
  const parsed = Number.parseFloat(style.lineHeight)
  if (Number.isFinite(parsed) && parsed > 0) return parsed
  const fontSize = Number.parseFloat(style.fontSize)
  return Number.isFinite(fontSize) && fontSize > 0 ? fontSize * 1.5 : 0
}

export interface ExpandableTextProps {
  /** The complete text. Wrapping is left to the caller's typography classes. */
  text: string
  /** Typography classes for the body; must keep the DOM to a single paragraph. */
  className?: string
  expandLabel: string
  collapseLabel: string
  /** Extra classes for the control wrapper, e.g. spacing under the paragraph. */
  controlClassName?: string
  /**
   * Line boxes that stay fully readable while collapsed (default 2, the review
   * body). The next line — the first one that is not fully readable — is faded.
   */
  previewLines?: number
  /** Total line boxes kept visible while collapsed (default 3, the review body). */
  collapsedLines?: number
  /**
   * Rendered line count above which the text collapses at all (default 3, so a
   * fourth line triggers the control). The measurement is the real wrapped height,
   * never a count of newline characters, so blank lines are laid out honestly.
   */
  expandThresholdLines?: number
}

/**
 * Long text that collapses to a fixed number of line boxes and expands on demand.
 *
 * Defaults reproduce the review body exactly: three visible line boxes of which
 * the third is faded, and a control as soon as a fourth line exists. A caller may
 * move the window (the product description keeps four readable lines and shows
 * five) without changing anything for the reviews.
 *
 * Each instance owns its own `expanded` state, so a review body and the store
 * reply under it open and close independently.
 *
 * The truncation is real: the full text height is measured, compared against the
 * preview line boxes, and only then is the region clipped. A text that fits its
 * threshold therefore keeps its natural height and gets neither a blur nor a
 * control. While collapsed the fully readable lines are untouched, the decorative
 * blur covers exactly the first non-readable line box, and everything past the
 * collapsed region is clipped away.
 */
export function ExpandableText({
  text,
  className = '',
  expandLabel,
  collapseLabel,
  controlClassName = '',
  previewLines = DEFAULT_PREVIEW_LINES,
  collapsedLines = DEFAULT_COLLAPSED_LINES,
  expandThresholdLines = DEFAULT_EXPAND_THRESHOLD_LINES,
}: ExpandableTextProps) {
  const textRef = useRef<HTMLParagraphElement>(null)
  const [lineHeight, setLineHeight] = useState(0)
  // Distance from this component's box to the first line box of the paragraph.
  const [textOffsetTop, setTextOffsetTop] = useState(0)
  const [overflowing, setOverflowing] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const textId = useId()

  // Measures the paragraph itself. Its parent clips, but clipping never shrinks
  // the paragraph's own box, so the measurement is the full wrapped height.
  const measure = useCallback(() => {
    const node = textRef.current
    if (!node) return
    const line = usedLineHeight(window.getComputedStyle(node))
    const fullHeight = node.getBoundingClientRect().height
    // A line beyond the threshold — not a newline character — is what earns the
    // control, so blank lines and wrapping are both respected.
    const needed = line > 0 && fullHeight > line * expandThresholdLines + OVERFLOW_TOLERANCE_PX
    const offsetTop = node.offsetTop
    setLineHeight((current) => (current === line ? current : line))
    setTextOffsetTop((current) => (current === offsetTop ? current : offsetTop))
    setOverflowing((current) => (current === needed ? current : needed))
  }, [expandThresholdLines])

  // Before paint, so a long text never flashes in full. Re-runs when the text or
  // the expanded state changes, both of which change the wrapped height.
  useLayoutEffect(() => {
    measure()
  }, [measure, text, expanded])

  // Width changes re-wrap the text: the observer reports a new paragraph height
  // and the measurement follows. Observing the paragraph (not the clipping
  // parent) keeps the collapsed max-height from feeding back as a resize.
  useLayoutEffect(() => {
    const node = textRef.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure())
    observer.observe(node)
    return () => observer.disconnect()
  }, [measure])

  const collapsed = overflowing && !expanded
  const collapsedHeight = lineHeight * collapsedLines

  const clipStyle: CSSProperties | undefined = collapsed
    ? { maxHeight: `${collapsedHeight}px`, overflow: 'hidden' }
    : undefined

  // Strictly the first non-readable line box: never the readable preview lines,
  // never anything past the collapsed region. The offset is measured from the
  // paragraph itself, so any spacing around the text cannot shift the blur onto
  // the last readable line. The gradient ends in the surface the text actually
  // sits on: the default storefront surface, or the panel's own colour when a
  // caller declares it through `--expandable-text-fade-background`. Callers that
  // do not set it keep exactly the previous appearance.
  const fadeStyle: CSSProperties = {
    top: `${textOffsetTop + lineHeight * previewLines}px`,
    height: `${lineHeight}px`,
    backdropFilter: 'blur(1.5px)',
    WebkitBackdropFilter: 'blur(1.5px)',
    background:
      'linear-gradient(to bottom, transparent 0%, var(--expandable-text-fade-background, var(--color-surface)) 100%)',
  }

  return (
    <div className="relative">
      <div style={clipStyle} data-collapsed={collapsed ? 'true' : 'false'}>
        <p id={textId} ref={textRef} className={className}>{text}</p>
      </div>
      {collapsed && (
        <span aria-hidden="true" className="pointer-events-none absolute inset-x-0" style={fadeStyle} />
      )}
      {overflowing && (
        <div className={controlClassName}>
          <button
            type="button"
            onClick={() => setExpanded((current) => !current)}
            aria-expanded={expanded}
            aria-controls={textId}
            className="inline-flex items-center gap-1 text-sm font-semibold text-primary transition-colors hover:text-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
          >
            {expanded ? collapseLabel : expandLabel}
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className={`h-4 w-4 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </div>
      )}
    </div>
  )
}
