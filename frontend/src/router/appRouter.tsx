import { createBrowserRouter, Navigate, type RouteObject } from 'react-router'
import { RootLayout } from './RootLayout'
import { HomePage } from '../pages/HomePage'
import { CatalogPage } from '../pages/CatalogPage'
import { BuilderPage } from '../pages/BuilderPage'
import { CartPage } from '../pages/CartPage'
import { ProductPage } from '../pages/ProductPage'
import { AccountPage } from '../pages/AccountPage'
import { MyReviewsPage } from '../pages/MyReviewsPage'
import { OrdersPage } from '../pages/OrdersPage'
import { FavoritesPage } from '../pages/FavoritesPage'
import { SavesPage } from '../pages/SavesPage'
import { NotFound } from '../pages/NotFound'
import { AdminGate } from '../admin/access'
import { AdminProductsPage } from '../pages/admin/AdminProductsPage'
import { AdminProductFormPage } from '../pages/admin/AdminProductFormPage'
import { AdminUsersPage } from '../pages/admin/AdminUsersPage'
import { AdminAnalyticsPage } from '../pages/admin/AdminAnalyticsPage'
import { AdminEventsPage } from '../pages/admin/AdminEventsPage'
import { AdminReviewsPage } from '../pages/admin/AdminReviewsPage'

/**
 * Route table, unchanged in paths and components.
 *
 * The data router is required for `useBlocker`, which the product form uses to
 * protect unsaved changes (#3). `AdminGate` keeps its own `<Outlet />`, so the
 * admin routes stay nested exactly as before.
 */
const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/catalog', element: <CatalogPage /> },
      { path: '/builder', element: <BuilderPage /> },
      { path: '/cart', element: <CartPage /> },
      { path: '/products/:slug', element: <ProductPage /> },
      { path: '/account', element: <AccountPage /> },
      { path: '/account/reviews', element: <MyReviewsPage /> },
      { path: '/account/favorites', element: <FavoritesPage /> },
      { path: '/account/orders', element: <OrdersPage /> },
      { path: '/builds', element: <SavesPage /> },
      {
        path: '/admin',
        element: <AdminGate />,
        children: [
          { index: true, element: <Navigate to="/admin/products" replace /> },
          { path: 'products', element: <AdminProductsPage /> },
          { path: 'products/new', element: <AdminProductFormPage /> },
          { path: 'products/:productId/edit', element: <AdminProductFormPage /> },
          { path: 'users', element: <AdminUsersPage /> },
        { path: 'reviews', element: <AdminReviewsPage /> },
          { path: 'analytics', element: <AdminAnalyticsPage /> },
          { path: 'events', element: <AdminEventsPage /> },
        ],
      },
      { path: '*', element: <NotFound /> },
    ],
  },
]

let appRouterInstance: ReturnType<typeof createBrowserRouter> | null = null

/**
 * The one data router of the application.
 *
 * Created on first use and then reused for the whole session: a router rebuilt on
 * every render would drop pending navigation state and re-run every blocker.
 */
export function appRouter() {
  appRouterInstance ??= createBrowserRouter(routes)
  return appRouterInstance
}

/**
 * Test-only seam.
 *
 * A mounted data router keeps its own history object, so a test that sets
 * `window.history` before mounting needs a fresh instance to observe that URL.
 * Production never calls this.
 */
export function resetAppRouter() { appRouterInstance = null }
