/**
 * Sends the browser to the storefront homepage with a full document navigation.
 *
 * `window.location.assign('/')` loads `/` as a new document, the way following a
 * link does, so no open dialog, page state or query cache survives it. jsdom cannot
 * perform a real navigation (`window.location` is non-configurable there), so the
 * navigation lives behind this single seam and tests mock this helper instead of the
 * browser internals.
 */
export function goHome(): void {
  window.location.assign('/')
}
