/**
 * Draft comparison helpers for unsaved-changes protection (#10).
 *
 * These functions answer one question — «does this draft still differ from the
 * value it started with?» — and nothing else. They are pure, UI-free and never
 * persist or log a draft, so a form can use them without leaking what the user
 * typed (passwords included) into storage or diagnostics.
 *
 * Two rules keep the answer honest:
 *
 * 1. **Normalize only what the save operation itself normalizes.** A name the
 *    server trims and collapses must be compared trimmed and collapsed, or an
 *    untouched field would look dirty forever. Anything the save keeps verbatim is
 *    compared verbatim, so a meaningful change is never ignored.
 * 2. **No sticky flag.** The comparison runs against the current values, so
 *    editing a field and returning it to its original value reports «clean».
 */

/** Optional field normalizer: maps a raw draft value to its comparable form. */
export type DraftNormalizer<T> = (value: T) => unknown

/**
 * Collapses inner whitespace runs and trims, exactly like the save paths that
 * store a display name, a review body or a shop reply.
 */
export function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

/**
 * Optional text where «not set» and «blank» mean the same thing.
 *
 * Mirrors the store-reply semantics: an empty draft is stored as `null`, so an
 * empty string and `null` must not look like a change.
 */
export function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const collapsed = normalizeText(value)
  return collapsed === '' ? null : collapsed
}

/**
 * A canonical decimal for an amount draft.
 *
 * `parse` is the form's own locale-aware parser (the same one the save uses), so
 * `100,00` and `100.00` compare equal in their own locale while an unparseable
 * draft falls back to its raw text — and therefore counts as unsaved.
 */
export function normalizeAmount(
  draft: { value: string; text: string },
  parse: (text: string) => string | null,
): string {
  const parsed = parse(draft.text)
  return parsed ?? `raw:${draft.text.trim()}`
}

/** `null` and `undefined` are the same «not set» value; everything else is strict. */
function sameValue(left: unknown, right: unknown): boolean {
  const normalizedLeft = left === undefined ? null : left
  const normalizedRight = right === undefined ? null : right
  if (normalizedLeft === null || normalizedRight === null) {
    return normalizedLeft === normalizedRight
  }
  return Object.is(normalizedLeft, normalizedRight)
}

/** Whether one field really changed, with an optional field-specific normalizer. */
export function isChanged<T>(initial: T, current: T, normalize?: DraftNormalizer<T>): boolean {
  if (!normalize) return !sameValue(initial, current)
  return !sameValue(normalize(initial), normalize(current))
}

/**
 * Whether any of the listed fields differ.
 *
 * Only the listed keys are compared: unrelated state of the same component (a
 * pending flag, an error message, the PC configuration behind a «save build»
 * dialog) is never part of a dialog's own draft.
 */
export function isDraftDirty<Key extends string>(
  initial: Readonly<Record<Key, unknown>>,
  current: Readonly<Record<Key, unknown>>,
  normalizers: Partial<Record<Key, DraftNormalizer<never>>> = {},
  keys?: readonly Key[],
): boolean {
  const fields = keys ?? (Object.keys(current) as Key[])
  return fields.some((key) => {
    const normalize = normalizers[key] as DraftNormalizer<unknown> | undefined
    return isChanged(initial[key], current[key], normalize)
  })
}

/**
 * Stable signature of an ordered list.
 *
 * Used for gallery-style drafts where both the identity of the entries and their
 * order matter, so reordering is a change while an identical list is not.
 */
export function listSignature(items: readonly (string | number)[], separator = '|'): string {
  return items.map((item) => String(item)).join(separator)
}

/**
 * Whether two ordered lists differ as drafts.
 *
 * `identity` maps one entry to the string that identifies it in the draft: a
 * stored id for a saved entry, a stable key for a not-yet-uploaded one.
 */
export function isListDirty<T>(
  initial: readonly T[],
  current: readonly T[],
  identity: (item: T) => string,
): boolean {
  return listSignature(initial.map(identity)) !== listSignature(current.map(identity))
}
