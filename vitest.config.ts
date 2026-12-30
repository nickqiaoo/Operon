import { defineConfig } from 'vitest/config'
import path from 'path'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // Components are tested as they ship: through React Compiler. Test files are left alone.
  plugins: [
    react({
      include: path.resolve(__dirname, 'src/**/*.{ts,tsx}'),
      exclude: /\.test\./,
      babel: { plugins: ['babel-plugin-react-compiler'] },
    }),
  ],
  define: {
    __ENABLE_MEMORY__: 'false',
    // vite.config.ts defines these for every real build; without them any module
    // that branches on the build target throws ReferenceError under test.
    __APP_TARGET__: '"electron"',
    __APP_NATIVE__: 'false',
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, './shared'),
    },
  },
  test: {
    globals: false,
    environment: 'node',
    setupFiles: ['./server/tests/setup.ts'],
    include: [
      'src/**/*.{test,spec}.ts',
      'src/**/*.{test,spec}.tsx',
      'shared/**/*.{test,spec}.ts',
      'agent-runtime/src/**/*.{test,spec}.ts',
      'tunnel-agent/src/**/*.{test,spec}.ts',
      'server/src/**/*.{test,spec}.ts',
      'server/tests/**/*.{test,spec}.ts',
      'packages/*/**/*.{test,spec}.ts',
      'electron/**/*.{test,spec}.ts',
    ],
    // Browser-mode tests run in real Chromium via vitest.browser.config.ts.
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**', '**/vendor/**', '**/*.browser.test.*'],
    testTimeout: 10_000,
    hookTimeout: 10_000,
    env: {
      OPERON_ENABLE_FAKE_RUNTIME: '1',
    },
  },
})
