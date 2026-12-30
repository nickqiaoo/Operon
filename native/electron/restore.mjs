import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import pin from './manifest.json' with { type: 'json' }
import { resolveRuntime } from './runtime.mjs'

const root = resolve(import.meta.dirname, '../..')
const arch = process.argv[2] ?? process.arch
const artifact = pin.artifacts['darwin-' + arch]
if (process.platform !== 'darwin' || !artifact) throw Error('Expected macOS arm64 or x64')
const installed = resolveRuntime(root, arch, false)
if (installed) {
  console.log(`Reusing verified Electron at ${installed}`)
} else {
  const temp = mkdtempSync(join(tmpdir(), 'operon-electron-'))
  try {
    const archive = join(temp, artifact.file)
    execFileSync(
      'wrangler',
      ['r2', 'object', 'get', `operon-runtime/electron/${pin.version}/${artifact.file}`, '--remote', '--file', archive],
      { stdio: 'inherit' },
    )
    execFileSync(process.execPath, [join(import.meta.dirname, 'install.mjs'), arch, archive, artifact.sha256], {
      cwd: root,
      stdio: 'inherit',
    })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
