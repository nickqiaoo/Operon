import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import path from 'node:path'

const target = process.argv[2] ?? process.platform
if (target !== process.platform || !['win32', 'linux', 'darwin'].includes(target)) {
  throw new Error(
    'Build on a native runner for the target OS. Cross-platform native dependencies are not interchangeable.',
  )
}
process.chdir(path.resolve(import.meta.dirname, '..'))
const run = (script, ...args) => execFileSync(process.execPath, [script, ...args], { stdio: 'inherit' })
if (target === 'darwin') {
  execFileSync('npm', ['run', process.arch === 'x64' ? 'build:mac:intel' : 'build:mac'], { stdio: 'inherit' })
} else {
  if (process.arch !== 'x64') throw new Error('The Windows and Linux desktop targets currently require x64 Node.js.')
  process.env.TARGET_ARCH = 'x64'
  for (const dir of ['dist', 'dist-electron', 'dist-operon-runtime']) rmSync(dir, { recursive: true, force: true })
  run('scripts/rebuild-native.mjs')
  run('scripts/check-optional-deps.mjs')
  run('node_modules/typescript/bin/tsc')
  run('scripts/build-operon-runtime.mjs')
  run('scripts/fetch-cua-driver.mjs')
  run('scripts/prepare-open-artifacts-runtime.mjs')
  run('node_modules/vite/bin/vite.js', 'build')
  run(
    'node_modules/electron-builder/cli.js',
    target === 'win32' ? '--win' : '--linux',
    '--x64',
    '--publish',
    'never',
    '--config',
    'electron-builder-desktop.cjs',
  )
  run('scripts/verify-desktop.mjs')
}
