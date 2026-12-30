import { existsSync, readFileSync } from 'node:fs'
import { win32 } from 'node:path'

export interface WslPath {
  distro: string
  path: string
}

export function isWslDistro(value: string): boolean {
  return /^[\p{L}\p{N}][\p{L}\p{N}._ -]*$/u.test(value) && !value.endsWith('.') && !value.endsWith(' ')
}

// Keep the saved executable a real, user-readable path. Never stat a WSL UNC
// path during background discovery: the Windows file provider can boot the VM.
export function parseWslPath(value: string | undefined): WslPath | undefined {
  const match = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(\\.*)?$/i.exec(value ?? '')
  if (!match || !isWslDistro(match[1])) return
  const path = (match[2] || '\\').replaceAll('\\', '/')
  if (/[\x00-\x1f]/.test(path) || path.split('/').includes('..')) return
  return { distro: match[1], path }
}

export function toWslPath(value: string, distro: string): string {
  const unc = parseWslPath(value)
  if (unc && unc.distro.toLowerCase() === distro.toLowerCase()) return unc.path
  if (/^\/(?!\/)/.test(value)) return value
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(value)
  if (drive) return `/mnt/${drive[1].toLowerCase()}/${drive[2].replaceAll('\\', '/')}`
  throw new Error(
    `This path is not available in WSL (${distro}): ${value}. Select a local drive or a folder in this distribution.`,
  )
}

export function wslExe(): string {
  return win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe')
}

export interface CliInvocation {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  cwd?: string
}

// npm's Windows shim cannot be passed to spawn(), and running a prompt,
// MCP JSON or a path through cmd.exe would interpret shell metacharacters.
// Read only the entry point from the shim. Never evaluate the batch program.
export function npmShimTarget(source: string, file: string): string | undefined {
  const target = /"(?:%dp0%|%~dp0)[\\/]([^"%\r\n]+)"\s+%\*/i.exec(source)?.[1]
  if (!target) return
  // Some npm CLIs (e.g. opencode) use an extensionless Node entry point.
  const ext = win32.extname(target)
  if (ext ? !/^\.(?:[cm]?js|exe)$/i.test(ext) : !/^(?:\.{1,2}[\\/])*node_modules[\\/]/i.test(target)) return
  return win32.resolve(win32.dirname(file), target)
}

export function nativeCliEntry(file: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return file
  const target = npmShimTarget(readFileSync(file, 'utf8'), file)
  if (!target || !existsSync(target))
    throw new Error('Select the CLI executable or an npm-generated .cmd launcher: ' + file)
  return target
}

export function cliInvocation(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd?: string,
  platform: NodeJS.Platform = process.platform,
): CliInvocation {
  const wsl = platform === 'win32' && parseWslPath(file)
  if (wsl) {
    const dir = cwd ? toWslPath(cwd, wsl.distro) : '~'
    // Keep the distribution's HOME, credentials, PATH and toolchain. WSLENV
    // normally excludes all Windows variables, including SDK protocol flags.
    // Explicit names only. CLAUDE_CODE_* also includes Windows OAuth tokens.
    const keys = [
      'CLAUDE_CODE_ENTRYPOINT',
      'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION',
      'CLAUDE_CODE_DISABLE_AUTO_MEMORY',
      'CLAUDE_CODE_ARGS_FROM_ENV',
      'CLAUDE_AGENT_SDK_VERSION',
      'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
      'MCP_TIMEOUT',
      'NO_COLOR',
    ].filter((key) => env[key] !== undefined)
    const wslEnv = [env.WSLENV, ...keys.map((key) => key + '/u')].filter(Boolean).join(':')
    return {
      command: wslExe(),
      args: [
        '--distribution',
        wsl.distro,
        '--cd',
        dir,
        '--exec',
        '/bin/sh',
        '-c',
        'export PATH="${1%/*}:$HOME/.local/bin:$PATH"; exec "$@"',
        'operon',
        wsl.path,
        ...args,
      ],
      env: { ...env, WSLENV: wslEnv },
    }
  }

  if (platform === 'win32' && /\.ps1$/i.test(file)) {
    const command = win32.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    return { command, args: ['-NoLogo', '-NoProfile', '-File', file, ...args], env, cwd }
  }
  const entry = nativeCliEntry(file, platform)
  if (/\.[cm]?js$/i.test(entry) || (entry !== file && !win32.extname(entry))) {
    // Packaged Operon can run an npm entry point even when Node is not on
    // the GUI's PATH. Without RunAsNode, this would open another window.
    // Commander-based CLIs otherwise miscount Electron's argv prefix.
    const init = process.versions.electron
      ? ['--import', 'data:text/javascript,' + encodeURIComponent('try{delete process.versions.electron}catch{}')]
      : []
    return {
      command: process.execPath,
      args: [...init, entry, ...args],
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      cwd,
    }
  }
  return { command: entry, args, env, cwd }
}
