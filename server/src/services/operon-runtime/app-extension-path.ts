import { join, resolve, sep } from 'node:path'
import { OPERON_DATA_DIR } from './paths.js'

export const appExtensionDir = join(OPERON_DATA_DIR, 'app-extensions')
export const isAppExtensionRoot = (root?: string) => !!root && resolve(root).startsWith(resolve(appExtensionDir) + sep)
