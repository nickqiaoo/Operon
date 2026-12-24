import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { Hono } from 'hono'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { OPERON_SESSION_META } from '../../../shared/mcp-apps.js'
import { creatorAssets } from '../services/operon-runtime/builtin-creator.js'
import { appId, appPage, draftArgs } from '../services/mcp-apps/creator-package.js'
import { logLevels, maxLogEntries } from '../services/mcp-apps/creator-logs.js'
import {
  callPreview,
  closePreview,
  currentPreview,
  draftFor,
  installPreview,
  latestPreview,
  previewApp,
  restoreCreatedApp,
  showPreview,
  startDraft,
  type CreatorStorage,
} from '../services/mcp-apps/creator.js'
import { serveMcpOverHono } from './mcp-http.js'

const home = {
  uri: 'ui://app-creator/home.html',
  name: 'App Creator',
  mimeType: 'text/html;profile=mcp-app',
  _meta: { ui: { csp: {} }, 'openai/ui': { availableDisplayModes: ['fullscreen'] } },
}
const id = { type: 'string', description: 'Lowercase kebab-case app id, up to 28 characters.' }
const args = z.object({ id: appId })
const logArgs = args.extend({
  level: z.enum(logLevels).optional(),
  limit: z.number().int().min(1).max(maxLogEntries).default(20),
})
const chat = z.number().int().positive()

function command(name: string, description: string, extra: Record<string, object> = {}, required: string[] = []): Tool {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties: { id, ...extra }, required: ['id', ...required] },
    _meta: { ui: { visibility: ['model'] } },
  }
}

const tools: Tool[] = [
  {
    name: 'creator_home',
    description: 'Start a new app in a local chat.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    _meta: { ui: { visibility: ['app'], resourceUri: home.uri }, 'openai/ui': { entrypoints: [{ type: 'global' }] } },
  },
  command(
    'app_create',
    'Create or continue an MCP App. Reuse this chat’s draft, otherwise copy the installed app or start from a template. Read the app-creator skill first.',
    {
      name: { type: 'string', description: 'Required only for a new app.', minLength: 1, maxLength: 80 },
      description: { type: 'string', description: 'Optional description for a new app.', maxLength: 400 },
    },
  ),
  command(
    'app_preview',
    'Open this chat’s live preview. Backend execution requires approval. Test the UI with CUA on mcpapps.',
  ),
  command('app_reload', 'Restart the preview. A changed backend requires approval. Reacquire the mcpapps tab in CUA.'),
  {
    ...command(
      'app_logs',
      'Read recent server logs for this preview without running code. Use CUA on mcpapps for the UI.',
      {
        level: { type: 'string', enum: logLevels, description: 'Only this level. Omit for all levels.' },
        limit: { type: 'integer', minimum: 1, maximum: maxLogEntries, default: 20 },
      },
    ),
    annotations: { readOnlyHint: true },
  },
  command(
    'app_call',
    'Test a model-visible tool on this preview.',
    { tool: { type: 'string' }, arguments: { type: 'object' } },
    ['tool'],
  ),
  command(
    'app_install',
    'Request permission to add this preview to Apps or update the installed version. Only on user request.',
  ),
]
const result = (value: Record<string, unknown>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  structuredContent: value,
})

export function creatorMcpServer(storage: CreatorStorage) {
  const server = new Server({ name: 'app-creator', version: '1.0.0' }, { capabilities: { tools: {}, resources: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [home] }))
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    if (params.uri !== home.uri) throw Error('Unknown App Creator resource.')
    const read = (file: string) => readFile(join(creatorAssets(), 'home', file), 'utf8')
    const text = await appPage(home.name, await read('index.html'), await read('style.css'), await read('app.js'))
    return { contents: [{ ...home, text }] }
  })
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    try {
      if (params.name === 'creator_home') return result({})
      const chatId = chat.safeParse(params._meta?.[OPERON_SESSION_META])
      if (!chatId.success) throw Error('Use App Creator from a local project conversation.')
      const { id } = args.parse(params.arguments)
      const draft = await draftFor(storage, chatId.data, id)
      switch (params.name) {
        case 'app_create':
          return result(await startDraft(draft, draftArgs.parse(params.arguments)))
        case 'app_preview':
        case 'app_reload': {
          const info = await previewApp(draft, params.name === 'app_reload' ? 'reload' : 'preview', extra.signal)
          return result(await showPreview(draft.chatId, info, extra.signal))
        }
        case 'app_logs': {
          const input = logArgs.parse(params.arguments)
          const preview = await latestPreview(draft)
          return result(await preview.logs.read(input))
        }
        case 'app_call': {
          const input = args
            .extend({ tool: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) })
            .parse(params.arguments)
          return await callPreview(draft, input.tool, input.arguments, extra.signal)
        }
        case 'app_install':
          return result(await installPreview(currentPreview(draft.chatId, id), 'agent', extra.signal))
        default:
          throw Error('Unknown App Creator tool.')
      }
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof Error ? error.message : 'App Creator request failed.' }],
      }
    }
  })
  return server
}

export function creatorRoutes(storage: CreatorStorage) {
  const router = new Hono()
  router.on(['POST', 'GET', 'DELETE'], '/', (c) => serveMcpOverHono(c, creatorMcpServer(storage)))
  return router
}

/** Desktop host controls live outside the generated webview and are not MCP tools. */
export function creatorPanelRoutes() {
  const router = new Hono()
  router.post('/:action', async (c) => {
    try {
      const action = z.enum(['refresh', 'install', 'close', 'restore']).parse(c.req.param('action'))
      const body: unknown = await c.req.json()
      if (action === 'restore') {
        const { id, revision } = args.extend({ revision: z.string().uuid() }).parse(body)
        return c.json(await restoreCreatedApp(id, revision))
      }
      const { chatId, id, runtimeName } = args.extend({ chatId: chat, runtimeName: z.string().min(1) }).parse(body)
      if (action === 'close') {
        await closePreview(chatId, id, runtimeName)
        return c.json({ ok: true })
      }
      const preview = currentPreview(chatId, id, runtimeName)
      return c.json(
        action === 'install' ? await installPreview(preview, 'button') : await previewApp(preview.draft, 'watch'),
      )
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : 'App Creator request failed.' }, 400)
    }
  })
  return router
}
