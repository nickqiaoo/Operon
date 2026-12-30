import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const version = '45.6.1'
export const chromium = '156.0.8078.129'
export const chromiumRevision = '1a2e4e6fe632976b81792a677a258fff32de7c05'
export const revision = '5be310e6f2e0fe786f6496fb7cfbf113f99c8139'
export const framework = 'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework'
export const executable = 'Electron.app/Contents/MacOS/Electron'

export function digest(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

export function runtimePath(root, arch) {
  if (!['arm64', 'x64'].includes(arch)) throw Error(`Unsupported macOS architecture: ${arch}`)
  const patch = digest(join(root, 'native/electron/chromium-focus.patch'))
  const cache = process.env.OPERON_ELECTRON_CACHE_DIR || join(root, '.build', 'electron')
  return resolve(cache, `${version}-${arch}-${patch.slice(0, 16)}`)
}

export function checkDist(dist, arch) {
  const actual = readFileSync(join(dist, 'version'), 'utf8').trim().replace(/^v/, '')
  if (actual !== version) throw Error(`Expected Electron ${version}, got ${actual}`)
  for (const file of [executable, framework]) {
    execFileSync('lipo', [join(dist, file), '-verify_arch', arch === 'x64' ? 'x86_64' : arch])
  }
}

export function resolveRuntime(root, arch, required = true) {
  const dist = runtimePath(root, arch)
  const expected = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).devDependencies.electron
  if (expected !== version) throw Error('Electron dependency and source revision must be upgraded together')
  if (!required && !existsSync(dist)) return undefined
  if (!existsSync(join(dist, 'operon.json'))) {
    throw Error(
      `Missing Operon Electron for ${arch}. Run "npm run electron:restore -- ${arch}" with R2 access or build from source with "npm run electron:runtime -- ${arch}". See native/electron/README.md.`,
    )
  }
  checkDist(dist, arch)
  const manifest = JSON.parse(readFileSync(join(dist, 'operon.json'), 'utf8'))
  if (
    manifest.revision !== revision ||
    manifest.chromiumRevision !== chromiumRevision ||
    manifest.arch !== arch ||
    manifest.patch !== digest(join(root, 'native/electron/chromium-focus.patch')) ||
    manifest.framework !== digest(join(dist, framework))
  ) {
    throw Error('Operon Electron verification failed. Rebuild the runtime before continuing.')
  }
  return dist
}

// A beforePack error propagates. electronDist callbacks can silently fall back
// to upstream Electron when they throw.
export default function beforePack({ packager, arch }) {
  const cpu = typeof arch === 'number' ? { 1: 'x64', 3: 'arm64' }[arch] : arch
  packager.config.electronDist = resolveRuntime(packager.projectDir, cpu)
}
