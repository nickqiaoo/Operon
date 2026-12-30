// Run the packaged application on a clean native CI runner (Xvfb on Linux).
import { _electron } from 'playwright-core'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const win = process.platform === 'win32'
const profile = await mkdtemp(join(tmpdir(), 'operon smoke '))
const home = join(profile, 'operon')
const token = randomUUID()
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(PATH$|OPERON_|ELECTRON_|VITE_|NODE_OPTIONS|WIN_CSC_|CSC_|GH_TOKEN|GITHUB_TOKEN)/i.test(name),
  ),
)
const executablePath = resolve('release', win ? 'win-unpacked/Operon.exe' : 'linux-unpacked/operon')
let app
try {
  // Exercise discovery and the actual packaged launcher with a disposable
  // CLI, including an npm-style Windows shim and a path containing spaces.
  const bin = join(profile, 'Local CLI')
  const fixture = join(bin, win ? 'claude.cmd' : 'claude')
  await mkdir(bin)
  if (win) {
    await writeFile(fixture, '@echo off\r\nnode "%~dp0\\cli.cjs" %*\r\n')
    await writeFile(join(bin, 'cli.cjs'), 'if (process.argv[2] === "--version") console.log("9.8.7")')
  } else {
    await writeFile(fixture, '#!/bin/sh\n[ "$1" = "--version" ] && echo 9.8.7\n', { mode: 0o755 })
  }
  app = await _electron.launch({
    executablePath,
    args: [
      '--user-data-dir=' + join(profile, 'chromium'),
      '--disable-gpu',
      ...(!win && process.env.GITHUB_ACTIONS === 'true' && process.argv.includes('--no-sandbox')
        ? ['--no-sandbox']
        : []),
    ],
    env: {
      ...env,
      PATH: bin + delimiter + process.env.PATH,
      OPERON_HOME: home,
      OPERON_PACKAGED_SMOKE: '1',
      OPERON_API_TOKEN: token,
    },
    timeout: 90_000,
  })
  const window = await app.firstWindow({ timeout: 90_000 })
  const errors = []
  window.on('pageerror', (error) => errors.push(error.message))
  await window.waitForFunction(() => !!document.querySelector('#root')?.innerText.trim(), undefined, {
    timeout: 60_000,
  })
  const info = JSON.parse(await readFile(join(home, 'plugin-server.json'), 'utf8'))
  // On Windows Playwright's launcher PID belongs to cmd.exe, not Electron.
  assert.equal(info.pid, await app.evaluate(() => process.pid))
  const response = await fetch(`http://127.0.0.1:${info.port}/api/health`, { signal: AbortSignal.timeout(10_000) })
  assert.equal((await response.json()).status, 'ok')
  const cli = async (suffix, init = {}) => {
    const result = await fetch(`http://127.0.0.1:${info.port}/api/cli-paths/claude-code${suffix}`, {
      ...init,
      headers: { 'x-operon-token': token, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    assert.equal(result.status, 200, 'CLI route ' + suffix)
    return result.json()
  }
  const installs = await cli('/installations')
  assert.equal(installs.native[0], fixture)
  assert.equal((await cli('', { method: 'PUT', body: JSON.stringify({ path: fixture }) })).info.source, 'manual')
  assert.equal((await cli('/version')).version, '9.8.7')
  assert.equal((await cli('', { method: 'PUT', body: '{}' })).info.source, 'auto')
  // The SDKs can depend on very large platform CLI packages. Keep them out
  // of the installer so selecting an agent always uses a local installation.
  const bundledAgents = await app.evaluate(({ app }) => {
    const fs = process.getBuiltinModule('node:fs')
    const path = process.getBuiltinModule('node:path')
    return ['@anthropic-ai', '@openai', '@github'].flatMap((scope) => {
      const dir = path.join(app.getAppPath(), 'node_modules', scope)
      if (!fs.existsSync(dir)) return []
      return fs
        .readdirSync(dir)
        .filter((name) =>
          /^(?:claude-code|codex)$|^(?:claude-agent-sdk|copilot(?:-sdk)?|codex)-(?:win32|linux)/.test(name),
        )
    })
  })
  assert.deepEqual(bundledAgents, [], 'The installer contains a bundled agent CLI')
  // Use the actual packaged Electron ABI and ConPTY worker, not Node's devDependencies.
  const result = await app.evaluate(async ({ app }) => {
    const path = process.getBuiltinModule('node:path')
    const from = process.getBuiltinModule('node:module').createRequire(path.join(app.getAppPath(), 'package.json'))
    const pty = from(path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', '@lydell', 'node-pty'))
    const win = process.platform === 'win32'
    const child = pty.spawn(
      win ? 'powershell.exe' : '/bin/sh',
      win ? ['-NoProfile', '-Command', 'Write-Output operon-terminal-ok'] : ['-c', 'echo operon-terminal-ok'],
      { cwd: process.env.OPERON_HOME },
    )
    return await new Promise((resolve, reject) => {
      let data = ''
      const timer = setTimeout(() => {
        child.kill()
        reject(Error('Terminal did not exit'))
      }, 15_000)
      child.onData((chunk) => {
        data += chunk
      })
      child.onExit(({ exitCode }) => {
        clearTimeout(timer)
        resolve(exitCode === 0 && data.includes('operon-terminal-ok'))
      })
    })
  })
  assert.equal(result, true, 'Packaged PTY failed')
  assert.deepEqual(errors, [])
  console.log('Packaged desktop started, rendered, answered /api/health, launched a local CLI and opened a terminal.')
} finally {
  await app?.close()
  await rm(profile, { recursive: true, force: true, maxRetries: 5 })
}
