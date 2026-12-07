/**
 * The initials shown in a circular avatar when no photo is available.
 *
 * The algorithm is the one the product reviews already used: the name is split on
 * single spaces, empty segments are dropped (so leading/trailing/duplicated spaces
 * do not produce a blank initial), the first character of each word is uppercased,
 * and at most the first two words contribute. A missing or blank name therefore has
 * no initials at all — the same established behaviour the reviews had.
 */
export function initials(name: string): string {
  return name.split(' ').filter(Boolean).map((word) => word[0]?.toUpperCase() ?? '').join('').slice(0, 2)
}
