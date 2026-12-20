/**
 * The localized "agent is thinking" state.
 *
 * One static, readable text line (a single accessible status announcement) with
 * a highlight sweeping horizontally across the glyphs themselves — the same
 * direction and 1.6s ease-in-out timing as the application skeleton shimmer, but
 * clipped to the letters instead of a rectangular block behind them. No spinner,
 * no bouncing dots, no vertical movement, no layout shift. Under reduced motion
 * the highlight is removed and the plain text stays readable.
 */
export function ThinkingIndicator({ label }: { label: string }) {
  return (
    <p className="pc-ai-thinking" role="status" data-testid="ai-thinking">
      <span className="pc-ai-thinking__text">{label}</span>
      <span className="pc-ai-thinking__shimmer" aria-hidden="true">
        {label}
      </span>
    </p>
  )
}
