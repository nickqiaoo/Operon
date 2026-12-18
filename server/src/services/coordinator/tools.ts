import { createRepositoryWorkspace } from '../chat-workspace.js'
import { REPORT_REQUEST_PREFIX } from '../../storage/coordinator-wakes.js'
import { getChatTurnStatus } from '../ai/chat-turn-lifecycle.js'
import { randomUUID } from 'node:crypto'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { DELEGATION_NODE_ID, remoteAgentId } from '@shared/delegations'
import { agentTypeForProvider, providerForAgentType } from '@shared/external-agent'
import { botTool, botTools } from './workers.js'
import { dispatchThreads } from './dispatch.js'
import { projectCatalog, remoteRepositoryNodes } from './dispatch-catalog.js'
import { getExternalAgentStatus } from '../external-agent.js'
import { selfNodeId } from '../local-identity.js'
import { CoordinatorService } from './service.js'
import type { CoordinatorStore } from '../../storage/coordinators.js'

const setting = z.string().trim().min(1).max(250)

export const projectTools: Tool[] = [
  { name: 'workspace_create', description: 'Create a worktree in an explicitly linked repository when requested. Use repository_id from list_bots. Clarify ambiguous repositories before creating. This does not start an agent.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['repository_id', 'name'],
      properties: { repository_id: { type: 'integer' }, name: { type: 'string' }, base_branch: { type: 'string' } } } },
  { name: 'project_task_list', description: 'List explicitly linked Board cards, including unassigned tasks, and repositories available to this project.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'project_task_create', description: 'Only when asked to add a Board card. Use repositoryId from project_task_list. For a thread use its linkId from external_agent_list as sourceLinkId. Ask if ambiguous. This never dispatches. Reuse operationId (UUID) on retry.',
    inputSchema: { type: 'object', required: ['operationId', 'repositoryId', 'title'], additionalProperties: false,
      properties: { operationId: { type: 'string' }, repositoryId: { type: 'integer' }, title: { type: 'string' },
        description: { type: 'string' }, sourceLinkId: { type: 'string' } } } },
]

export function coordinatorToolList(tools: Tool[]): Tool[] {
  const list: Tool[] = [
    { name: 'list_bots', description: 'List eligible bots and linked workspaces by machine. Use target_node_id for remote entries. IDs are local to each machine. Ask when names or workspaces are ambiguous.',
      inputSchema: { type: 'object', properties: {} } },
    { name: 'external_agent_list', description: 'Look up existing work before a follow-up. Reuse agent_id to continue a thread.',
      inputSchema: { type: 'object', properties: {} } },
  ]
  for (const tool of tools) {
    if (tool.name === 'workspace_create') continue
    const target = { type: 'string', description: 'Machine ID from list_bots. Omit for this machine.' }
    if (tool.name === 'external_agent_list_models') {
      list.push({ ...tool, inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, target_node_id: target } } })
      continue
    }
    if (tool.name === 'external_agent_stop' || tool.name === 'external_agent_send') {
      const stop = tool.name === 'external_agent_stop'
      list.push({ ...tool, description: stop
        ? 'Stop the exact running turn. Use agent_id and turnId from external_agent_list only when stop is allowed.'
        : 'Follow up in the original conversation using agent_id from external_agent_list when send is allowed. Never answer a pending user decision. Never automatically retry an unconfirmed delivery.',
        inputSchema: { type: 'object', properties: {
          agent_id: { type: 'string' },
          ...(stop ? { expected_turn_id: { type: 'string' } } : { prompt: { type: 'string' } }),
        }, required: ['agent_id', stop ? 'expected_turn_id' : 'prompt'] } })
      continue
    }
    if (tool.name !== 'external_agent_run') { list.push(tool); continue }
    const properties = { ...tool.inputSchema.properties }
    delete properties.selection_confirmed
    const fields = { ...properties,
      target_node_id: target,
      agent_type: { type: 'string', description: 'An agent from external_agent_list_models for the selected machine.' },
      bot_id: { type: 'integer', description: 'A bot from list_bots on the execution machine. Omit agent_type, model and effort for a bot.' },
      workspace_id: { type: 'integer', description: 'A workspace of a linked repository on that machine. Required remotely. Omit locally to inherit the main conversation’s workspace or its own folder.' },
      directory: { type: 'string', enum: ['shared', 'new'], description: 'Use new for a separate empty folder on this machine. Omit workspace_id and worktree for this option. Default shared.' },
      worktree: { type: 'string', enum: ['shared', 'new'], description: 'Default shared. For an explicitly requested isolated worktree, pass new and the base workspace_id. Each new row creates its own branch and worktree on the target machine after approval.' },
      description: { type: 'string', description: 'Short task title. For a batch, use the user’s exact task phrase so assignments can be matched.' },
    }
    list.push({ ...tool,
      description: 'Start independent threads. For one task pass its fields at the top level. For multiple tasks pass only runs. Never mix these formats. Use list_bots for eligible bots and workspaces. For remote work pass target_node_id and workspace_id on each row. Pass explicit user choices and omit missing choices. Operon asks for them per machine. Never claim confirmation. Wait for prerequisites before starting dependent work. Results return automatically.',
      inputSchema: { type: 'object', properties: { ...fields,
        runs: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', properties: fields, required: ['description', 'prompt'] } },
      } } })
  }
  return list
}

export async function coordinatorTool(store: CoordinatorStore, parent: number, name: string, args: Record<string, unknown>, availableAgents: string[]) {
  const owner = store.owner(parent)
  if (!owner) throw new Error('Coordinator unavailable')
  const turnId = getChatTurnStatus(parent).turnId
  const background = turnId?.startsWith(REPORT_REQUEST_PREFIX) ||
    (owner.kind === 'bot' && (turnId?.startsWith('bot-report-') || turnId?.startsWith('heartbeat-')))
  if (background && !['helper_list', 'project_task_list', 'external_agent_list', 'external_agent_status'].includes(name)) {
    throw new Error('Background reports cannot start or change work.')
  }
  const nodeId = selfNodeId()
  const service = new CoordinatorService(store, nodeId)
  if (botTools.some(tool => tool.name === name)) return botTool(service, parent, name, args)
  const project = owner.kind === 'project' ? store.get(nodeId, owner.logicalProjectId, true) : undefined
  if (['external_agent_list', 'external_agent_send', 'external_agent_stop', 'external_agent_status'].includes(name)) {
    const work = await service.workAll(parent)
    const items = work.items.filter(item => !item.worker).map(item => {
      if (item.chat.nodeId !== nodeId) {
        const link = project?.links.find(l => l.linkId === item.linkId && l.target.kind === 'chat' &&
          l.target.nodeId === item.chat.nodeId && l.target.id === item.chat.chatId)
        const handle = link?.origin === 'dispatched' ? remoteAgentId(item.chat.nodeId, item.chat.chatId)
          : link ? 'linked-' + link.linkId : undefined
        return { ...item, agent_id: handle, turn_id: item.turnId }
      }
      const binding = store.storage.getChatMeta(item.chat.chatId)?.metadata?.externalAgent
      const own = binding?.parentChatId === parent && !binding.remoteParent && !binding.assistantActivityId
      // Embed the membership generation in a manual handle. Re-adding the same chat invalidates old handles.
      const handle = own ? binding.agentId : !binding && item.linkId ? 'linked-' + item.linkId : undefined
      return { ...item, agent_id: handle, turn_id: item.turnId }
    })
    if (name === 'external_agent_list') return [...items, ...work.unavailableNodes.map(nodeId => ({ nodeId, state: 'unavailable' }))]
    const matches = items.filter(i => i.agent_id && i.agent_id === args.agent_id)
    const [item] = matches
    if (matches.length !== 1 || !item.agent_id) throw new Error('Thread unavailable. Check external_agent_list.')
    if (name === 'external_agent_status') {
      return item.chat.nodeId !== nodeId || item.agent_id.startsWith('linked-') ? item : getExternalAgentStatus(parent, item.agent_id)
    }
    const common = { operationId: randomUUID(), target: item.chat, linkId: item.linkId }
    const result = await service.act(parent, name === 'external_agent_send'
      ? { ...common, action: 'send', text: z.string().trim().min(1).max(100000).parse(args.prompt) }
      : { ...common, action: 'stop', expectedTurnId: setting.parse(args.expected_turn_id) })
    return { ...result, agent_id: item.agent_id, turn_id: result.requestId }
  }
  if (project && name === 'workspace_create') {
    const input = z.object({ repository_id: z.number().int().safe().positive(), name: setting, base_branch: setting.optional() }).strict().parse(args)
    if (!project.links.some(({ target }) => target.nodeId === nodeId && target.kind === 'repository' && target.id === input.repository_id)) {
      throw new Error('Repository is not linked to this project.')
    }
    return createRepositoryWorkspace(store.storage, parent, input.repository_id, { name: input.name, base: input.base_branch })
  }
  if (project && name === 'project_task_list') {
    const repositories = store.storage.listProjects().filter(repo => project.links.some(({ target }) =>
      target.kind === 'repository' && target.nodeId === nodeId && target.id === repo.id))
      .map(repo => ({ repositoryId: repo.id, name: repo.name }))
    return { repositories, tasks: service.work(parent).tasks }
  }
  if (project && name === 'project_task_create') {
    const input = z.object({ operationId: z.string().uuid(), repositoryId: z.number().int().positive().safe(),
      title: setting, description: z.string().trim().max(100000).optional(), sourceLinkId: z.string().uuid().optional() }).strict().parse(args)
    return service.createTask(project.logicalProjectId, input, 'agent')
  }
  if (name === 'list_bots') {
    const linked = (kind: 'repository' | 'bot', id: number) => !project || project.links.some(({ target }) =>
      target.kind === kind && target.id === id && target.nodeId === nodeId)
    const bots = store.storage.listAgents().filter(bot => !bot.hidden && linked('bot', bot.id))
      .map(bot => ({ nodeId, bot_id: bot.id, name: bot.name, role: bot.instructions.split('\n')[0].slice(0, 200) }))
    const repositories = store.storage.listProjects().filter(repo => linked('repository', repo.id))
      .map(repo => ({ repository_id: repo.id, name: repo.name }))
    const workspaces = repositories.flatMap(repo => store.storage.listWorkspaces(repo.repository_id)
      .map(w => ({ nodeId, workspace_id: w.id, name: w.name, repository: repo.name, repository_id: repo.repository_id })))
    const remote = await Promise.all([...remoteRepositoryNodes(project, nodeId)].map(async target_node_id => {
      const catalog = await projectCatalog(project, target_node_id).catch(() => undefined)
      if (!catalog) return { target_node_id, bots: [], workspaces: [], unavailable: true }
      const machine = { nodeId: target_node_id, target_node_id, machine: catalog.label }
      return { target_node_id,
        bots: catalog.bots.map(bot => ({ ...machine, bot_id: bot.botId, name: bot.name, provider: bot.providerId, model: bot.model })),
        workspaces: catalog.workspaces.map(w => ({ ...machine, workspace_id: w.id, name: w.name, repository: w.project, repository_id: w.projectId })),
      }
    }))
    return { repositories, bots: [...bots, ...remote.flatMap(r => r.bots)], workspaces: [...workspaces, ...remote.flatMap(r => r.workspaces)],
      unavailableNodes: remote.filter(r => r.unavailable).map(r => r.target_node_id) }
  }
  if (name === 'external_agent_list_models') {
    const target = z.string().regex(DELEGATION_NODE_ID).parse(args.target_node_id)
    const types = z.array(setting).optional().parse(args.agentTypes)?.map(providerForAgentType)
    const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
    const { providers, workspaces } = await projectCatalog(project, target)
    const agents = providers.filter(p => !types?.length || types.includes(p.providerId))
      .map(p => ({ agentType: agentTypeForProvider(p.providerId), efforts: p.efforts,
        models: p.models.filter(m => !query || m.id.toLowerCase().includes(query) || m.name?.toLowerCase().includes(query)) }))
    return { agents, workspaces }
  }

  if (name !== 'external_agent_run') throw new Error('Unknown coordinator tool')
  return dispatchThreads(service, parent, project, args, availableAgents)
}
