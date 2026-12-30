import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { zipSync, strToU8 } from 'fflate'
import { expect, it, vi } from 'vitest'

it('installs verified packages and runs them, updates in place, and uninstalls completely', async () => {
  const home = await mkdtemp(join(tmpdir(), 'app-market-'))
  vi.stubEnv('OPERON_HOME', home)
  vi.stubEnv('OPERON_DATA_DIR', join(home, 'data'))
  vi.stubEnv('OPERON_DEV', '1')
  const manifest = {
    id: 'example',
    name: 'Example',
    kind: 'mcp-app',
    version: '1.0',
    description: 'Test',
    skills: 'skills',
  }
  const zip = Buffer.from(
    zipSync({
      'manifest.json': strToU8(JSON.stringify(manifest)),
      '.mcp.json': strToU8(
        JSON.stringify({ mcpServers: { example: { command: 'node', cwd: '.', args: ['server.js'] } } }),
      ),
      'skills/example/SKILL.md': strToU8('---\nname: example\ndescription: Test skill\n---\n'),
    }),
  )
  const entry = {
    ...manifest,
    sha256: createHash('sha256').update(zip).digest('hex'),
    size: zip.length,
    file: 'example.zip',
  }
  let valid = false
  let catalog = entry
  let bytes = zip
  const http = createServer((req, res) =>
    res.end(
      req.url === '/index.json'
        ? JSON.stringify({ extensions: [catalog] })
        : valid
          ? bytes
          : Buffer.alloc(bytes.length),
    ),
  )
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string') throw Error('Missing test port')
  vi.stubEnv('OPERON_APP_EXTENSION_MARKET_URL', 'http://127.0.0.1:' + address.port)
  try {
    const { changeAppExtension, installedAppExtensions } = await import('./app-extensions.js')
    const { listPlugins, pluginManager } = await import('./plugins.js')
    await expect(changeAppExtension('../outside', 'uninstall')).rejects.toThrow()
    await expect(changeAppExtension('example', 'install')).rejects.toThrow(/verification/)
    expect(await installedAppExtensions()).toEqual([])
    expect(pluginManager.get('example')).toBeUndefined()
    valid = true
    await changeAppExtension('example', 'install')
    expect(await installedAppExtensions()).toMatchObject([{ id: 'example', loaded: true }])
    expect(pluginManager.get('example')?.enabled).toBe(true)
    expect(pluginManager.pluginSkillRoots().some((r) => r.plugin?.id === 'example')).toBe(true)
    const { listPluginMcpMounts } = await import('./plugin-mcp.js')
    expect(pluginManager.mcpServerConfigs()['plugin-example:example']?.url).toContain('/api/mcp-gateway/plugin_example')
    expect(listPluginMcpMounts()).toContainEqual(expect.objectContaining({ name: 'plugin_example', kind: 'gateway' }))
    expect((await listPlugins()).some((p) => p.id === 'example')).toBe(true)
    expect((await listPlugins()).some((p) => p.id === 'canvas-workflow')).toBe(true)
    // A newer catalog build replaces the running one and drops the old package.
    const oldRoot = pluginManager.get('example')?.root
    const next = { ...manifest, version: '1.1' }
    bytes = Buffer.from(
      zipSync({
        'manifest.json': strToU8(JSON.stringify(next)),
        '.mcp.json': strToU8(
          JSON.stringify({ mcpServers: { example: { command: 'node', cwd: '.', args: ['server.js'] } } }),
        ),
      }),
    )
    catalog = {
      ...next,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
      file: 'example-2.zip',
    }
    await changeAppExtension('example', 'install')
    expect(await installedAppExtensions()).toMatchObject([{ id: 'example', version: '1.1', loaded: true }])
    expect(pluginManager.get('example')?.root).not.toBe(oldRoot)
    const { existsSync } = await import('node:fs')
    expect(existsSync(oldRoot!)).toBe(false)
    await changeAppExtension('example', 'uninstall')
    expect(pluginManager.get('example')).toBeUndefined()
    expect(listPluginMcpMounts().some((m) => m.name === 'plugin_example')).toBe(false)
    expect(await installedAppExtensions()).toEqual([])
  } finally {
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
