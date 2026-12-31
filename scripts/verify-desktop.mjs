import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { RERANKER_FILES } from './reranker-files.mjs'

const win = process.platform === 'win32'
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const folder = win ? 'win-unpacked' : 'linux-unpacked'
const app = join('release', folder)
const resources = join(app, 'resources')
const runtime = join(resources, 'operon-runtime')
const modules = join(resources, 'app.asar.unpacked', 'node_modules')
const platform = win ? 'windows' : 'linux'
const prefix = `Operon-${version}-${platform}-x64`
const installer = prefix + (win ? '.exe' : '.AppImage')
function required(file) {
  const stat = statSync(file)
  if (!stat.isFile() || !stat.size) throw Error('Empty file: ' + file)
  return stat.size
}
required(join(resources, 'app.asar'))
required(join(resources, 'builtin-plugins/open-artifacts/skills/open-artifacts/scripts/open-artifacts.mjs'))
for (const script of ['browser-client.js', 'node-repl-kernel.js', 'computer-use-client.js'])
  required(join(runtime, script))
required(join(modules, 'better-sqlite3/prebuilds', process.platform + '-x64.node'))
const llama = win ? 'win-x64' : 'linux-x64'
required(join(modules, '@node-llama-cpp', llama, 'bins', llama, 'llama-addon.node'))
required(join(modules, '@lydell', 'node-pty', 'index.js'))
const pty = join(modules, '@lydell', 'node-pty-' + process.platform + '-x64')
for (const binary of win ? ['conpty.node', 'conpty_console_list.node'] : ['pty.node']) required(join(pty, binary))
required(join(modules, 'sqlite-vec-' + platform + '-x64', win ? 'vec0.dll' : 'vec0.so'))
for (const file of RERANKER_FILES) required(join(modules, file))
if (win) {
  required(join(modules, '@lydell', 'node-pty', 'conpty_console_list_agent.js'))
  required(join(runtime, 'cua-driver-uia.exe'))
  required(join(runtime, 'wsl-mcp-stdio.js'))
}
const driver = join(runtime, win ? 'cua-driver.exe' : 'cua-driver')
const driverVersion = JSON.parse(readFileSync('dist-operon-runtime/.cua-driver.json', 'utf8')).version
if (
  !execFileSync(driver, ['--version'], { encoding: 'utf8' })
    .trim()
    .endsWith(' ' + driverVersion)
)
  throw Error('Incorrect cua-driver version')
const binary = join(app, win ? 'Operon.exe' : 'operon')
const nodeCheck = execFileSync(binary, ['-p', 'process.platform+"-"+process.arch'], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8',
  timeout: 60_000,
})
if (nodeCheck.trim() !== process.platform + '-x64') throw Error('Packaged RunAsNode failed')

required(join('release', win ? installer + '.blockmap' : prefix + '.deb'))
const manifest = yaml.load(readFileSync(join('release', win ? 'latest.yml' : 'latest-linux.yml'), 'utf8'))
if (manifest.version !== version || !manifest.files.some((file) => file.url === installer)) {
  throw Error('Updater manifest does not point to ' + installer)
}
for (const entry of manifest.files) {
  if (![installer, prefix + '.deb'].includes(entry.url)) throw Error('Unexpected update file ' + entry.url)
  const file = join('release', entry.url)
  const size = required(file)
  const digest = createHash('sha512')
  for await (const chunk of createReadStream(file)) digest.update(chunk)
  if (size !== entry.size || digest.digest('base64') !== entry.sha512)
    throw Error('Updater metadata mismatch for ' + entry.url)
}
console.log('Checked packaged runtime, native modules, installer and updater metadata for ' + prefix)
