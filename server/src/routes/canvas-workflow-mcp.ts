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
import { canvasWorkflowRoutes, validateCanvasGraph } from './canvas-workflow.js'
import { canvasAssets, canvasPluginId } from '../services/operon-runtime/builtin-canvas.js'
import { requestAppCall } from '../services/mcp-apps/app-calls.js'
import { getProviders, getProviderModels } from '../services/ai/providers.js'
import { decideApproval } from '../services/canvas-workflow/approvals.js'
import { MAX_APP_NODE_CONCURRENCY, DEFAULT_APP_NODE_CONCURRENCY } from '../services/canvas-workflow/limits.js'
import { runFromApp } from '../services/canvas-workflow/app-run.js'
import type { CombinedStorage } from '../services/canvas-workflow/index.js'
import type { StorageAdapter } from '../storage/interface.js'
import type { CanvasNode, CanvasEdge } from '../types/canvas-workflow.js'
import {
  CANVAS_EDIT_NODE_TYPES,
  canvasApplySchema,
  canvasEditArgs,
  canvasReadArgs,
  canvasSnapshotSchema,
} from '../../../shared/canvas-ops.js'
import { OPERON_CHAT_META, record } from '../../../shared/mcp-apps.js'

const uri = 'ui://canvas-workflow/app.html'
const mimeType = 'text/html;profile=mcp-app'
const metadata = {
  ui: { csp: { resourceDomains: [], connectDomains: [] } },
  'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' },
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
  opts: { app?: boolean; model?: boolean; view?: boolean; entry?: 'global' | 'thread'; read?: boolean } = {},
): Tool {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, required },
    annotations: { readOnlyHint: !!opts.read },
    _meta: {
      ui: {
        ...(opts.view || opts.entry ? { resourceUri: uri } : {}),
        ...(opts.app ? { visibility: ['app'] } : opts.model ? { visibility: ['model'] } : {}),
      },
      ...(opts.entry ? { 'openai/ui': { entrypoints: [{ type: opts.entry }] } } : {}),
    },
  }
}
const graphFields = { name: string, description: string, nodes: graph, edges: graph }
const tools: Tool[] = [
  tool(
    'workflow_create',
    "Create a canvas workflow graph in the current chat's project. Returns the workflow and its version.",
    graphFields,
    ['name', 'nodes', 'edges'],
    {
      view: true,
    },
  ),
  tool(
    'workflow_update',
    'Replace a workflow graph. Pass baseVersion = the version from the latest workflow_create, workflow_get or workflow_update result. If the workflow changed since then, nothing is saved and the result contains the current workflow and version: apply your change to that and call again.',
    { id: integer, baseVersion: integer, ...graphFields },
    ['id', 'baseVersion'],
    { view: true },
  ),
  tool('workflow_get', 'Read a workflow graph and its version by id.', { id: integer }, ['id'], { read: true }),
  tool('workflow_open', 'Open the canvas for a workflow.', { id: integer }, ['id'], { view: true, read: true }),
  tool(
    'workflow_run',
    'Run a workflow and collect missing inputs or approval.',
    { id: integer, inputs: { type: 'object', additionalProperties: string } },
    ['id'],
    { view: true },
  ),
  tool('workflow_run_status', 'Inspect a run by runId.', { runId: integer }, ['runId'], { read: true, view: true }),
  tool(
    'canvas_get',
    "Read the workflow open in this chat's canvas panel, including edits the user hasn't saved yet: nodes, edges, the selected node, the last run's node statuses and validation errors. Pass workflowId to open that workflow in the panel first.",
    { workflowId: integer },
    [],
    { model: true, read: true },
  ),
  {
    ...tool(
      'canvas_edit',
      "Edit a workflow live in this chat's canvas panel; the user watches each step. Ops run in order; if any op is invalid, nothing changes. add_node creates a node (type is required; id, name, data, position and parentId are optional; data is merged over the type's defaults). update_node merges data into the node and can rename or move it. remove_node also removes its edges, the nodes inside it and its session continuations. connect and disconnect take source and target node ids; sourceHandle is an If/Else case id or \"else\". layout arranges the graph. Returns each op's result (new node and edge ids) and validation errors for the resulting graph. The canvas saves on its own. Prefer this over workflow_update while the workflow is open in the panel.",
      { workflowId: integer },
      ['workflowId', 'ops'],
      { model: true },
    ),
    inputSchema: {
      type: 'object',
      required: ['workflowId', 'ops'],
      properties: {
        workflowId: integer,
        ops: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            required: ['op'],
            properties: {
              op: { type: 'string', enum: ['add_node', 'update_node', 'remove_node', 'connect', 'disconnect', 'layout'] },
              type: { type: 'string', enum: [...CANVAS_EDIT_NODE_TYPES] },
              id: string,
              name: string,
              data: { type: 'object' },
              position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] },
              parentId: string,
              source: string,
              target: string,
              sourceHandle: string,
            },
          },
        },
      },
    },
  },
  tool(
    'canvas_validate',
    "Check the workflow open in this chat's canvas panel, including unsaved edits, without changing it. Returns validation errors.",
    { workflowId: integer },
    [],
    { model: true, read: true },
  ),
  tool('workflow_list', 'Browse workflows and recent runs.', {}, [], { app: true, entry: 'global', read: true }),
  tool('workflow_editor', 'Open the workflow panel.', {}, [], { app: true, entry: 'thread', read: true }),
  tool(
    'workflow_save_graph',
    'Save edited nodes and edges.',
    { id: integer, name: string, nodes: graph, edges: graph, expectedVersion: integer },
    ['id', 'nodes', 'edges', 'expectedVersion'],
    { app: true },
  ),
  tool('workflow_execute', 'Start a run of a saved workflow.', { id: integer }, ['id'], { app: true }),
  tool('workflow_delete', 'Delete a workflow.', { id: integer }, ['id'], { app: true }),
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
const omitKeys = (o: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(o).filter(([k, v]) => !keys.includes(k) && v !== undefined))
const result = (data: Fields) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  structuredContent: data,
})
const NO_CHAT =
  "Canvas tools need to know which chat is calling, and this agent doesn't say. Use workflow_get and workflow_update instead."
const toolError = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] })
const invalidArgs = (error: z.ZodError) => {
  const issue = error.issues[0]
  return toolError('Invalid arguments: ' + (issue.path.length ? issue.path.join('.') + ': ' : '') + issue.message)
}

/** Every problem the graph would be refused for on save, so the model can fix it before the save fails. */
function graphProblems(
  storage: Parameters<typeof validateCanvasGraph>[0],
  workflowId: number,
  nodes: Record<string, unknown>[],
  edges: Record<string, unknown>[],
): string[] {
  const parsed = graphInput.safeParse({ name: 'canvas', nodes, edges })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return [issue.path.join('.') + ': ' + issue.message]
  }
  const problems: string[] = []
  try {
    validateConnections(parsed.data)
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error))
  }
  // The zod schema above already checked the shape the validators read.
  const other = validateCanvasGraph(
    storage,
    workflowId,
    parsed.data.nodes as unknown as CanvasNode[],
    parsed.data.edges as unknown as CanvasEdge[],
  )
  if (other) problems.push(other)
  return problems
}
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
      const chatId = z.number().int().positive().optional().catch(undefined).parse(params._meta?.[OPERON_CHAT_META])
      const callerWorkspace = chatId ? storage.getChatMeta(chatId)?.workspaceId : undefined
      const projectRootWorkspace = (workspaceId: number): number | undefined => {
        if (!Number.isInteger(workspaceId) || workspaceId <= 0) return undefined
        const workspace = storage.getWorkspace(workspaceId)
        if (!workspace) return undefined
        const project = storage.getProject(workspace.projectId)
        if (!project) return workspaceId
        const root = storage.listWorkspaces(project.id).find((w) => w.worktreePath === project.rootPath)
        return root?.id ?? workspaceId
      }
      const settings = prefs.parse(storage.get(key) ?? initial)
      const list = () =>
        storage
          .listCanvasWorkflows()
          .map(({ id, name, description, updatedAt, lastRun, nodes, workspaceId }) => ({
            id,
            name,
            description,
            updatedAt,
            lastRun,
            nodeCount: nodes.length,
            workspaceId: workspaceId ?? null,
            projectId: workspaceId ? (storage.getWorkspace(workspaceId)?.projectId ?? null) : null,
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
        case 'workflow_editor': {
          const projects = storage.listProjects().flatMap((project) => {
            const workspaces = storage.listWorkspaces(project.id)
            if (workspaces.length === 0) return []
            const root = workspaces.find((w) => w.worktreePath === project.rootPath) ?? workspaces[0]
            return [{ id: project.id, name: project.name, workspaceId: root.id }]
          })
          const currentProjectId = callerWorkspace ? (storage.getWorkspace(callerWorkspace)?.projectId ?? null) : null
          return result({ view: name, workflows: list(), runs: recent(), projects, currentProjectId })
        }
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
          let resolvedWorkspaceId: number | undefined
          if (create) {
            const requested = idSchema.optional().parse(args.workspaceId)
            resolvedWorkspaceId = projectRootWorkspace(requested ?? callerWorkspace ?? NaN)
            if (requested !== undefined && resolvedWorkspaceId === undefined) throw Error('Unknown project')
            if (resolvedWorkspaceId === undefined)
              throw Error(
                'Operon could not tell which project this workflow belongs to. Create it from a chat in a project, or from the Workflow page.',
              )
          }
          if (name === 'workflow_update') {
            const parsedBase = z.number().int().safeParse(args.baseVersion)
            if (!parsedBase.success)
              throw Error('baseVersion is required. Read the workflow with workflow_get first.')
            const baseVersion = parsedBase.data
            if (baseVersion !== previous!.updatedAt) {
              return {
                isError: true,
                content: [
                  {
                    type: 'text' as const,
                    text:
                      'The workflow changed since version ' +
                      baseVersion +
                      '. Its current version is ' +
                      previous!.updatedAt +
                      ' and the current graph is in this result. Apply your change to it and call workflow_update again with baseVersion=' +
                      previous!.updatedAt +
                      '.',
                  },
                  {
                    type: 'text' as const,
                    text: JSON.stringify({ workflow: previous, version: previous!.updatedAt }),
                  },
                ],
                structuredContent: { conflict: true, workflow: previous, version: previous!.updatedAt },
              }
            }
          }
          if (name === 'workflow_save_graph') {
            const parsedExpected = z.number().int().safeParse(args.expectedVersion)
            if (!parsedExpected.success) throw Error('expectedVersion is required')
            if (parsedExpected.data !== previous!.updatedAt) {
              return {
                isError: true,
                content: [
                  { type: 'text' as const, text: 'This workflow was changed elsewhere.' },
                  {
                    type: 'text' as const,
                    text: JSON.stringify({ workflow: previous, version: previous!.updatedAt }),
                  },
                ],
                structuredContent: { conflict: true, workflow: previous, version: previous!.updatedAt },
              }
            }
          }
          const rest = omitKeys(args, ['workspaceId', 'baseVersion', 'expectedVersion'])
          const data = graphInput.parse(
            create
              ? { ...rest, workspaceId: resolvedWorkspaceId }
              : { ...previous, ...rest, workspaceId: previous!.workspaceId },
          )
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
          const workflow = record(saved?.workflow)
          if (!res.ok || !workflow || typeof workflow.updatedAt !== 'number')
            throw Error(String(saved?.error ?? 'Invalid workflow'))
          return result({ workflow, version: workflow.updatedAt })
        }
        case 'workflow_get':
        case 'workflow_open': {
          const workflow = storage.getCanvasWorkflow(idSchema.parse(args.id))
          if (!workflow) throw Error('Unknown workflow')
          return result({ workflow, version: workflow.updatedAt })
        }
        case 'workflow_execute': {
          const id = idSchema.parse(args.id)
          const res = await routes.request('/' + id + '/execute', { method: 'POST' })
          const body = record(await res.json())
          if (!res.ok || !body) throw Error(String(body?.error ?? 'Failed to execute workflow'))
          return result({ runId: body.runId })
        }
        case 'workflow_delete': {
          const id = idSchema.parse(args.id)
          const res = await routes.request('/' + id, { method: 'DELETE' })
          const body = record(await res.json())
          if (!res.ok) throw Error(String(body?.error ?? 'Failed to delete workflow'))
          return result({ deleted: id })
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
        case 'canvas_get':
        case 'canvas_validate': {
          const parsed = canvasReadArgs.safeParse(args)
          if (!parsed.success) return invalidArgs(parsed.error)
          if (!chatId) return toolError(NO_CHAT)
          const outcome = await requestAppCall(
            { chatId, pluginId: canvasPluginId, name: 'canvas_snapshot', arguments: parsed.data },
            extra.signal,
          )
          if (!outcome.ok) return toolError(outcome.error)
          const snapshot = canvasSnapshotSchema.parse(outcome.data)
          const errors = graphProblems(storage, snapshot.workflowId, snapshot.nodes, snapshot.edges)
          return name === 'canvas_get'
            ? result({ ...snapshot, errors })
            : result({ workflowId: snapshot.workflowId, unsaved: snapshot.unsaved, errors })
        }
        case 'canvas_edit': {
          const parsed = canvasEditArgs.safeParse(args)
          if (!parsed.success) return invalidArgs(parsed.error)
          if (!chatId) return toolError(NO_CHAT)
          if (!storage.getCanvasWorkflow(parsed.data.workflowId)) throw Error('Unknown workflow')
          const outcome = await requestAppCall(
            { chatId, pluginId: canvasPluginId, name: 'canvas_apply', arguments: parsed.data },
            extra.signal,
          )
          if (!outcome.ok) return toolError(outcome.error)
          const applied = canvasApplySchema.parse(outcome.data)
          return result({
            workflowId: applied.workflowId,
            results: applied.results,
            nodeCount: applied.nodes.length,
            edgeCount: applied.edges.length,
            errors: graphProblems(storage, applied.workflowId, applied.nodes, applied.edges),
          })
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
