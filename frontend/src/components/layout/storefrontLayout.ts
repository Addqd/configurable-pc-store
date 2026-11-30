/**
 * The single storefront page-shell contract.
 *
 * Every ordinary storefront page is one full-viewport flex column:
 *
 *   <div className={STOREFRONT_SHELL}>
 *     <Header />
 *     <main className={`${STOREFRONT_MAIN} ...page specific padding`}>…</main>
 *     <Footer />
 *   </div>
 *
 * The outer shell owns the viewport minimum height (`min-h-dvh`, the dynamic
 * viewport height), so the document is never shorter than the screen and the
 * content is never taller than it has to be. The page's `main` is the only
 * expanding region: it fills the space the Header and Footer leave free and keeps
 * growing when its own content needs more. The shared Footer stays in normal
 * document flow (`shrink-0`), so it follows short content at the bottom of the
 * viewport and long content at the end of the document — no fixed, sticky or
 * absolutely positioned Footer, no hardcoded page height and no nested
 * `min-h-screen` on a `main`.
 *
 * Page padding stays page specific on purpose: pages deliberately use different
 * offsets for the fixed Header (for example `pt-20`, `pt-24`, `pt-[64px]`), so the
 * shell never forces one universal top padding.
 */
export const STOREFRONT_SHELL = 'flex min-h-dvh flex-col bg-surface-2'

/** The single growing region of a storefront page, next to the shell's own classes. */
export const STOREFRONT_MAIN = 'flex-1'
