import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type CallToolResult,
  type ListResourcesResult,
  type ListToolsResult,
  type ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js'
import type { OpenArtifactsHostFrame, OpenArtifactsHostResult } from '../../../shared/open-artifacts.js'
import { serveMcpOverHono } from './mcp-http.js'
import {
  answerOpenArtifactsAction,
  openArtifactsViews,
  pendingOpenArtifactsActions,
  subscribeOpenArtifactsActions,
} from '../services/open-artifacts/host-actions.js'
import { OpenArtifactsHarness, type OpenArtifactsHarnessStorage } from '../services/open-artifacts/harness.js'
import {
  BIND_TOOL,
  MCP_APP_EXTENSION,
  MCP_APP_MIME,
  OPERON_SESSION_SCOPED,
  SEARCH_TOOL,
  UpstreamOpenArtifactsMcp,
  callerChatId,
  enhanceResourceReadResult,
  enhanceResourcesListResult,
  enhanceToolsListResult,
  extractMentionItems,
  withCaller,
} from '../services/open-artifacts/upstream-mcp.js'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const localeSchema = z.object({ locale: z.string().min(1).max(35) })

const hostActionResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    status: z.enum(['delivered', 'drafted']).optional(),
    opened: z.boolean().optional(),
  }),
  z.object({
    ok: z.literal(false),
    error: z.string().optional(),
  }),
])

export interface OpenArtifactsMcpDeps {
  upstream: Pick<UpstreamOpenArtifactsMcp, 'request' | 'ensureStarted' | 'instructions'>
  harness: Pick<OpenArtifactsHarness, 'session' | 'bindArtifact' | 'ensureConnected' | 'noteToolCall' | 'workspaceFor'>
}

function jsonToolResult(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
  }
}

export function openArtifactsMcpServer({ upstream, harness }: OpenArtifactsMcpDeps): Server {
  const server = new Server(
    { name: 'open-artifacts', version: '1.0.0' },
    {
      instructions: upstream.instructions,
      capabilities: {
        tools: {},
        resources: {},
        extensions: {
          [MCP_APP_EXTENSION]: { mimeTypes: [MCP_APP_MIME] },
          'openai/mentions': { searchTool: SEARCH_TOOL, searchHint: 'artifacts' },
          [OPERON_SESSION_SCOPED]: {},
        },
      },
    },
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const raw = (await upstream.request('tools/list', {})) as Record<string, unknown>
    return enhanceToolsListResult(raw) as unknown as ListToolsResult
  })

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const raw = (await upstream.request('resources/list', {})) as Record<string, unknown>
    return enhanceResourcesListResult(raw) as unknown as ListResourcesResult
  })

  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    const raw = (await upstream.request('resources/read', { uri: params.uri })) as Record<string, unknown>
    void harness.ensureConnected()
    return enhanceResourceReadResult(raw) as unknown as ReadResourceResult
  })

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const toolName = params.name
    const toolArgs = isRecord(params.arguments) ? params.arguments : {}
    const chatId = callerChatId(params._meta)

    if (toolName === SEARCH_TOOL) {
      const listResult = await upstream.request('tools/call', {
        name: 'Artifact',
        arguments: { action: 'list', scope: 'all' },
      })
      const items = extractMentionItems(listResult, typeof toolArgs.query === 'string' ? toolArgs.query : undefined)
      return jsonToolResult({ items })
    }

    if (toolName === BIND_TOOL) {
      const url = typeof toolArgs.url === 'string' ? toolArgs.url : ''
      const result = await harness.bindArtifact(url, {
        chatId,
        panel: toolArgs.panel === true,
        ...(typeof toolArgs.locale === 'string' ? { locale: toolArgs.locale } : {}),
      })
      return jsonToolResult({ ...result })
    }

    void harness.ensureConnected()
    const note = harness.noteToolCall(chatId, toolArgs)
    try {
      const result = (await upstream.request(
        'tools/call',
        withCaller(
          { name: toolName, arguments: toolArgs, ...(isRecord(params._meta) ? { _meta: params._meta } : {}) },
          { session: harness.session, workspace: harness.workspaceFor(chatId) },
        ),
      )) as CallToolResult
      note.done(result)
      return result
    } catch (error) {
      note.done()
      throw error
    }
  })

  return server
}

export function createOpenArtifactsRuntime(storage?: OpenArtifactsHarnessStorage) {
  const upstream = new UpstreamOpenArtifactsMcp()
  const harness = new OpenArtifactsHarness({ storage })
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    harness.close()
    upstream.close()
  }
  return { upstream, harness, close }
}

export function openArtifactsMcpRoutes(deps: OpenArtifactsMcpDeps) {
  const router = new Hono()
  router.on(['POST', 'GET', 'DELETE'], '/', async (c) => {
    await deps.upstream.ensureStarted().catch(() => {})
    return serveMcpOverHono(c, openArtifactsMcpServer(deps))
  })
  return router
}

export function openArtifactsHostRoutes(deps?: {
  harness: Pick<OpenArtifactsHarness, 'windowConnected' | 'setLocale'>
}) {
  const router = new Hono()
  router.get('/actions/stream', (c) =>
    streamSSE(c, async (stream) => {
      let finish!: () => void
      const closed = new Promise<void>((resolve) => {
        finish = resolve
      })
      stream.onAbort(finish)
      const sync: OpenArtifactsHostFrame = {
        type: 'sync',
        actions: pendingOpenArtifactsActions(),
        views: openArtifactsViews(),
      }
      await stream.writeSSE({ data: JSON.stringify(sync) }).catch(finish)
      const off = subscribeOpenArtifactsActions((frame) => {
        void stream.writeSSE({ data: JSON.stringify(frame) }).catch(finish)
      })
      deps?.harness.windowConnected()
      try {
        await closed
      } finally {
        off()
      }
    }),
  )
  router.post('/locale', async (c) => {
    const parsed = localeSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'Invalid locale' }, 400)
    deps?.harness.setLocale(parsed.data.locale)
    return c.json({ ok: true })
  })
  router.post('/actions/:id', async (c) => {
    const parsed = hostActionResultSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'Invalid Open Artifacts action answer' }, 400)
    const outcome: OpenArtifactsHostResult = parsed.data
    return answerOpenArtifactsAction(c.req.param('id'), outcome)
      ? c.json({ ok: true })
      : c.json({ error: 'This Open Artifacts action already finished' }, 404)
  })
  return router
}
