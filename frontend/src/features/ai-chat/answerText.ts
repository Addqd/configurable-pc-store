/**
 * Small pure text helpers shared by the assistant answer surfaces.
 */

function normalize(value: string): string {
  const collapsed = value.replace(/\s+/g, ' ').trim().toLowerCase()
  return collapsed.replace(/[\s.!?…:;,—–-]+$/u, '')
}

/**
 * True when the streamed final explanation repeats the structured card's own
 * `reason` and would be shown twice. Only equivalent text is hidden: a single
 * extra statement with unique information is still displayed.
 */
export function isDuplicateExplanation(explanation: string, reason: string): boolean {
  const left = normalize(explanation)
  const right = normalize(reason)
  if (!left || !right) return false
  if (left === right) return true
  const shorter = left.length <= right.length ? left : right
  const longer = left.length <= right.length ? right : left
  // Only treat containment as duplication when the contained sentence is
  // substantial, never for a short fragment that could match by accident.
  return shorter.length >= 24 && longer.includes(shorter)
}
