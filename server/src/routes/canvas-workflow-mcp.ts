import { Hono } from 'hono'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { serveMcpOverHono } from './mcp-http.js'
import { canvasWorkflowRoutes } from './canvas-workflow.js'
import { canvasAssets } from '../services/operon-runtime/builtin-canvas.js'
import { getProviders, getProviderModels } from '../services/ai/providers.js'
import { decideApproval } from '../services/canvas-workflow/approvals.js'
import { MAX_APP_NODE_CONCURRENCY, DEFAULT_APP_NODE_CONCURRENCY } from '../services/canvas-workflow/limits.js'
import { runFromApp } from '../services/canvas-workflow/app-run.js'
import type { CombinedStorage } from '../services/canvas-workflow/index.js'
import type { StorageAdapter } from '../storage/interface.js'
import { record } from '../../../shared/mcp-apps.js'

const uri = 'ui://canvas-workflow/app.html'
const mimeType = 'text/html;profile=mcp-app'
const metadata = {
  ui: { csp: { resourceDomains: [], connectDomains: [] } },
  'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'] },
}
const prefs = z.object({
  providerId: z.string(),
  modelId: z.string(),
  maxConcurrency: z.number().int().min(1).max(MAX_APP_NODE_CONCURRENCY),
  approvalDefault: z.enum(['ask', 'reject']),
})
const initial = { providerId: '', modelId: '', maxConcurrency: DEFAULT_APP_NODE_CONCURRENCY, approvalDefault: 'ask' }
const key = 'mcp-app:canvas-workflow:settings'
const settingsSchema = {
  type: 'object',
  properties: {
    providerId: { type: 'string', title: 'Default AI provider' },
    modelId: { type: 'string', title: 'Default AI model' },
    maxConcurrency: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_APP_NODE_CONCURRENCY,
      title: 'Concurrent nodes per graph',
    },
    approvalDefault: { type: 'string', enum: ['ask', 'reject'], title: 'Default approval policy' },
  },
}
const integer = { type: 'integer', minimum: 1 },
  string = { type: 'string' },
  graph = { type: 'array', items: { type: 'object' } }
type Fields = Record<string, unknown>
function tool(
  name: string,
  description: string,
  properties: Record<string, object> = {},
  required: string[] = [],
  opts: { app?: boolean; view?: boolean; entry?: 'global' | 'thread'; read?: boolean } = {},
): Tool {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required },
    annotations: { readOnlyHint: !!opts.read },
    _meta: {
      ui: { ...(opts.view || opts.entry ? { resourceUri: uri } : {}), ...(opts.app ? { visibility: ['app'] } : {}) },
      ...(opts.entry ? { 'openai/ui': { entrypoints: [{ type: opts.entry }] } } : {}),
    },
  }
}
const graphFields = { name: string, description: string, workspaceId: integer, nodes: graph, edges: graph }
const tools: Tool[] = [
  tool('workflow_create', 'Create a validated canvas workflow graph.', graphFields, ['name', 'nodes', 'edges'], {
    view: true,
  }),
  tool('workflow_update', 'Update a canvas workflow graph.', { id: integer, ...graphFields }, ['id'], { view: true }),
  tool('workflow_get', 'Read a workflow graph by id.', { id: integer }, ['id'], { read: true }),
  tool('workflow_open', 'Open the canvas for a workflow.', { id: integer }, ['id'], { view: true, read: true }),
  tool(
    'workflow_run',
    'Run a workflow and collect missing inputs or approval.',
    { id: integer, inputs: { type: 'object', additionalProperties: string } },
    ['id'],
    { view: true },
  ),
  tool('workflow_run_status', 'Inspect a run by runId.', { runId: integer }, ['runId'], { read: true, view: true }),
  tool('workflow_list', 'Browse workflows and recent runs.', {}, [], { app: true, entry: 'global', read: true }),
  tool('workflow_editor', 'Open the workflow panel.', {}, [], { app: true, entry: 'thread', read: true }),
  tool(
    'workflow_save_graph',
    'Save edited nodes and edges.',
    { id: integer, nodes: graph, edges: graph, expectedVersion: integer },
    ['id', 'nodes', 'edges'],
    { app: true },
  ),
  tool('workflow_run_list', 'Read recent runs.', { id: integer }, ['id'], { app: true, read: true }),
  {
    ...tool('workflow_settings', 'Read workflow defaults.', {}, [], { app: true, read: true }),
    outputSchema: {
      type: 'object',
      required: ['values', 'schema'],
      properties: {
        values: settingsSchema,
        schema: {
          type: 'object',
          properties: { type: { const: 'object' }, properties: { type: 'object' } },
          required: ['type', 'properties'],
        },
      },
    },
  },
  tool('workflow_update_settings', 'Update workflow defaults.', { set: { type: 'object' } }, ['set'], { app: true }),
  tool('workflow_search', 'Find workflows and recent runs.', { query: string }, ['query'], { app: true, read: true }),
  tool('workflow_callers', 'Find calling workflows.', { id: integer }, ['id'], { app: true, read: true }),
  tool('workflow_providers', 'List AI agents for the node editor.', {}, [], { app: true, read: true }),
  tool('workflow_models', 'List models for an AI agent.', { providerId: string }, ['providerId'], {
    app: true,
    read: true,
  }),
  tool(
    'workflow_decide',
    'Answer a waiting approval node.',
    { runId: integer, nodeId: string, approved: { type: 'boolean' } },
    ['runId', 'nodeId', 'approved'],
    { app: true },
  ),
  tool('workflow_child_runs', 'Find child runs.', { runId: integer }, ['runId'], { app: true, read: true }),
]
const call = CallToolRequestSchema.extend({
  params: CallToolRequestSchema.shape.params.extend({
    requestState: z.unknown().optional(),
    inputResponses: z.record(z.string(), z.unknown()).optional(),
  }),
})
const idSchema = z.number().int().positive()
const node = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    type: z.enum([
      'input',
      'template',
      'ai',
      'ai-session',
      'approval',
      'if',
      'shell',
      'http',
      'code',
      'end',
      'iteration',
      'loop',
      'subworkflow',
    ]),
    position: z.object({ x: z.number(), y: z.number() }),
    data: z.record(z.string(), z.unknown()),
  })
  .passthrough()
const edge = z.object({ id: z.string().min(1), source: z.string(), target: z.string() }).passthrough()
const graphInput = z.object({
  name: z.string().trim().min(1),
  workspaceId: idSchema.optional(),
  description: z.string().optional(),
  nodes: z.array(node),
  edges: z.array(edge),
})
/** A saved App graph must also be traversable by the native canvas and execution engine. */
function validateConnections({ nodes, edges }: z.infer<typeof graphInput>) {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const outgoing = new Map(nodes.map((n) => [n.id, new Set<string>()]))
  const incoming = new Map(nodes.map((n) => [n.id, 0]))
  if (byId.size !== nodes.length || new Set(edges.map((e) => e.id)).size !== edges.length)
    throw Error('Node and edge ids must be unique')
  for (const edge of edges) {
    const targets = outgoing.get(edge.source)
    if (!targets || !byId.has(edge.target)) throw Error('Unknown edge endpoint: ' + edge.id)
    if (!targets.has(edge.target)) {
      targets.add(edge.target)
      incoming.set(edge.target, incoming.get(edge.target)! + 1)
    }
  }
  for (const node of nodes) {
    if (node.type !== 'ai-session') continue
    const parent = byId.get(String(node.data.parentNodeId))
    if (!parent || !['ai', 'ai-session'].includes(parent.type) || !outgoing.get(parent.id)?.has(node.id))
      throw Error('Session node ' + node.name + ' needs an edge from its parent AI node')
  }
  const ready = nodes.filter((n) => incoming.get(n.id) === 0).map((n) => n.id)
  for (const id of ready) {
    for (const next of outgoing.get(id)!) {
      const count = incoming.get(next)! - 1
      incoming.set(next, count)
      if (!count) ready.push(next)
    }
  }
  if (ready.length !== nodes.length) throw Error('Workflow edges must form an acyclic graph')
}
const result = (data: Fields) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  structuredContent: data,
})
export function canvasWorkflowMcpServer(storage: CombinedStorage & StorageAdapter) {
  const routes = canvasWorkflowRoutes(storage)
  const server = new Server(
    { name: 'canvas-workflow', version: '1.0.0' },
    {
      capabilities: {
        tools: {},
        resources: {},
        extensions: {
          'openai/settings': { readTool: 'workflow_settings', updateTool: 'workflow_update_settings' },
          'openai/mentions': { searchTool: 'workflow_search' },
        },
      },
    },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }))
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [{ uri, name: 'Canvas workflow', mimeType, _meta: metadata }],
  }))
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    if (params.uri !== uri) throw Error('Unknown workflow resource')
    return {
      contents: [
        { uri, mimeType, text: await readFile(join(canvasAssets(), 'ui/index.html'), 'utf8'), _meta: metadata },
      ],
    }
  })
  server.setRequestHandler(call, async ({ params }, extra) => {
    try {
      const { name } = params,
        args = params.arguments ?? {}
      const settings = prefs.parse(storage.get(key) ?? initial)
      const list = () =>
        storage
          .listCanvasWorkflows()
          .map(({ id, name, description, updatedAt, lastRun, nodes }) => ({
            id,
            name,
            description,
            updatedAt,
            lastRun,
            nodeCount: nodes.length,
          }))
      const recent = () => storage.listRecentCanvasRuns(20)
      switch (name) {
        case 'workflow_settings':
          return result({ values: settings, schema: settingsSchema })
        case 'workflow_update_settings': {
          const set = prefs.partial().strict().parse(args.set)
          const values = { ...settings, ...set }
          storage.set(key, values)
          return result({ values })
        }
        case 'workflow_list':
        case 'workflow_editor':
          return result({ view: name, workflows: list(), runs: recent() })
        case 'workflow_search': {
          const q = z.string().parse(args.query).toLowerCase()
          const items = [
            ...list().map((w) => ({ name: w.name, uri: 'workflow://workflows/' + w.id })),
            ...recent().map((r) => ({ name: 'Run ' + r.id + ' · ' + r.status, uri: 'workflow://runs/' + r.id })),
          ]
          return result({
            items: items
              .filter((x) => x.name.toLowerCase().includes(q))
              .slice(0, 30)
              .map((x) => ({ ...x, type: 'resource_link' })),
          })
        }
        case 'workflow_create':
        case 'workflow_update':
        case 'workflow_save_graph': {
          const create = name === 'workflow_create'
          const id = create ? undefined : idSchema.parse(args.id)
          const previous = id ? storage.getCanvasWorkflow(id) : undefined
          if (!create && !previous) throw Error('Unknown workflow')
          if (
            name === 'workflow_save_graph' &&
            args.expectedVersion !== undefined &&
            args.expectedVersion !== previous?.updatedAt
          )
            throw Error('The workflow changed. Reopen it before saving.')
          const data = graphInput.parse({ ...previous, ...args })
          validateConnections(data)
          for (const n of data.nodes)
            if (n.type === 'ai') {
              n.data.providerId ||= settings.providerId
              n.data.modelId ||= settings.modelId
            }
          const res = await routes.request(create ? '/' : '/' + id, {
            method: create ? 'POST' : 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(data),
          })
          const saved = record(await res.json())
          if (!res.ok || !saved) throw Error(String(saved?.error ?? 'Invalid workflow'))
          return result(saved)
        }
        case 'workflow_get':
        case 'workflow_open': {
          const workflow = storage.getCanvasWorkflow(idSchema.parse(args.id))
          if (!workflow) throw Error('Unknown workflow')
          return result({ workflow })
        }
        case 'workflow_run_list':
          return result({ runs: storage.listCanvasRuns(idSchema.parse(args.id), 20) })
        case 'workflow_child_runs':
          return result({ runs: storage.listCanvasChildRuns(idSchema.parse(args.runId)) })
        case 'workflow_providers':
          return result({
            providers: getProviders()
              .filter((p) => p.available)
              .map((p) => ({ id: p.id, label: p.label, logo: '' })),
          })
        case 'workflow_models':
          return result({ ...(await getProviderModels(z.string().parse(args.providerId))) })
        case 'workflow_decide': {
          if (
            !decideApproval(idSchema.parse(args.runId), z.string().parse(args.nodeId), {
              approved: z.boolean().parse(args.approved),
            })
          )
            throw Error('This node is no longer waiting')
          return result({ success: true })
        }
        case 'workflow_callers':
          return result(record(await (await routes.request('/' + idSchema.parse(args.id) + '/callers')).json()) ?? {})
        case 'workflow_run_status': {
          const run = storage.getCanvasRun(idSchema.parse(args.runId))
          if (!run) throw Error('Unknown run')
          return result({ run })
        }
        case 'workflow_run': {
          const value = await runFromApp(
            storage,
            idSchema.parse(args.id),
            z.record(z.string(), z.string()).parse(args.inputs ?? {}),
            params.requestState,
            params.inputResponses,
            settings,
            extra.signal,
          )
          return 'resultType' in value ? value : result(value)
        }
        default:
          throw Error('Unknown workflow tool')
      }
    } catch (e) {
      return {
        isError: true,
        content: [{ type: 'text', text: e instanceof Error ? e.message : 'Workflow request failed' }],
      }
    }
  })
  return server
}
export function canvasWorkflowMcpRoutes(storage: CombinedStorage & StorageAdapter) {
  const router = new Hono()
  router.on(['POST', 'GET', 'DELETE'], '/', (c) => serveMcpOverHono(c, canvasWorkflowMcpServer(storage)))
  return router
}
