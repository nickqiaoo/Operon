import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cliInvocation, npmShimTarget, parseWslPath, toWslPath } from './local-cli.js'
import { createRuntime, defineProvider } from './runtime.js'
import { FakeRuntimeProvider } from './testing.js'
import { cleanupTempFiles, convertPrompt } from './providers/codex/message-mapper.js'
import { acquireAppServerClient } from './providers/codex/sdk/client-registry.js'

const ubuntu = String.raw`\\wsl.localhost\Ubuntu-24.04\home\me\.local\bin\claude`

describe('local CLI selection', () => {
  it('keeps Windows paths and arguments literal', () => {
    const file = 'C:\\Program Files\\My Agent\\claude.exe'
    const args = ['--version', 'a & b', '$(echo hello)', '{"path":"foo bar"}']
    const cli = cliInvocation(file, args, {}, 'D:\\repo', 'win32')
    expect(cli).toEqual({ command: file, args, env: {}, cwd: 'D:\\repo' })
  })

  it('reads only the npm entry point, never batch commands', () => {
    const shim = String.raw`C:\Users\A B\AppData\Roaming\npm\codex.cmd`
    expect(npmShimTarget(String.raw`"%_prog%" "%dp0%\node_modules\@openai\codex\bin\codex.js" %*`, shim)).toBe(
      String.raw`C:\Users\A B\AppData\Roaming\npm\node_modules\@openai\codex\bin\codex.js`,
    )
    expect(npmShimTarget(String.raw`"%_prog%" "%dp0%\node_modules\opencode-ai\bin\opencode" %*`, shim)).toBe(
      String.raw`C:\Users\A B\AppData\Roaming\npm\node_modules\opencode-ai\bin\opencode`,
    )
    expect(npmShimTarget('echo %*', shim)).toBeUndefined()
    expect(npmShimTarget(String.raw`"%dp0%\other.bat" %*`, shim)).toBeUndefined()
  })

  it('runs explicit PowerShell scripts by file, leaving execution policy and arguments intact', () => {
    const file = 'C:\\My Tools\\codex.ps1'
    const cli = cliInvocation(file, ['a & b', '$env:HOME'], {}, 'D:\\work', 'win32')
    expect(cli.command).toMatch(/\\powershell\.exe$/i)
    expect(cli.args).toEqual(['-NoLogo', '-NoProfile', '-File', file, 'a & b', '$env:HOME'])
  })

  it.runIf(process.platform === 'win32')('runs an npm launcher with spaces on Windows without cmd.exe', () => {
    const dir = mkdtempSync(join(tmpdir(), 'Operon CLI '))
    try {
      const file = join(dir, 'codex.cmd')
      writeFileSync(file, '@echo off\r\nnode "%~dp0\\cli.cjs" %*\r\n')
      writeFileSync(join(dir, 'cli.cjs'), 'process.stdout.write(process.argv[2])')
      const cli = cliInvocation(file, ['a & "b" %PATH%'], process.env)
      expect(execFileSync(cli.command, cli.args, { env: cli.env, encoding: 'utf8' })).toBe('a & "b" %PATH%')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps WSL local, passes arguments by position and maps the selected workspace', () => {
    const args = ['--mcp-config', '{"path":"a & b"}', '$(echo nope)', 'line\nbreak']
    const cli = cliInvocation(
      ubuntu,
      args,
      {
        CLAUDE_CODE_ENTRYPOINT: 'operon',
        CLAUDE_CODE_OAUTH_TOKEN: 'host-only',
        HOME: 'C:\\Users\\me',
        CODEX_HOME: 'C:\\.codex',
      },
      'D:\\my repo',
      'win32',
    )
    expect(cli.command).toMatch(/\\System32\\wsl\.exe$/i)
    expect(cli.args.slice(0, 5)).toEqual(['--distribution', 'Ubuntu-24.04', '--cd', '/mnt/d/my repo', '--exec'])
    expect(cli.args.slice(-args.length - 1)).toEqual(['/home/me/.local/bin/claude', ...args])
    expect(cli.env.WSLENV).toBe('CLAUDE_CODE_ENTRYPOINT/u')
    expect(cli.cwd).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')(
    'executes the WSL command with literal data and the selected CLI on PATH',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'Operon CLI '))
      try {
        const binary = join(dir, 'claude')
        writeFileSync(binary, '#!/bin/sh\nprintf "%s\\0" "$(command -v claude)" "$@"\n', { mode: 0o755 })
        const file = '\\\\wsl.localhost\\Ubuntu' + binary.replaceAll('/', '\\')
        const args = ['--mcp-config', '{"path":"a & b"}', '$(echo nope)', 'line\nbreak', "a'b"]
        const cli = cliInvocation(file, args, process.env, 'C:\\repo', 'win32')
        const sh = cli.args.indexOf('--exec') + 1
        const output = execFileSync(cli.args[sh], cli.args.slice(sh + 1), { encoding: 'utf8' })
        expect(output.split('\0')).toEqual([binary, ...args, ''])
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )

  it('isolates account caches and keeps an explicit session binding after switching the default', async () => {
    const seen: { path?: string; cache: object }[] = []
    const provider = defineProvider({
      id: 'claude-code',
      info: FakeRuntimeProvider.providerInfo,
      create(ctx) {
        seen.push({ path: ctx.resolveBinary('claude-code'), cache: ctx.shared('account', () => ({})) })
        return new FakeRuntimeProvider()
      },
    })
    const windows = 'C:\\bin\\claude.exe'
    const runtime = createRuntime({ providers: [provider], host: { resolveBinary: () => windows } })
    runtime.provider('claude-code', ubuntu)
    runtime.provider('claude-code')
    runtime.provider('claude-code', ubuntu)
    expect(seen.map((it) => it.path)).toEqual([ubuntu, windows, ubuntu])
    expect(seen[0].cache).toBe(seen[2].cache)
    expect(seen[0].cache).not.toBe(seen[1].cache)
    await runtime.dispose()
  })

  it('accepts both WSL shares and rejects unrelated workspaces', () => {
    expect(parseWslPath(ubuntu)).toEqual({ distro: 'Ubuntu-24.04', path: '/home/me/.local/bin/claude' })
    expect(toWslPath(String.raw`\\wsl$\Debian\home\me\app`, 'debian')).toBe('/home/me/app')
    expect(toWslPath('C:/Users/中文/Work', 'Debian')).toBe('/mnt/c/Users/中文/Work')
    expect(() => toWslPath(ubuntu, 'Debian')).toThrow('not available')
    expect(() => toWslPath(String.raw`\\fileserver\share\project`, 'Debian')).toThrow()
    expect(parseWslPath(String.raw`\\wsl$\--help\bin\codex`)).toBeUndefined()
  })

  it('sends Codex the guest attachment path while keeping the original path for cleanup', () => {
    const msg = {
      role: 'user',
      content: [{ type: 'image', image: new Uint8Array([1]), mediaType: 'image/png' }],
    } as const
    const result = convertPrompt([{ ...msg, content: [...msg.content] }], 'stateless', () => '/mnt/c/tmp/img.png')
    try {
      expect(result.inputs).toContainEqual({ type: 'localImage', path: '/mnt/c/tmp/img.png' })
      expect(result.tempFiles).toHaveLength(1)
      expect(result.tempFiles[0]).toContain('codex-runtime-')
    } finally {
      cleanupTempFiles(result.tempFiles)
    }
  })

  it('isolates the Codex process by installation, including different distributions', () => {
    const files = ['C:\\bin\\codex.exe', ubuntu, ubuntu.replace('Ubuntu-24.04', 'Debian'), ubuntu]
    const leases = files.map((codexPath) => acquireAppServerClient({ codexPath, logger: false }))
    try {
      expect(new Set(leases.map((lease) => lease.client)).size).toBe(3)
      expect(leases[1].client).toBe(leases[3].client)
    } finally {
      leases.forEach((lease) => lease.release())
    }
  })
})
