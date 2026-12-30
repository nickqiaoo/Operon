import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { chromium, chromiumRevision, digest, resolveRuntime, revision, version } from './runtime.mjs'

const root = resolve(import.meta.dirname, '../..')
const arch = process.argv[2] ?? process.arch
if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(arch)) {
  throw Error('The desktop runtime currently targets macOS arm64 or x64')
}
const installed = resolveRuntime(root, arch, false)
if (installed) {
  console.log(`Reusing verified Electron at ${installed}`)
  process.exit(0)
}
// xcrun --find can return a stub even when Xcode's optional component is missing.
if (spawnSync('xcrun', ['metal', '--version'], { stdio: 'inherit' }).status !== 0) {
  throw Error('Metal compiler unavailable. Check Xcode and run xcodebuild -downloadComponent MetalToolchain.')
}
// Chromium's TypeScript compiler walks up to ancestor node_modules. Keep
// fresh source trees outside the app, while honoring relocated checkouts.
const legacy = join(root, '.build/electron-focus-45')
const defaultBase = existsSync(join(legacy, 'checkout/.gclient'))
  ? legacy
  : resolve(root, '..', `.${basename(root)}-electron-focus-45`)
const base = resolve(process.env.OPERON_ELECTRON_BUILD_DIR ?? defaultBase)
const tools = join(base, 'depot_tools')
const toolsRevision = 'be8aec34dad7e6c813e9f62e657c187b5936b30d'
mkdirSync(join(base, 'checkout'), { recursive: true })
const checkout = realpathSync(join(base, 'checkout'))
if (checkout.startsWith(root + '/')) {
  throw Error('Use an isolated OPERON_ELECTRON_BUILD_DIR outside the app to avoid resolving its Node types')
}
const src = join(checkout, 'src')
const electron = join(src, 'electron')
const patch = join(import.meta.dirname, 'chromium-focus.patch')
const output = `out/Operon-${arch}`
const patchDigest = digest(patch)
const env = {
  ...process.env,
  PATH: tools + ':' + process.env.PATH,
  DEPOT_TOOLS_UPDATE: '0',
  GIT_TERMINAL_PROMPT: '0',
}
function run(cwd, command, ...args) {
  console.log('+', command, ...args)
  execFileSync(command, args, { cwd, env, stdio: 'inherit' })
}
function checkedOut() {
  return (
    existsSync(join(electron, '.git')) &&
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: electron, encoding: 'utf8' }).trim() === revision
  )
}

if (!existsSync(join(tools, 'gclient'))) {
  run(base, 'git', 'init', tools)
  run(
    tools,
    'git',
    'fetch',
    '--depth=1',
    'https://chromium.googlesource.com/chromium/tools/depot_tools.git',
    toolsRevision,
  )
  run(tools, 'git', 'checkout', '--detach', toolsRevision)
}
if (!existsSync(join(tools, '.cipd_bin/vpython3')) || !existsSync(join(tools, 'python3_bin_reldir.txt'))) {
  run(tools, './ensure_bootstrap')
  if (!existsSync(join(tools, 'python3_bin_reldir.txt'))) {
    throw Error('depot_tools Python initialization failed')
  }
}
if (!existsSync(join(checkout, '.gclient'))) {
  run(
    checkout,
    'gclient',
    'config',
    '--name=src/electron',
    '--unmanaged',
    `https://github.com/electron/electron.git@v${version}`,
  )
}

const patched = () =>
  existsSync(join(src, '.git')) &&
  spawnSync('git', ['apply', '--reverse', '--check', patch], { cwd: src, env, stdio: 'ignore' }).status === 0
if (!checkedOut() || !patched()) {
  if (existsSync(join(electron, '.git')) && !checkedOut()) throw Error('Unexpected Electron checkout')
  // On an existing shallow checkout a tag can trigger a full origin fetch.
  run(
    checkout,
    'gclient',
    'sync',
    '--no-history',
    '--shallow',
    '--jobs=4',
    '--nohooks',
    '--revision',
    `src@${chromiumRevision}`,
  )
  if (!checkedOut() || !readFileSync(join(electron, 'DEPS'), 'utf8').includes(`'${chromium}'`)) {
    throw Error('Unexpected Electron or Chromium revision')
  }
  run(checkout, 'gclient', 'runhooks')
  run(src, 'git', 'apply', '--check', patch)
  run(src, 'git', 'apply', patch)
  if (!patched()) throw Error('Chromium input patch did not apply')
}
run(src, 'git', 'merge-base', '--is-ancestor', chromiumRevision, 'HEAD')

const args = [
  'import("//electron/build/args/release.gn")',
  `override_electron_version="${version}"`,
  `target_cpu="${arch}"`,
  'symbol_level=0',
  'blink_symbol_level=0',
  'v8_symbol_level=0',
  'use_remoteexec=false',
].join('\n')
run(src, 'gn', 'gen', output, `--args=${args}`)
run(src, 'autoninja', '-C', output, '-j', process.env.OPERON_ELECTRON_JOBS ?? '3', 'electron:electron_dist_zip')
if (patchDigest !== digest(patch) || !patched()) throw Error('Patch changed during compilation')
const archive = join(base, `operon-electron-${version}-darwin-${arch}.zip`)
const stamp = join(src, output, 'operon-build.json')
writeFileSync(stamp, JSON.stringify({ revision, chromiumRevision, arch, patch: patchDigest }))
copyFileSync(join(src, output, 'dist.zip'), archive)
run(base, 'zip', '-j', archive, stamp)
const checksum = digest(archive)
console.log(`${checksum}  ${archive}`)
run(root, process.execPath, join(import.meta.dirname, 'install.mjs'), arch, archive, checksum)
