import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { chromium, chromiumRevision, digest, revision, version } from './runtime.mjs'

const [arch, archive] = process.argv.slice(2)
const pin = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))
const artifact = pin.artifacts['darwin-' + arch]
if (
  !artifact ||
  !archive ||
  artifact.file !== `electron-darwin-${arch}.zip` ||
  pin.electron !== version ||
  pin.chromium !== chromium ||
  pin.revision !== revision ||
  pin.chromiumRevision !== chromiumRevision ||
  pin.patchSha256 !== digest(new URL('./chromium-focus.patch', import.meta.url))
) {
  throw Error('Invalid Electron runtime pin or architecture')
}

const token = process.env.OPERON_ELECTRON_TOKEN
if (!/^[0-9a-f]{64}$/.test(token ?? '')) throw Error('Missing or invalid OPERON_ELECTRON_TOKEN')
delete process.env.OPERON_ELECTRON_TOKEN
const url = `https://operon-electron-runtime.nickqiaoo.workers.dev/electron/${pin.version}/${artifact.file}`
console.log(`Downloading Operon Electron ${pin.version} for ${arch}`)
execFileSync(
  'curl',
  [
    '-q',
    '--proto',
    '=https',
    '--fail',
    '--silent',
    '--show-error',
    '--retry',
    '3',
    '--connect-timeout',
    '20',
    '--max-time',
    '600',
    '--header',
    '@-',
    '--output',
    archive,
    url,
  ],
  { input: `Authorization: Bearer ${token}\n` },
)
if (statSync(archive).size !== artifact.bytes || digest(archive) !== artifact.sha256) {
  throw Error('Downloaded Electron ZIP does not match the repository manifest')
}
console.log(`Verified ${artifact.file} SHA-256 ${artifact.sha256}`)
