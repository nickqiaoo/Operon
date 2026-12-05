import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { resolve } from 'node:path'

export default defineConfig({
  publicDir: false,
  resolve: {
    alias: [
      {
        find: /^@\/lib\/(api|provider-queries|canvas-workflow-queries)$/,
        replacement: resolve('src/mcp-apps/canvas-workflow/bridge.ts'),
      },
      { find: '@shared', replacement: resolve('shared') },
      { find: '@', replacement: resolve('src') },
    ],
  },
  plugins: [
    react(),
    tailwind(),
    {
      name: 'canvas-workflow-html',
      generateBundle: {
        order: 'post',
        handler(_, bundle) {
          const js = Object.values(bundle)
            .filter((b) => b.type === 'chunk')
            .map((b) => b.code)
            .join('\n')
          const css = Object.values(bundle)
            .filter((b) => b.type === 'asset' && b.fileName.endsWith('.css'))
            .map((b) => b.source)
            .join('\n')
          for (const name of Object.keys(bundle)) delete bundle[name]
          this.emitFile({
            type: 'asset',
            fileName: 'index.html',
            source:
              '<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
              css +
              '</style><body><div id="root"></div><script>' +
              js.replace(/<\/script/gi, '<\\/script') +
              '</script></body></html>',
          })
        },
      },
    },
  ],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'server/src/builtin-plugins/canvas-workflow/ui',
    emptyOutDir: true,
    assetsInlineLimit: Infinity,
    rollupOptions: {
      input: resolve('src/mcp-apps/canvas-workflow/main.tsx'),
      output: { format: 'iife', inlineDynamicImports: true },
    },
  },
})
