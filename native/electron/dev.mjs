import { join, resolve } from 'node:path'
import { executable, resolveRuntime } from './runtime.mjs'

const dist = resolveRuntime(resolve(import.meta.dirname, '../..'), process.arch, false)
if (!dist) {
  console.warn('Using upstream Electron. Browser Use input isolation requires npm run electron:runtime.')
}
export default dist ? join(dist, executable) : (await import('electron')).default
