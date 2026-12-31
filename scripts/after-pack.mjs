import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { digest, framework } from '../native/electron/runtime.mjs'
import { macPrebuilds } from './mac-prebuilds.mjs'
import { RERANKER_FILES } from './reranker-files.mjs'

const electronBuilderArchNames = new Map([
  [1, 'x64'],
  [3, 'arm64'],
])

function getTargetArch(context) {
  if (typeof context.arch === 'number') {
    return electronBuilderArchNames.get(context.arch) ?? process.arch
  }
  if (typeof context.arch === 'string') {
    return context.arch
  }
  return process.arch
}

/**
 * afterPack hook for electron-builder.
 * Verify native binaries and fix executable permissions before signing.
 */
export default async function afterPack(context) {
  const appName = context.packager.appInfo.productFilename
  const targetArch = getTargetArch(context)
  const resourcesDir = path.join(context.appOutDir, `${appName}.app`, 'Contents', 'Resources')
  const manifest = JSON.parse(fs.readFileSync(path.join(context.packager.config.electronDist, 'operon.json'), 'utf8'))
  const packedFramework = path.join(context.appOutDir, `${appName}.app`, path.relative('Electron.app', framework))
  if (digest(packedFramework) !== manifest.framework) {
    throw new Error('The packaged Electron framework does not match the verified runtime')
  }
  const modules = path.join(resourcesDir, 'app.asar.unpacked', 'node_modules')
  const esbuild = path.join(modules, '@esbuild', `darwin-${targetArch}`, 'bin', 'esbuild')
  const pty = path.join(modules, '@lydell', `node-pty-darwin-${targetArch}`)
  const helper = path.join(pty, 'spawn-helper')
  fs.accessSync(path.join(modules, 'esbuild', 'lib', 'main.js'), fs.constants.R_OK)
  for (const file of RERANKER_FILES) fs.accessSync(path.join(modules, file), fs.constants.R_OK)

  // Check the packaged files without executing any cross-built code. A
  // missing optional package must fail here, before signing and publishing.
  const required = [
    path.join(resourcesDir, '..', 'MacOS', appName),
    packedFramework,
    path.join(resourcesDir, 'operon-runtime', 'cua-driver'),
    path.join(resourcesDir, 'operon-runtime', 'operon-peer-auth.node'),
    path.join(resourcesDir, 'operon-runtime', 'operon-user-input.node'),
    path.join(modules, 'better-sqlite3', 'prebuilds', `darwin-${targetArch}.node`),
    path.join(modules, `sqlite-vec-darwin-${targetArch}`, 'vec0.dylib'),
    ...Object.entries(macPrebuilds(targetArch)).map(([name, file]) => path.join(modules, name, file)),
    path.join(pty, 'pty.node'),
    helper,
    esbuild,
  ]
  const binaries = fs.globSync('**/*.{node,dylib,so}', { cwd: modules }).map((file) => path.join(modules, file))
  for (const file of new Set([...required, ...binaries])) {
    execFileSync('/usr/bin/lipo', [file, '-verify_arch', targetArch === 'x64' ? 'x86_64' : targetArch])
  }
  fs.chmodSync(esbuild, 0o755)
  fs.chmodSync(helper, 0o755)
}
