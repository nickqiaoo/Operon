// Temporary local package with the upstream stdio server and an isolated registry.
import assert from 'node:assert/strict'
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { LocalEnvironment } from 'operon-agents'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { OperonPluginManager } from '../../server/src/services/operon-runtime/codex-plugin-apps.js'
const checkout = resolve(process.argv[2])
const electron = process.argv[3]
const temp = await mkdtemp(join(tmpdir(), 'operon-m0-'))
try {
  const root = join(temp, 'drawio')
  const home = join(temp, 'home')
  await mkdir(home)
  await cp(join(checkout, 'mcp-app-server/openai-plugin'), root, { recursive: true })
  for (const file of ['LICENSE', 'mcp-app-server', 'shared', 'shape-search']) {
    await cp(join(checkout, file), join(root, file), { recursive: true, verbatimSymlinks: true })
  }
  const args = ['mcp-app-server/src/index.js', '--stdio']
  await writeFile(
    join(root, '.mcp.json'),
    JSON.stringify({ mcpServers: { drawio: { command: 'node', args, cwd: root } } }),
  )
  const manager = () => new OperonPluginManager({ environment: new LocalEnvironment(home), homeDir: home })
  const installed = await manager().install(root)
  assert.equal(installed.state, 'ok')
  const fresh = manager()
  await fresh.load()
  const [entry] = fresh.mcpServerExports(() => false)
  assert.equal(fresh.get(installed.id)?.root, root)
  assert.deepEqual({ ...entry.config, enabled: true }, fresh.mcpServerConfigs()[entry.runtimeName])
  console.log(installed.id, installed.state, entry.runtimeName, entry.config.command)
  for (const command of ['node', electron]) {
    const client = new Client({ name: 'm0', version: '0' })
    const transport = new StdioClientTransport({
      command,
      args: entry.config.args,
      cwd: entry.config.cwd,
      env: { PATH: '/nonexistent', ...(command === electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    })
    try {
      if (command === 'node') {
        await assert.rejects(client.connect(transport), { code: 'ENOENT' })
        console.log('bare node ENOENT')
      } else {
        await client.connect(transport)
        const { tools } = await client.listTools()
        assert.ok(tools.length)
        console.log(tools.length, tools[0].name)
        const { resources } = await client.listResources()
        const { contents } = await client.readResource({ uri: resources[0].uri })
        console.log(resources[0].uri, contents[0].mimeType)
      }
    } finally {
      await client.close()
    }
  }
} finally {
  await rm(temp, { recursive: true, force: true })
}
