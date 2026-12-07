import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from 'react-router'
import { queryClient } from './api/queryClient'
import { applyStoredTheme } from './stores/themeStore'
import { appRouter } from './router/appRouter'

// Preserve the existing first-paint theme behavior: the saved theme is applied
// before React renders, the same way `index.html` does it before the splash paints.
if (typeof window !== 'undefined') applyStoredTheme()

/**
 * Application entry: the query client and the single data router.
 *
 * The route table, the shared root layout and the lazily created router instance
 * live in `./router`, so this module exports one component and nothing else —
 * a mixed component/function module breaks Fast Refresh and was reported by lint.
 */
export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={appRouter()} />
    </QueryClientProvider>
  )
}
