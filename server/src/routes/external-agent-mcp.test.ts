import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildBotMessageMcpServer, buildExternalAgentMcpServer } from './external-agent-mcp.js'

const handlers = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), status: vi.fn(), stop: vi.fn() }))
vi.mock('../services/external-agent.js', () => ({
  createExternalAgent: handlers.create,
  sendExternalAgent: handlers.send,
  getExternalAgentStatus: handlers.status,
  stopExternalAgent: handlers.stop,
}))
vi.mock('../services/ai/providers.js', () => ({
  getProviders: () => [{ id: 'codex', available: true }],
  getProviderModels: async () => ({
    models: [
      { modelId: 'fresh-model', name: 'Fresh Model' },
      { modelId: 'mini', name: 'Mini' },
    ],
    currentModelId: 'fresh-model',
    configOptions: [
      {
        category: 'model',
        options: [
          { value: 'fresh-model', name: 'Fresh Model', supportedEffortLevels: ['low', 'high', 'max'] },
          { value: 'mini', name: 'Mini' },
        ],
      },
      {
        category: 'thought_level',
        currentValue: 'medium',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ],
  }),
}))
vi.mock('../services/ai/provider-models-cache.js', () => ({ warmAllProviders: async () => {} }))
const createWorkspace = vi.hoisted(() => vi.fn())
vi.mock('../services/chat-workspace.js', () => ({ createChatWorkspace: createWorkspace }))
const storage = {} as never

describe('ExternalAgent MCP for a client that lists tools without a chat', () => {
  const list = async (projectHome: boolean) => {
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'unnamed-test', version: '1' })
    await buildExternalAgentMcpServer(['codex'], 0, storage, false, projectHome).connect(serverTransport)
    await client.connect(clientTransport)
    const { tools } = await client.listTools()
    await client.close()
    return tools
  }

  it('shows the Board tools on a Project main chat server, and only there', async () => {
    const home = await list(true)
    expect(home.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['project_task_list', 'project_task_create', 'external_agent_run']),
    )
    const run = home.find((tool) => tool.name === 'external_agent_run')!
    expect(run.inputSchema.properties).toHaveProperty('task_id')
    expect(run.inputSchema.required ?? []).not.toContain('agent_type')
    expect((await list(false)).some((tool) => tool.name.startsWith('project_'))).toBe(false)
  })
})

describe('ExternalAgent MCP', () => {
  let client: Client
  beforeEach(async () => {
    vi.clearAllMocks()
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
    const server = buildExternalAgentMcpServer(['codex', 'operon'], 42, storage)
    client = new Client({ name: 'external-test', version: '1' })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
  })
  afterEach(async () => {
    await client.close()
  })

  it('uses the dynamic provider catalog and rejects missing user choices before dispatch', async () => {
    const catalog = await client.callTool({ name: 'external_agent_list_models', arguments: { agentTypes: ['codex'] } })
    expect(JSON.stringify(catalog)).toContain('fresh-model')
    const input = { agent_type: 'codex', prompt: 'Review', description: 'Review' }
    expect((await client.callTool({ name: 'external_agent_run', arguments: input })).isError).toBe(true)
    expect(
      (await client.callTool({ name: 'external_agent_run', arguments: { ...input, model: 'fresh-model' } })).isError,
    ).toBe(true)
    expect(handlers.create).not.toHaveBeenCalled()
    handlers.create.mockResolvedValue({ agent_id: 'ext-10', chat_id: 10 })
    await client.callTool({
      name: 'external_agent_run',
      arguments: { ...input, model: 'fresh-model', selection_confirmed: true },
    })
    expect(handlers.create).toHaveBeenCalledWith({
      parent: { chatId: 42 },
      providerId: 'codex',
      model: 'fresh-model',
      prompt: 'Review',
      description: 'Review',
    })
  })

  it('lists Operon and runs the selected model under its runtime provider ID', async () => {
    const all = await client.callTool({ name: 'external_agent_list_models', arguments: {} })
    expect(JSON.parse((all.content as Array<{ text: string }>)[0].text).agents).toMatchObject([
      { agentType: 'codex' },
      { agentType: 'operon' },
    ])
    const catalog = await client.callTool({ name: 'external_agent_list_models', arguments: { agentTypes: ['operon'] } })
    expect(JSON.parse((catalog.content as Array<{ text: string }>)[0].text).agents[0].agentType).toBe('operon')
    handlers.create.mockResolvedValue({ agent_id: 'ext-11', chat_id: 11 })
    await client.callTool({
      name: 'external_agent_run',
      arguments: {
        agent_type: 'operon',
        model: 'fresh-model',
        selection_confirmed: true,
        prompt: 'Review',
        description: 'Review',
      },
    })
    expect(handlers.create).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: 'custom', model: 'fresh-model' }),
    )
  })

  it('passes a chosen workspace on, and rejects one that is not an id', async () => {
    handlers.create.mockResolvedValue({ agent_id: 'ext-10', chat_id: 10 })
    const input = {
      agent_type: 'codex',
      model: 'fresh-model',
      selection_confirmed: true,
      prompt: 'Fix',
      description: 'Fix',
    }
    expect(
      (await client.callTool({ name: 'external_agent_run', arguments: { ...input, workspace_id: 'main' } })).isError,
    ).toBe(true)
    expect(handlers.create).not.toHaveBeenCalled()
    await client.callTool({ name: 'external_agent_run', arguments: { ...input, workspace_id: 7 } })
    expect(handlers.create.mock.calls[0][0].parent).toEqual({ chatId: 42, workspaceId: 7 })
  })

  it('creates a workspace for the calling conversation, and only that', async () => {
    createWorkspace.mockResolvedValue({ workspace_id: 90, name: 'login', branch: 'login', worktree_path: '/wt/login' })
    const result = await client.callTool({
      name: 'workspace_create',
      arguments: { name: ' login ', base_branch: 'develop' },
    })
    expect(createWorkspace).toHaveBeenCalledWith(storage, 42, { name: 'login', base: 'develop' })
    expect(JSON.parse((result.content as Array<{ text: string }>)[0].text).workspace_id).toBe(90)
    expect(handlers.create).not.toHaveBeenCalled()
    expect((await client.callTool({ name: 'workspace_create', arguments: {} })).isError).toBe(true)
  })

  it('lists effort levels per model and passes the chosen one on', async () => {
    const catalog = await client.callTool({ name: 'external_agent_list_models', arguments: { agentTypes: ['codex'] } })
    const [entry] = JSON.parse((catalog.content as Array<{ text: string }>)[0].text).agents
    expect(entry.efforts).toEqual(['low', 'medium', 'high'])
    expect(entry.currentEffort).toBe('medium')
    // Narrowed to the agent's own levels, like the composer's menu; a model without its own list takes them all.
    expect(entry.models).toEqual([
      { id: 'fresh-model', name: 'Fresh Model', efforts: ['low', 'high'] },
      { id: 'mini', name: 'Mini' },
    ])
    handlers.create.mockResolvedValue({ agent_id: 'ext-10', chat_id: 10 })
    await client.callTool({
      name: 'external_agent_run',
      arguments: {
        agent_type: 'codex',
        model: 'fresh-model',
        effort: 'high',
        selection_confirmed: true,
        prompt: 'Review',
        description: 'Review',
      },
    })
    expect(handlers.create.mock.calls[0][0].effort).toBe('high')
  })

  it('accepts an explicitly chosen default and does not ask again when following up', async () => {
    handlers.create.mockResolvedValue({ agent_id: 'ext-10', chat_id: 10 })
    await client.callTool({
      name: 'external_agent_run',
      arguments: {
        agent_type: 'codex',
        model: 'default',
        selection_confirmed: true,
        prompt: 'Review',
        description: 'Review',
      },
    })
    expect(handlers.create.mock.calls[0][0].model).toBe('default')
    handlers.send.mockReturnValue({ status: 'queued', agent_id: 'ext-10' })
    await client.callTool({ name: 'external_agent_send', arguments: { agent_id: 'ext-10', prompt: 'Fix it' } })
    expect(handlers.send).toHaveBeenCalledWith(42, 'ext-10', 'Fix it', 'auto')
  })
})

describe('Bot message MCP', () => {
  const connect = async (kind: 'bot' | 'project') => {
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
    const server = buildBotMessageMcpServer(42, { coordinators: { owner: () => ({ kind }) } } as never)
    const client = new Client({ name: 'bot-test', version: '1' })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    return client
  }

  it('gives only a Bot home the send tool, and reports a message with no turn to land in', async () => {
    const bot = await connect('bot')
    expect((await bot.listTools()).tools.map((tool) => tool.name)).toEqual(['send_to_user'])
    const late = await bot.callTool({ name: 'send_to_user', arguments: { text: 'Hi' } })
    expect(late).toMatchObject({ isError: true })
    const project = await connect('project')
    expect((await project.listTools()).tools).toEqual([])
    await Promise.all([bot.close(), project.close()])
  })
})

describe('Worker report MCP', () => {
  const connect = async (chatId: number) => {
    const workers: Record<number, string> = { 1: 'heartbeat', 2: 'private', 3: 'scheduled' }
    const store = {
      owner: () => undefined,
      storage: {
        getChatMeta: (id: number) =>
          workers[id] && { metadata: { externalAgent: { worker: workers[id], parentChatId: 9 } } },
      },
    }
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
    await buildExternalAgentMcpServer([], chatId, { coordinators: store } as never, true).connect(serverTransport)
    const client = new Client({ name: 'worker-test', version: '1' })
    await client.connect(clientTransport)
    return client
  }
  const names = async (chatId: number) => {
    const client = await connect(chatId)
    const { tools } = await client.listTools()
    await client.close()
    return tools.map((tool) => tool.name)
  }

  it('lists the tool of the worker asking, and every worker tool when OpenCode does not say who asks', async () => {
    expect(await names(1)).toEqual(['heartbeat_finish'])
    expect(await names(2)).toEqual(['helper_report_progress'])
    expect(await names(3)).toEqual([])
    expect(await names(0)).toEqual(['heartbeat_finish', 'helper_report_progress'])
  })

  it.each([
    [0, 'heartbeat_finish'],
    [2, 'heartbeat_finish'],
    [1, 'helper_report_progress'],
  ])('refuses chat %i calling %s', async (chatId, name) => {
    const client = await connect(chatId)
    expect(await client.callTool({ name, arguments: { findings: [], text: 'x' } })).toMatchObject({
      isError: true,
      content: [{ text: 'Tool unavailable in this session.' }],
    })
    await client.close()
  })
})
