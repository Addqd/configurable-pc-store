/**
 * Reloads the current page, keeping its URL.
 *
 * The purchase confirmation needs one browser reload, and `window.location.reload`
 * is a non-configurable property in jsdom, so the reload lives behind this single
 * seam: behaviour tests mock this helper instead of the browser internals. It never
 * navigates, never writes history and never adds query parameters, so a reload
 * re-requests exactly the page the customer is on.
 */
export function reloadPage(): void {
  window.location.reload()
}
