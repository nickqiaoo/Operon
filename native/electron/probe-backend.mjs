import { build } from 'esbuild'
import { resolve } from 'node:path'

// Bundle on the build host. An x64 Electron running under Rosetta cannot
// resolve the host's arm64-only esbuild optional dependency itself.
export function bundleBackend(outfile) {
  return build({
    stdin: {
      resolveDir: resolve(import.meta.dirname, '../..'),
      contents: `
        export { IabBackend } from './packages/browser-use/IabBackend.ts'
        export { createElectronCdpDriver, registerBrowserUseIpc } from './electron/browser-use-driver.ts'
      `,
    },
    platform: 'node',
    format: 'esm',
    bundle: true,
    outfile,
    external: ['electron'],
  })
}
