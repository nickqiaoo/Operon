import { join, resolve } from 'node:path'
import { executable, resolveRuntime } from './runtime.mjs'

const dist = resolveRuntime(resolve(import.meta.dirname, '../..'), process.arch)
export default join(dist, executable)
