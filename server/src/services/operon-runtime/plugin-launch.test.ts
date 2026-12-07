import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import electron from 'electron'
import { pluginLaunchConfig } from './plugin-launch.js'

describe('plugin stdio launch', () => {
  it('maps bare node and plugin cwd without rewriting arguments', () => {
    const args = ['./server.js']
    const config = { transport: 'stdio' as const, command: 'node', cwd: '.', args, env: { A: '1' } }
    expect(pluginLaunchConfig(config, '/plugin', '/electron', true)).toEqual({
      ...config,
      command: '/electron',
      cwd: '/plugin',
      env: { A: '1', ELECTRON_RUN_AS_NODE: '1' },
    })
    expect(pluginLaunchConfig({ ...config, cwd: 'bin', command: 'nodejs' }, '/plugin', '/node', false)).toEqual({
      ...config,
      cwd: '/plugin/bin',
      command: 'nodejs',
    })
    expect(pluginLaunchConfig({ transport: 'stdio', command: 'node' }, '/plugin', '/node', false)).toEqual({
      transport: 'stdio',
      command: '/node',
    })
  })
  it('can execute a Node program with the Electron binary (RunAsNode fuse)', () => {
    const binary =
      process.env.OPERON_PACKAGED_EXECUTABLE || (typeof electron === 'string' ? electron : process.execPath)
    expect(
      execFileSync(binary, ['-p', '42'], {
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      }).trim(),
    ).toBe('42')
  }, 65_000)
})
