import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isWslDistro, parseWslPath, wslExe } from '@operon/agent-runtime/local-cli'

const run = promisify(execFile)
const commands = { 'claude-code': 'claude', codex: 'codex' }

export function supportsWsl(id: string): id is keyof typeof commands {
  return Object.hasOwn(commands, id)
}

export function readDistros(bytes: Buffer): string[] {
  // wsl.exe emits UTF-16LE on older Windows versions even over a pipe.
  const lines = bytes
    .toString(bytes.includes(0) ? 'utf16le' : 'utf8')
    .split(/\r?\n/)
    .map((s) => s.trim())
  return [...new Set(lines.filter((name) => isWslDistro(name) && !/^docker-desktop(-data)?$/i.test(name)))]
}

export async function installedDistros(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  try {
    const { stdout } = await run(wslExe(), ['--list', '--quiet'], {
      encoding: 'buffer',
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 64 * 1024,
    })
    return readDistros(stdout)
  } catch {
    // WSL is optional. A missing launcher or no installed distros must not
    // prevent native Windows discovery.
    return []
  }
}

const lookup = [
  'export PATH="$PATH:$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin"',
  'p=$(command -v "$1") || p=""',
  'for candidate in "$p" "$HOME/.local/bin/$1" "$HOME/.npm-global/bin/$1" "$HOME/.volta/bin/$1" "$HOME"/.nvm/versions/node/*/bin/"$1"; do',
  '  case "$candidate" in /mnt/[A-Za-z]/*) continue ;; /*) ;; *) continue ;; esac',
  '  if [ -f "$candidate" ] && [ -x "$candidate" ]; then printf "\\n_OPERON_CLI_=%s\\n" "$candidate"; break; fi',
  'done',
].join('\n')

export async function wslCliExists(distro: string, path: string): Promise<boolean> {
  if (!(await installedDistros()).includes(distro)) return false
  try {
    await run(
      wslExe(),
      ['--distribution', distro, '--cd', '~', '--exec', '/bin/sh', '-c', '[ -f "$1" ] && [ -x "$1" ]', 'operon', path],
      { windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 },
    )
    return true
  } catch {
    return false
  }
}

export function readWslCli(distro: string, output: string): string | undefined {
  const path = /^_OPERON_CLI_=(\/[^\r\n\\]+)$/m.exec(output)?.[1]
  if (!path || /^\/mnt\/[a-z]\//i.test(path)) return
  const unc = `\\\\wsl.localhost\\${distro}${path.replaceAll('/', '\\')}`
  if (parseWslPath(unc)?.path === path) return unc
}

// Only an explicit click initiates this probe, because running a command can
// start a stopped distribution. No scripts or credentials are installed there.
export async function discoverWslCli(adapterId: keyof typeof commands, distro: string) {
  if (!(await installedDistros()).includes(distro)) throw new Error('WSL distribution is no longer installed.')
  const { stdout } = await run(
    wslExe(),
    ['--distribution', distro, '--cd', '~', '--exec', '/bin/sh', '-lc', lookup, 'operon', commands[adapterId]],
    { windowsHide: true, timeout: 15_000, maxBuffer: 128 * 1024, encoding: 'utf8' },
  )
  return readWslCli(distro, stdout)
}
