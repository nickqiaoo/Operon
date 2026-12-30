import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readDistros, readWslCli, supportsWsl } from './wsl-discovery.js'

describe('WSL discovery', () => {
  it.each(['utf8', 'utf16le'] as const)('reads %s output, skipping Docker, flags and duplicates', (encoding) => {
    const output = '\ufeffUbuntu-24.04\r\nDebian\r\n\r\ndocker-desktop\r\nUbuntu-24.04\r\n--help\r\n'
    expect(readDistros(Buffer.from(output, encoding))).toEqual(['Ubuntu-24.04', 'Debian'])
  })
  it('ignores shell startup output and Windows installations leaking through PATH', () => {
    expect(readWslCli('Ubuntu', 'welcome\n_OPERON_CLI_=/home/张 三/.local/bin/claude\r\n')).toBe(
      String.raw`\\wsl.localhost\Ubuntu\home\张 三\.local\bin\claude`,
    )
    expect(readWslCli('Ubuntu', '_OPERON_CLI_=/mnt/c/Users/me/AppData/Roaming/npm/codex')).toBeUndefined()
    expect(readWslCli('Ubuntu', 'not found')).toBeUndefined()
    expect(readWslCli('Ubuntu', '_OPERON_CLI_=/home/../bin/claude')).toBeUndefined()
  })
  it.runIf(process.platform === 'win32')(
    'finds native executables and npm shims without touching a WSL PATH entry',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'Operon Windows CLI '))
      try {
        const files = [join(dir, 'claude.exe'), join(dir, 'claude.cmd')]
        for (const file of files) await writeFile(file, 'fixture')
        vi.stubEnv('PATH', '"' + dir + '";' + dir + ';' + String.raw`\\wsl.localhost\Missing\usr\bin`)
        vi.stubEnv('PATHEXT', '.EXE;.CMD')
        const { findNativeCliPaths, getCliPathInfo } = await import('./bundled-cli-paths.js')
        expect(findNativeCliPaths('claude-code').slice(0, 2)).toEqual(files)
        expect(getCliPathInfo('claude-code')).toMatchObject({
          windows: true,
          available: true,
          source: 'auto',
          resolvedPath: files[0],
        })
      } finally {
        vi.unstubAllEnvs()
        await rm(dir, { recursive: true, force: true })
      }
    },
  )

  it('offers only providers with WSL session and MCP handling', () => {
    expect(['claude-code', 'codex', 'opencode', '__proto__'].filter(supportsWsl)).toEqual(['claude-code', 'codex'])
  })
})
