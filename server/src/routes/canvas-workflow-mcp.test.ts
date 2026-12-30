import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OPERON_SESSION_META, type AppCallRequest } from '../../../shared/mcp-apps.js'
import { answerAppCall, resetAppCallsForTests, subscribeAppCalls } from '../services/mcp-apps/app-calls.js'
import type {
  CanvasWorkflow,
  CanvasWorkflowRun,
  CreateCanvasWorkflowInput,
  UpdateCanvasWorkflowInput,
} from '../types/canvas-workflow.js'
import type { Project, Workspace } from '../types/project.js'
import { canvasWorkflowMcpServer } from './canvas-workflow-mcp.js'

type ServerStorage = Parameters<typeof canvasWorkflowMcpServer>[0]

function createMemoryStorage() {
  const projects = new Map<number, Project>([
    [1, { id: 1, name: 'Alpha', rootPath: '/repo/alpha', createdAt: 1, updatedAt: 1, pinnedAt: null }],
    [2, { id: 2, name: 'Beta', rootPath: '/repo/beta', createdAt: 1, updatedAt: 1, pinnedAt: null }],
    [3, { id: 3, name: 'Empty', rootPath: '/repo/empty', createdAt: 1, updatedAt: 1, pinnedAt: null }],
  ])
  const workspaces = new Map<number, Workspace>([
    [
      10,
      {
        id: 10,
        projectId: 1,
        name: 'main',
        branchName: 'main',
        worktreePath: '/repo/alpha',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    [
      11,
      {
        id: 11,
        projectId: 1,
        name: 'feat',
        branchName: 'feat',
        worktreePath: '/repo/alpha-wt',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    [
      20,
      {
        id: 20,
        projectId: 2,
        name: 'main',
        branchName: 'main',
        worktreePath: '/repo/beta',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    [
      21,
      {
        id: 21,
        projectId: 2,
        name: 'fix',
        branchName: 'fix',
        worktreePath: '/repo/beta-wt',
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  ])
  const chats = new Map<number, { workspaceId?: number }>([
    [100, { workspaceId: 11 }], // chat in worktree of Alpha
    [200, { workspaceId: 21 }], // chat in worktree of Beta
  ])
  const workflows = new Map<number, CanvasWorkflow>()
  const runs = new Map<number, CanvasWorkflowRun>()
  let nextWorkflowId = 1
  let nextRunId = 500
  let clock = 1000

  const storage = {
    get: () => undefined,
    set: vi.fn(),
    getChatMeta: (chatId: number) => chats.get(chatId),
    getProject: (id: number) => projects.get(id) ?? null,
    listProjects: () => [...projects.values()],
    getWorkspace: (id: number) => workspaces.get(id) ?? null,
    listWorkspaces: (projectId: number) => [...workspaces.values()].filter((w) => w.projectId === projectId),
    createCanvasWorkflow: vi.fn((input: CreateCanvasWorkflowInput): CanvasWorkflow => {
      clock += 10
      const wf: CanvasWorkflow = {
        id: nextWorkflowId++,
        name: input.name,
        description: input.description,
        workspaceId: input.workspaceId,
        nodes: input.nodes,
        edges: input.edges,
        settings: input.settings,
        createdAt: clock,
        updatedAt: clock,
      }
      workflows.set(wf.id, wf)
      return wf
    }),
    getCanvasWorkflow: (id: number) => workflows.get(id) ?? null,
    listCanvasWorkflows: () => [...workflows.values()].map((w) => ({ ...w })),
    updateCanvasWorkflow: vi.fn((id: number, updates: UpdateCanvasWorkflowInput) => {
      const existing = workflows.get(id)
      if (!existing) return
      clock += 10
      workflows.set(id, {
        ...existing,
        ...updates,
        updatedAt: clock,
      })
    }),
    deleteCanvasWorkflow: vi.fn((id: number) => {
      workflows.delete(id)
    }),
    createCanvasRun: vi.fn((workflowId: number) => {
      const id = nextRunId++
      runs.set(id, { id, workflowId, status: 'running', startedAt: ++clock, nodeResults: [] })
      return id
    }),
    updateCanvasRunStatus: vi.fn((runId: number, status: 'success' | 'error') => {
      const existing = runs.get(runId)
      if (existing) runs.set(runId, { ...existing, status, finishedAt: ++clock })
    }),
    listRecentCanvasRuns: () => [],
    listCanvasRuns: () => [],
    getCanvasRun: (id: number) => runs.get(id) ?? null,
    updateCanvasNodeResult: vi.fn(),
  }

  return { storage: storage as unknown as ServerStorage, spies: storage, workflows }
}

async function withServer<T>(storage: ServerStorage, fn: (client: Client) => Promise<T>): Promise<T> {
  const server = canvasWorkflowMcpServer(storage)
  const client = new Client({ name: 'test', version: '1' })
  const [up, down] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(up), client.connect(down)])
  try {
    return await fn(client)
  } finally {
    await client.close()
    await server.close()
  }
}

describe('canvas workflow MCP server', () => {
  it('declares settings and private entrypoints and rejects cyclic graphs before persisting', async () => {
    const { storage, spies } = createMemoryStorage()
    await withServer(storage, async (client) => {
      const { tools } = await client.listTools()
      expect(tools.find((t) => t.name === 'workflow_list')?._meta?.ui).toMatchObject({ visibility: ['app'] })
      expect(tools.find((t) => t.name === 'workflow_settings')?.outputSchema?.required).toContain('values')
      const settingsRes = await client.callTool({ name: 'workflow_settings', arguments: {} })
      expect(settingsRes.structuredContent).toMatchObject({
        values: { approvalDefault: 'ask', maxConcurrency: 4 },
      })
      const schemaProps = (settingsRes.structuredContent as { schema: { properties: Record<string, unknown> } }).schema
        .properties
      expect(Object.keys(schemaProps).sort()).toEqual(['approvalDefault', 'maxConcurrency'])
      const result = await client.callTool({
        name: 'workflow_create',
        arguments: {
          name: 'Cycle',
          workspaceId: 10,
          nodes: [{ id: 'n', name: 'Note', type: 'template', data: { template: 'ok' }, position: { x: 0, y: 0 } }],
          edges: [{ id: 'edge', source: 'n', target: 'n' }],
        },
      })
      expect(result.isError).toBe(true)
      expect(spies.createCanvasWorkflow).not.toHaveBeenCalled()
    })
  })

  it('binds workflow_create to the caller chat project root workspace when workspaceId is omitted', async () => {
    const { storage } = createMemoryStorage()
    await withServer(storage, async (client) => {
      const res = await client.callTool({
        name: 'workflow_create',
        arguments: { name: 'From chat', nodes: [], edges: [] },
        _meta: { [OPERON_SESSION_META]: 100 },
      })
      expect(res.isError).toBeFalsy()
      expect(res.structuredContent).toMatchObject({
        workflow: { name: 'From chat', workspaceId: 10 },
        version: expect.any(Number),
      })
    })
  })

  it('prefers explicit workspaceId over the caller chat workspace', async () => {
    const { storage } = createMemoryStorage()
    await withServer(storage, async (client) => {
      const res = await client.callTool({
        name: 'workflow_create',
        arguments: { name: 'Explicit', workspaceId: 21, nodes: [], edges: [] },
        _meta: { [OPERON_SESSION_META]: 100 },
      })
      expect(res.isError).toBeFalsy()
      expect(res.structuredContent).toMatchObject({
        workflow: { name: 'Explicit', workspaceId: 20 },
      })
    })
  })

  it('rejects workflow_create when neither workspaceId nor caller chat is available', async () => {
    const { storage, spies } = createMemoryStorage()
    await withServer(storage, async (client) => {
      const res = await client.callTool({
        name: 'workflow_create',
        arguments: { name: 'Orphan', nodes: [], edges: [] },
      })
      expect(res.isError).toBe(true)
      expect(res.content).toEqual([
        {
          type: 'text',
          text: 'Operon could not tell which project this workflow belongs to. Create it from a chat in a project, or from the Workflow page.',
        },
      ])
      expect(spies.createCanvasWorkflow).not.toHaveBeenCalled()
    })
  })

  it('enforces baseVersion on workflow_update and ignores workspaceId changes', async () => {
    const { storage, workflows } = createMemoryStorage()
    await withServer(storage, async (client) => {
      const created = await client.callTool({
        name: 'workflow_create',
        arguments: { name: 'Initial', workspaceId: 10, nodes: [], edges: [] },
      })
      const createdData = created.structuredContent as { workflow: CanvasWorkflow; version: number }
      const id = createdData.workflow.id
      const v1 = createdData.version

      // Missing baseVersion
      const missing = await client.callTool({
        name: 'workflow_update',
        arguments: { id, name: 'No version', nodes: [], edges: [] },
      })
      expect(missing.isError).toBe(true)

      // Stale baseVersion
      const stale = await client.callTool({
        name: 'workflow_update',
        arguments: { id, baseVersion: v1 - 1, name: 'Stale write', nodes: [], edges: [] },
      })
      expect(stale.isError).toBe(true)
      expect(stale.structuredContent).toMatchObject({
        conflict: true,
        workflow: { id, name: 'Initial' },
        version: v1,
      })
      expect(workflows.get(id)?.name).toBe('Initial')

      // Matching baseVersion — updates graph and ignores workspaceId
      const ok = await client.callTool({
        name: 'workflow_update',
        arguments: { id, baseVersion: v1, name: 'Updated', workspaceId: 20, nodes: [], edges: [] },
      })
      expect(ok.isError).toBeFalsy()
      const okData = ok.structuredContent as { workflow: CanvasWorkflow; version: number }
      expect(okData.workflow.name).toBe('Updated')
      expect(okData.workflow.workspaceId).toBe(10)
      expect(okData.version).toBe(okData.workflow.updatedAt)
      expect(okData.version).toBeGreaterThan(v1)
    })
  })

  it('handles expectedVersion conflict and renaming in workflow_save_graph', async () => {
    const { storage } = createMemoryStorage()
    await withServer(storage, async (client) => {
      const created = await client.callTool({
        name: 'workflow_create',
        arguments: { name: 'Before', workspaceId: 10, nodes: [], edges: [] },
      })
      const { workflow, version } = created.structuredContent as { workflow: CanvasWorkflow; version: number }

      const conflict = await client.callTool({
        name: 'workflow_save_graph',
        arguments: { id: workflow.id, expectedVersion: version - 1, nodes: [], edges: [] },
      })
      expect(conflict.isError).toBe(true)
      expect(conflict.structuredContent).toMatchObject({
        conflict: true,
        workflow: { id: workflow.id, name: 'Before' },
        version,
      })

      const renamed = await client.callTool({
        name: 'workflow_save_graph',
        arguments: { id: workflow.id, expectedVersion: version, name: 'After', nodes: [], edges: [] },
      })
      expect(renamed.isError).toBeFalsy()
      expect(renamed.structuredContent).toMatchObject({
        workflow: { id: workflow.id, name: 'After', workspaceId: 10 },
      })
    })
  })

  it('returns projects, currentProjectId and per-workflow projectId from workflow_list', async () => {
    const { storage } = createMemoryStorage()
    await withServer(storage, async (client) => {
      await client.callTool({
        name: 'workflow_create',
        arguments: { name: 'A Flow', workspaceId: 10, nodes: [], edges: [] },
      })
      await client.callTool({
        name: 'workflow_create',
        arguments: { name: 'B Flow', workspaceId: 20, nodes: [], edges: [] },
      })

      const listed = await client.callTool({
        name: 'workflow_list',
        arguments: {},
        _meta: { [OPERON_SESSION_META]: 200 },
      })
      expect(listed.isError).toBeFalsy()
      expect(listed.structuredContent).toMatchObject({
        view: 'workflow_list',
        currentProjectId: 2,
        projects: [
          { id: 1, name: 'Alpha', workspaceId: 10 },
          { id: 2, name: 'Beta', workspaceId: 20 },
        ],
        workflows: [
          expect.objectContaining({ name: 'A Flow', workspaceId: 10, projectId: 1 }),
          expect.objectContaining({ name: 'B Flow', workspaceId: 20, projectId: 2 }),
        ],
      })
    })
  })

  it('executes and deletes workflows via app-only tools', async () => {
    const { storage } = createMemoryStorage()
    await withServer(storage, async (client) => {
      const created = await client.callTool({
        name: 'workflow_create',
        arguments: { name: 'Runnable', workspaceId: 10, nodes: [], edges: [] },
      })
      const { workflow } = created.structuredContent as { workflow: CanvasWorkflow }

      const executed = await client.callTool({
        name: 'workflow_execute',
        arguments: { id: workflow.id },
      })
      expect(executed.isError).toBeFalsy()
      expect(executed.structuredContent).toMatchObject({ runId: expect.any(Number) })

      const deleted = await client.callTool({
        name: 'workflow_delete',
        arguments: { id: workflow.id },
      })
      expect(deleted.isError).toBeFalsy()
      expect(deleted.structuredContent).toEqual({ deleted: workflow.id })

      const missing = await client.callTool({
        name: 'workflow_get',
        arguments: { id: workflow.id },
      })
      expect(missing.isError).toBe(true)
      expect(missing.content).toEqual([{ type: 'text', text: 'Unknown workflow' }])
    })
  })

  describe('live canvas panel tools', () => {
    afterEach(() => {
      resetAppCallsForTests()
    })

    it('exposes canvas_get, canvas_edit and canvas_validate as model-only tools', async () => {
      const { storage } = createMemoryStorage()
      await withServer(storage, async (client) => {
        const { tools } = await client.listTools()
        for (const name of ['canvas_get', 'canvas_edit', 'canvas_validate']) {
          expect(tools.find((t) => t.name === name)?._meta?.ui).toMatchObject({ visibility: ['model'] })
        }
      })
    })

    it('rejects canvas_get when operon/sessionId is absent', async () => {
      const { storage } = createMemoryStorage()
      await withServer(storage, async (client) => {
        const res = await client.callTool({ name: 'canvas_get', arguments: {} })
        expect(res.isError).toBe(true)
        expect(res.content).toEqual([
          {
            type: 'text',
            text: "Canvas tools need to know which chat is calling, and this agent doesn't say. Use workflow_get and workflow_update instead.",
          },
        ])
      })
    })

    it('validates canvas_edit ops before dispatching an app call', async () => {
      const { storage } = createMemoryStorage()
      const seen: AppCallRequest[] = []
      subscribeAppCalls((frame) => {
        if (frame.type === 'call') seen.push(frame.call)
      })
      await withServer(storage, async (client) => {
        const res = await client.callTool({
          name: 'canvas_edit',
          arguments: { workflowId: 1, ops: [{ op: 'bogus' }] },
          _meta: { [OPERON_SESSION_META]: 100 },
        })
        expect(res.isError).toBe(true)
        const text = (res.content as Array<{ type: string; text?: string }>)[0]?.text ?? ''
        expect(text.startsWith('Invalid arguments:')).toBe(true)
        expect(seen).toEqual([])
      })
    })

    it('forwards canvas_edit to the panel and returns op results plus graph validation errors', async () => {
      const { storage } = createMemoryStorage()
      await withServer(storage, async (client) => {
        const created = await client.callTool({
          name: 'workflow_create',
          arguments: { name: 'Live', workspaceId: 10, nodes: [], edges: [] },
        })
        const wfId = (created.structuredContent as { workflow: CanvasWorkflow }).workflow.id
        const ops = [{ op: 'add_node', type: 'template', id: 'n1', name: 'Same' }]
        const calls: AppCallRequest[] = []
        subscribeAppCalls((frame) => {
          if (frame.type !== 'call') return
          calls.push(frame.call)
          answerAppCall(frame.call.id, {
            ok: true,
            data: {
              workflowId: wfId,
              results: [{ index: 0, op: 'add_node', id: 'n1' }],
              nodes: [
                { id: 'n1', type: 'template', name: 'Same', position: { x: 0, y: 0 }, data: { template: '' } },
                { id: 'n2', type: 'template', name: 'Same', position: { x: 300, y: 0 }, data: { template: '' } },
              ],
              edges: [],
            },
          })
        })

        const res = await client.callTool({
          name: 'canvas_edit',
          arguments: { workflowId: wfId, ops },
          _meta: { [OPERON_SESSION_META]: 100 },
        })
        expect(res.isError).toBeFalsy()
        expect(calls).toHaveLength(1)
        expect(calls[0]).toMatchObject({
          chatId: 100,
          pluginId: 'canvas-workflow',
          name: 'canvas_apply',
          arguments: { workflowId: wfId, ops },
        })
        const data = res.structuredContent as {
          workflowId: number
          results: unknown[]
          nodeCount: number
          edgeCount: number
          errors: string[]
        }
        expect(data.results).toEqual([{ index: 0, op: 'add_node', id: 'n1' }])
        expect(data.errors.some((e) => e.includes('Node name must be unique'))).toBe(true)
      })
    })

    it('returns snapshot with errors on canvas_get and propagates panel errors', async () => {
      const { storage } = createMemoryStorage()
      await withServer(storage, async (client) => {
        const off1 = subscribeAppCalls((frame) => {
          if (frame.type !== 'call') return
          answerAppCall(frame.call.id, {
            ok: true,
            data: {
              workflowId: 1,
              name: 'Demo',
              unsaved: true,
              selectedNodeId: 'a',
              nodes: [{ id: 'a', type: 'template', name: 'Start', position: { x: 0, y: 0 }, data: { template: 'hi' } }],
              edges: [],
              lastRun: null,
            },
          })
        })
        const okRes = await client.callTool({
          name: 'canvas_get',
          arguments: {},
          _meta: { [OPERON_SESSION_META]: 100 },
        })
        off1()
        expect(okRes.isError).toBeFalsy()
        expect(okRes.structuredContent).toMatchObject({
          workflowId: 1,
          name: 'Demo',
          unsaved: true,
          selectedNodeId: 'a',
          errors: [],
        })

        subscribeAppCalls((frame) => {
          if (frame.type !== 'call') return
          answerAppCall(frame.call.id, { ok: false, error: 'x' })
        })
        const errRes = await client.callTool({
          name: 'canvas_get',
          arguments: {},
          _meta: { [OPERON_SESSION_META]: 100 },
        })
        expect(errRes.isError).toBe(true)
        expect(errRes.content).toEqual([{ type: 'text', text: 'x' }])
      })
    })
  })
})
