// Trusted, dependency-free stdio adapter. Only server.mjs is authored by the agent.
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'

const manifest = JSON.parse(await readFile('manifest.json', 'utf8'))
const uri = 'ui://' + manifest.id + '/index.html'
const mimeType = 'text/html;profile=mcp-app'
const resource = {
  uri,
  mimeType,
  name: manifest.name,
  _meta: {
    ui: { csp: { resourceDomains: [], connectDomains: [] } },
    'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' },
  },
}
const tools = [
  {
    name: 'open_app',
    description: 'Open ' + manifest.name,
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {} },
    _meta: {
      ui: { resourceUri: uri, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'global' }, { type: 'thread' }] },
    },
  },
  ...manifest.tools.map(({ visibility, ...tool }) => ({ ...tool, _meta: { ui: { visibility } } })),
]
// Keep stdout exclusively for JSON-RPC, including during module initialization.
console.log = console.info = console.debug = console.error
let backend
let diagnostics
async function call(params) {
  if (!tools.some((tool) => tool.name === params.name)) throw Error('Unknown tool')
  if (params.name === 'open_app') return { name: manifest.name, version: manifest.version }
  if (process.argv[2] === '--preview') diagnostics ??= await import('./preview-logs.mjs')
  backend ??= await import('./server.mjs')
  const value = await backend.callTool(params.name, params.arguments ?? {}, {
    sessionId: params._meta?.['operon/sessionId'],
  })
  return value && typeof value === 'object' && !Array.isArray(value) ? value : { value: value ?? null }
}
async function respond({ method, params }) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: params.protocolVersion,
        serverInfo: { name: manifest.id, version: manifest.version },
        capabilities: { resources: {}, tools: {} },
      }
    case 'ping':
      return {}
    case 'tools/list':
      return { tools }
    case 'resources/list':
      return { resources: [resource] }
    case 'resources/read':
      if (params.uri !== uri) throw Error('Unknown resource')
      return { contents: [{ ...resource, text: await readFile('index.html', 'utf8') }] }
    case 'tools/call': {
      try {
        const structuredContent = await call(params)
        return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent }
      } catch (error) {
        diagnostics?.failure(params.name, error, !backend)
        return { isError: true, content: [{ type: 'text', text: String(error?.message || error) }] }
      }
    }
    default:
      throw Error('Method not found')
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line)
  if (request.id === undefined) continue
  const response = { jsonrpc: '2.0', id: request.id }
  try {
    response.result = await respond(request)
    process.stdout.write(JSON.stringify(response) + '\n')
  } catch (error) {
    process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: error.message } }) + '\n',
    )
  }
}
