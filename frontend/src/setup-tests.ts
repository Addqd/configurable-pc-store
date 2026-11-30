import * as matchers from '@testing-library/jest-dom/matchers'
import { afterEach, expect } from 'vitest'
import { notifications } from './lib/notifications'
import './i18n'

expect.extend(matchers)

/**
 * The notification store is a module-level singleton, exactly like the app has
 * one global Toaster. A test must not inherit a toast, a queued entry or a
 * running countdown from the previous test, so every test ends with an empty
 * store and no pending timer work.
 */
afterEach(() => {
  notifications.reset()
})
