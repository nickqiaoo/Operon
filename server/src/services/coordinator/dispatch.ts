import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type {
  DispatchConfirmAnswer, DispatchConfirmInput, DispatchConfirmRow, DispatchInput, DispatchReceipt, ExecutionPlace, LogicalProject,
} from '@shared/coordinators'
import { DELEGATION_NODE_ID, remoteAgentId } from '@shared/delegations'
import { agentTypeForProvider, providerForAgentType } from '@shared/external-agent'
import { CoordinatorError, type PreparedDispatch } from '../../storage/coordinators.js'
import { agentModelCatalog } from '../agents/model-catalog.js'
import { clearTurnAssignment, currentUserText, getChatTurnStatus } from '../ai/chat-turn-lifecycle.js'
import { requestHostElicitation } from '../ai/host-approval-broker.js'
import { peekProviderModels } from '../ai/provider-models-cache.js'
import { getProviders } from '../ai/providers.js'
import { getMachinePeerLabel } from '../machine-peers.js'
import { projectCatalog, remoteRepositoryNodes } from './dispatch-catalog.js'
import { preparePeer, type RemoteCatalog } from './remote.js'
import { resolveSelections, sameAssignmentName } from './selection.js'
import type { CoordinatorService } from './service.js'
import { workspaceFor } from './runtime.js'

const setting = z.string().trim().min(1).max(250)
const positive = z.number().int().positive().safe()
const run = z.object({
  bot_id: positive.optional(), agent_type: setting.optional(), model: setting.optional(), effort: setting.optional(),
  target_node_id: z.string().regex(DELEGATION_NODE_ID).optional(), workspace_id: positive.optional(),
  directory: z.enum(['shared', 'new']).optional(),
  worktree: z.enum(['shared', 'new']).optional(),
  prompt: z.string().trim().min(1).max(100000),
  description: z.string().trim().min(1).max(300), selection_confirmed: z.boolean().optional(),
}).strict().refine(row => !row.bot_id || !(row.agent_type || row.model || row.effort), 'A bot uses its own settings.')
// Some models echo the single row's text at the top level. Never merge
// conflicting instructions or inherit the executor from outside the row.
const batch = z.object({
  runs: z.array(run).min(1).max(20),
  description: z.string().trim().optional(),
  prompt: z.string().trim().optional(),
}).strict().refine(({ runs, description, prompt }) => {
  if (description === undefined && prompt === undefined) return true
  return runs.length === 1 && description === runs[0].description && prompt === runs[0].prompt
}, 'Pass either runs or a single prompt and description, never both.')
const operationId = z.string().uuid()
const answers = z.object({ runs: z.array(z.union([
  z.object({ operationId, selected: z.literal(false) }).strict(),
  z.object({ operationId, selected: z.literal(true), botId: positive }).strict(),
  z.object({ operationId, selected: z.literal(true), providerId: setting, model: setting, effort: setting.optional() }).strict(),
])).max(20) }).strict()

type Choice = DispatchInput['assignee']
type Planned = { row: DispatchConfirmRow; place: ExecutionPlace }
type Group = { form: DispatchConfirmInput; remote?: RemoteCatalog; waiting: Map<string, Planned> }
type Outcome = DispatchReceipt | { operationId: string; state: 'cancelled' | 'skipped' }

function selected(row: DispatchConfirmRow, answer: DispatchConfirmAnswer, form: DispatchConfirmInput, nodeId: string): Choice | undefined {
  if (!answer.selected) return
  const { locked } = row
  if ('botId' in answer) {
    if (locked.providerId || locked.model || locked.effort || !form.bots.some(b => b.botId === answer.botId)) {
      throw new CoordinatorError('invalid_bot')
    }
    return { kind: 'bot', nodeId, botId: answer.botId }
  }
  const { providerId, model, effort } = answer
  if ((locked.providerId && locked.providerId !== providerId) || (locked.model && locked.model !== model) ||
      (locked.effort && locked.effort !== effort)) throw new CoordinatorError('selection_locked')
  return { kind: 'provider', providerId, model, effort }
}

function prepare(service: CoordinatorService, parent: number, plan: Planned, assignee: Choice, { form, remote }: Group): PreparedDispatch {
  const { row, place } = plan
  const input: DispatchInput = { operationId: row.operationId, prompt: row.prompt, place, directory: row.directory, worktree: row.worktree ?? 'shared', assignee }
  const prepared = remote ? preparePeer(service.store, service.nodeId, parent, input, row.description, remote)
    : service.prepare(parent, input, row.description)
  const { providerId, model, effort } = prepared.config
  const provider = form.providers.find(p => p.providerId === providerId)
  if (assignee.kind === 'bot') {
    const bot = form.bots.find(b => b.botId === assignee.botId)
    if (!bot || bot.providerId !== providerId || bot.model !== model || (!remote && bot.name !== service.store.bot(assignee.botId).name)) {
      throw new CoordinatorError('assignee_changed')
    }
  }
  const option = provider?.models.find(m => m.id === model)
  if (!option || (effort && !(option.efforts ?? provider?.efforts)?.includes(effort))) {
    throw new CoordinatorError('invalid_model_or_effort')
  }
  if (!remote) {
    const current = peekProviderModels(providerId)
    if (!current || (model !== 'default' && current.currentModelId !== model && !current.models.some(m => m.modelId === model))) {
      throw new CoordinatorError('invalid_model_or_effort')
    }
  }
  return prepared
}

function resultOf(receipt: Outcome, local: string) {
  return { ...receipt, operation_id: receipt.operationId,
    ...(receipt.state === 'accepted' && { agent_id: receipt.chat.nodeId === local
      ? 'ext-' + receipt.chat.chatId : remoteAgentId(receipt.chat.nodeId, receipt.chat.chatId), chat_id: receipt.chat.chatId,
      request_id: receipt.requestId, turn_id: receipt.requestId }) }
}

async function localForm({ store, nodeId }: CoordinatorService, project: LogicalProject | undefined, availableAgents: string[]): Promise<DispatchConfirmInput> {
  const available = getProviders().filter(p => p.available && availableAgents.includes(agentTypeForProvider(p.id)))
  const catalog = await agentModelCatalog(available.map(p => agentTypeForProvider(p.id)), undefined, 'external_agent_list_models', true)
  return {
    runs: [],
    providers: catalog.flatMap(entry => {
      if (entry.error || entry.pending) return []
      const providerId = providerForAgentType(entry.agentType)
      const models = [...(entry.models ?? [])]
      if (entry.currentModel && !models.some(m => m.id === entry.currentModel)) models.unshift({ id: entry.currentModel })
      if (!models.some(m => m.id === 'default')) models.push({ id: 'default', name: 'Provider default' })
      return [{ providerId, name: available.find(p => p.id === providerId)?.label ?? providerId, models, efforts: entry.efforts }]
    }),
    bots: store.storage.listAgents().filter(bot => !bot.hidden && (!project || project.links.some(({ target }) =>
      target.nodeId === nodeId && target.kind === 'bot' && target.id === bot.id)))
      .map(bot => ({ botId: bot.id, avatarId: bot.avatarId, name: bot.name, providerId: bot.provider, model: bot.model || 'default' })),
  }
}

function workspaceName(service: CoordinatorService, project: LogicalProject | undefined, place: ExecutionPlace, remote?: RemoteCatalog) {
  const { nodeId, store } = service
  if (place.kind === 'root') {
    if (remote) throw new CoordinatorError('remote_workspace_required', 422)
    return project?.name || store.storage.getChatMeta(place.coordinatorChatId)?.title || 'Coordinator'
  }
  if (remote) {
    const ws = remote.workspaces.find(w => w.id === place.workspaceId)
    if (!ws) throw new CoordinatorError('workspace_unavailable', 422)
    return `${remote.label} (${place.nodeId.slice(0, 8)}) · ${ws.project} / ${ws.name}`
  }
  const ws = workspaceFor(store, place.workspaceId)
  if (project && !project.links.some(({ target }) =>
    target.kind === 'repository' && target.nodeId === nodeId && target.id === ws.projectId)) {
    throw new CoordinatorError('repository_not_linked', 403)
  }
  return ws.worktreePath
}

export async function dispatchThreads(service: CoordinatorService, parent: number, project: LogicalProject | undefined,
  args: Record<string, unknown>, availableAgents: string[]) {
  const { store, nodeId } = service
  const turn = getChatTurnStatus(parent).turnId
  if (!turn) throw new CoordinatorError('no_active_turn')
  const owner = store.owner(parent)
  if (owner?.kind === 'bot' && !store.bot(owner.botId).canDelegate) throw new CoordinatorError('delegation_disabled', 403)
  const multi = 'runs' in args
  const inputs = multi ? batch.parse(args).runs : [run.parse(args)]
  const plans: Planned[] = inputs.map(input => {
    const target = input.target_node_id ?? nodeId
    if (!multi && target !== nodeId && !input.workspace_id) throw new CoordinatorError('remote_workspace_required', 422)
    const workspaceId = input.workspace_id ?? (target === nodeId ? project?.workspaceId : undefined)
    return {
      row: {
        operationId: randomUUID(), description: input.description, prompt: input.prompt, workspace: '', directory: input.directory, worktree: input.worktree,
        locked: {}, suggested: { botId: input.bot_id, providerId: input.agent_type && providerForAgentType(input.agent_type),
          model: input.model, effort: input.effort },
      },
      place: workspaceId ? { kind: 'workspace', nodeId: target, workspaceId }
        : { kind: 'root', nodeId: target, coordinatorChatId: parent },
    }
  })
  const groups = new Map<string, Group>()
  const outcomes = new Map<string, Promise<Outcome> | Outcome>()
  const unavailable = new Map<string, string>()
  const targets = new Set(plans.map(plan => plan.place.nodeId))
  await Promise.all([...targets].map(async target => {
    try {
      const remote = target === nodeId ? undefined : await projectCatalog(project, target)
      const form = remote ? { providers: remote.providers, bots: remote.bots, runs: [] } : await localForm(service, project, availableAgents)
      if (!form.providers.length) throw new CoordinatorError('provider_unavailable', 422)
      groups.set(target, { form, remote, waiting: new Map() })
    } catch (error) {
      if (!multi) throw error
      unavailable.set(target, error instanceof CoordinatorError ? error.code : 'catalog_unavailable')
    }
  }))
  if (getChatTurnStatus(parent).turnId !== turn) throw new CoordinatorError('turn_changed')

  const userText = currentUserText(parent) ?? ''
  const rows = plans.map(plan => plan.row)
  const remoteNodes = remoteRepositoryNodes(project, nodeId)
  const ready: string[] = []
  const fail = (plan: Planned, code: string) => {
    const { operationId } = plan.row
    const result = { state: 'failed', operationId, code } as const
    store.stageDispatch(nodeId, parent, operationId, plan)
    store.receipt(nodeId, result)
    outcomes.set(operationId, result)
  }
  store.write(() => {
    for (const plan of plans) {
      const code = unavailable.get(plan.place.nodeId)
      if (code) fail(plan, code)
    }
    for (const [target, group] of groups) {
      const { form, remote, waiting } = group
      // Match against the whole batch. The same user clause cannot authorize
      // two rows merely because they will be confirmed on separate forms.
      const duplicateLabel = remote && [...remoteNodes].some(id => {
        if (id === target) return false
        const other = groups.get(id)?.remote?.label || getMachinePeerLabel(id)
        return !other || sameAssignmentName(other, remote.label)
      })
      const selections = resolveSelections(userText, rows, form, target, duplicateLabel ? '' : remote?.label)
      for (const [index, plan] of plans.entries()) {
        const { row, place } = plan
        if (place.nodeId !== target) continue
        try {
          if (row.directory === 'new' && place.kind !== 'root') throw new CoordinatorError('invalid_place', 422)
          if (row.worktree === 'new' && place.kind !== 'workspace') {
            throw new CoordinatorError('worktree_workspace_required', 422)
          }
          row.workspace = workspaceName(service, project, place, remote)
        } catch (error) {
          if (!multi || !(error instanceof CoordinatorError)) throw error
          fail(plan, error.code)
          continue
        }
        const { locked, direct } = selections[index]
        row.locked = locked
        store.stageDispatch(nodeId, parent, row.operationId, plan)
        const ambiguousBot = !remote && direct?.kind === 'bot' && project?.links.some(({ target }) => {
          if (target.kind !== 'bot' || !remoteNodes.has(target.nodeId)) return false
          const peer = groups.get(target.nodeId)?.remote
          if (!peer) return true
          const name = form.bots.find(b => b.botId === direct.botId)?.name
          return name && peer.bots.some(b => sameAssignmentName(b.name, name))
        })
        if (direct && !ambiguousBot) {
          try {
            const prepared = prepare(service, parent, plan, direct, group)
            store.confirmDispatch(nodeId, parent, row.operationId, prepared)
            ready.push(row.operationId)
            continue
          } catch (error) {
            if (!(error instanceof CoordinatorError)) throw error
            // A stale bot or model must not block the independent rows, or silently fall back.
            row.locked = {}
            row.suggested = {}
          }
        }
        waiting.set(row.operationId, plan)
        form.runs.push(row)
      }
    }
  })
  // A later tool call in the same turn is not evidence of a second assignment.
  clearTurnAssignment(parent)
  const start = (id: string) => outcomes.set(id, service.startPrepared(parent, id))
  ready.forEach(start)
  await Promise.all([...groups].map(async ([target, group]) => {
    const { waiting, form } = group
    if (!waiting.size) return
    const approved: string[] = []
    const decision = await requestHostElicitation(parent, {
      message: 'Choose who will run these threads', form: true,
      meta: { kind: 'operon/dispatch-confirm', tool_name: 'dispatch_confirm', tool_params: form },
      acceptAnswers: raw => {
        const parsed = answers.safeParse(raw)
        if (!parsed.success || getChatTurnStatus(parent).turnId !== turn) return false
        const rows = parsed.data.runs
        if (!rows.some(row => row.selected) || rows.length !== waiting.size || new Set(rows.map(r => r.operationId)).size !== rows.length) return false
        try {
          store.write(() => {
            for (const answer of rows) {
              const plan = waiting.get(answer.operationId)
              if (!plan) throw new CoordinatorError('invalid_operation')
              const choice = selected(plan.row, answer, form, target)
              store.confirmDispatch(nodeId, parent, answer.operationId, choice
                ? prepare(service, parent, plan, choice, group) : 'skipped')
            }
          })
        } catch (error) {
          if (error instanceof CoordinatorError) return false
          throw error
        }
        for (const row of rows) {
          if (row.selected) approved.push(row.operationId)
          else outcomes.set(row.operationId, { operationId: row.operationId, state: 'skipped' })
        }
        return true
      },
    })
    if (decision.action !== 'accept') {
      store.write(() => {
        for (const id of waiting.keys()) {
          store.confirmDispatch(nodeId, parent, id, 'cancelled')
          outcomes.set(id, { operationId: id, state: 'cancelled' })
        }
      })
    } else approved.forEach(start)
  }))
  const runs = await Promise.all(plans.map(async ({ row }) => resultOf(await outcomes.get(row.operationId)!, nodeId)))
  const result = multi ? { runs } : runs[0]
  if (!runs.some(run => run.state === 'accepted')) return result
  return { ...result, message: 'Accepted threads report back automatically. Acknowledge the dispatch and end this turn. Do not poll for results.' }
}
