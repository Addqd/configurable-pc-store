import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    // A production NODE_ENV inherited from the shell resolves the production
    // React build, where `act` does not exist; component tests need the test
    // environment (this only affects the Vitest process, never a build).
    env: { NODE_ENV: 'test' },
    setupFiles: ['./src/test-browser-language.ts', './src/setup-tests.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
