import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { providerForAgentType } from '@shared/external-agent'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import { agentModelCatalog } from '../agents/model-catalog.js'
import { currentUserText, getChatTurnStatus } from '../ai/chat-turn-lifecycle.js'
import { createOperonActions } from '../assistant/operon-actions.js'
import { createOperonState, workspaceLiveState } from '../assistant/operon-state.js'
import { createAssistantSpecs } from '../assistant/specs.js'
import { collaborationTools } from '../assistant/tools.js'

const tools: Tool[] = collaborationTools.map(({ name, description, parameters }) => {
  const { $schema, ...schema } = z.toJSONSchema(parameters, { io: 'input' }) as Record<string, unknown>
  return {
    name, description: description.replaceAll('coding_start', 'external_agent_run'),
    inputSchema: { ...schema, type: 'object', additionalProperties: false },
  }
})

function requiresDelegation(name: string) {
  return name.startsWith('spec_') || name === 'board_dispatch' || name === 'coding_list_agents'
}

export function botCollaborationTools(delegate: boolean) {
  return delegate ? tools : tools.filter(tool => !requiresDelegation(tool.name))
}

// The shared tools use the bot's identity and storage. Never attach the personal
// assistant's singleton runtime, task pool, files, or conversation to a bot.
export async function callBotCollaboration(store: CoordinatorStore, chatId: number, name: string,
  args: Record<string, unknown>, availableAgents: string[]) {
  const owner = store.owner(chatId)
  const spec = collaborationTools.find(tool => tool.name === name)
  if (!spec || owner?.kind !== 'bot' || !getChatTurnStatus(chatId).active || !currentUserText(chatId)?.trim()) {
    throw new Error('This tool requires a user request in the bot conversation.')
  }
  const bot = store.bot(owner.botId)
  const { storage } = store
  const input = spec.parameters.strict().parse(args)
  if (!bot.canDelegate && (requiresDelegation(name) ||
      (name === 'board_update' && input.status !== undefined) ||
      (name === 'board_comment' && storage.taskGetByNumber(Number(input.project_id), Number(input.task))?.assignedAgentId != null))) {
    throw new Error('Delegation is disabled for this bot.')
  }
  const providers = availableAgents.map(providerForAgentType)
  if (name === 'spec_start' && !providers.includes(String(input.agent))) throw new Error('Agent unavailable.')
  const result = await spec.run(input as never, { role: 'main' }, {
    operon: createOperonState(storage, workspaceLiveState),
    actions: createOperonActions(storage, () => bot.name),
    specs: createAssistantSpecs(storage, undefined, chatId),
    coding: {
      async models(types, query) {
        if (types.some(id => !providers.includes(id))) throw new Error('Agent unavailable.')
        return JSON.stringify({ agents: await agentModelCatalog(types.length ? types : providers, query, name) })
      },
    },
  })
  if (typeof result !== 'string') throw new Error(result.text)
  return result
}
