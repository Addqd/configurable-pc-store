import type { ReactNode } from 'react'
import { Header } from '../Header'
import { Footer } from '../Footer'

interface StorefrontLayoutProps {
  children: ReactNode
  /** Page-specific classes of the single storefront `main` (padding, width, flex chain). */
  mainClassName?: string
  /** The cart is the one ordinary storefront page without the shared Footer. */
  showFooter?: boolean
  /** Page chrome that must stay outside `main` (drawers, modals, toasts). */
  overlays?: ReactNode
}

/**
 * The storefront page shell — Header, one expanding `main`, optional Footer.
 *
 * The outer element owns the viewport minimum height (`min-h-dvh`, the dynamic
 * viewport height), so the document is never shorter than the screen and the
 * content is never taller than it has to be. `main` is the only expanding region:
 * it fills the space Header and Footer leave free and keeps growing when its own
 * content needs more. The Footer stays in normal document flow (`shrink-0`), so it
 * follows short content at the bottom of the viewport and long content at the end
 * of the document — no fixed, sticky or absolutely positioned Footer, no hardcoded
 * page height and no nested `min-h-screen` on a `main`.
 *
 * Page padding stays page specific on purpose: pages deliberately use different
 * offsets for the fixed Header (`pt-20`, `pt-24`, `pt-[64px]`), so the shell never
 * forces one universal top padding. Content components are ordinary containers —
 * they must not render their own `main`, because this component owns the only one.
 *
 * The shell root carries the `pc-storefront` marker: the shared stylesheet gives
 * it the original opaque light-theme surface and leaves it transparent in the dark
 * theme, where the site-wide fixed ambient background (`components/ambient`) sits
 * behind the document and an opaque page surface would hide it. Surfaces that are
 * meant to be opaque keep their own tokens (`bg-surface`, cards, Header, Footer).
 */
export function StorefrontLayout({
  children,
  mainClassName = '',
  showFooter = true,
  overlays,
}: StorefrontLayoutProps) {
  return (
    <div className="pc-storefront flex min-h-dvh flex-col">
      <Header />

      <main className={`flex-1 ${mainClassName}`}>{children}</main>

      {showFooter && <Footer />}

      {overlays}
    </div>
  )
}
