import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type {
  DispatchConfirmAnswer,
  DispatchConfirmInput,
  DispatchConfirmRow,
  DispatchInput,
  DispatchReceipt,
  ExecutionPlace,
  LogicalProject,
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
import { dispatchProvider, modeAvailable, preparePeer, type RemoteCatalog } from './remote.js'
import { resolveSelections, sameAssignmentName } from './selection.js'
import type { CoordinatorService } from './service.js'
import { workspaceFor } from './runtime.js'
import { assertConversationDispatch, taskConversationTitle, taskPlace } from '../task-conversation.js'

const setting = z.string().trim().min(1).max(250)
const positive = z.number().int().positive().safe()
const run = z
  .object({
    bot_id: positive.optional(),
    agent_type: setting.optional(),
    model: setting.optional(),
    effort: setting.optional(),
    target_node_id: z.string().regex(DELEGATION_NODE_ID).optional(),
    workspace_id: positive.optional(),
    directory: z.enum(['shared', 'new']).optional(),
    worktree: z.enum(['shared', 'new']).optional(),
    task_id: positive.optional(),
    prompt: z.string().trim().min(1).max(100000).optional(),
    description: z.string().trim().min(1).max(300).optional(),
    selection_confirmed: z.boolean().optional(),
  })
  .strict()
  .refine((row) => !row.bot_id || !(row.agent_type || row.model || row.effort), 'A bot uses its own settings.')
  .refine(
    (row) => row.task_id || (row.prompt && row.description),
    'prompt and description are required without task_id.',
  )
  .refine(
    (row) => !row.task_id || !(row.target_node_id || row.directory),
    'A card runs on this machine, in its own repository.',
  )
// Some models echo the single row's text at the top level. Never merge
// conflicting instructions or inherit the executor from outside the row.
const batch = z
  .object({
    runs: z.array(run).min(1).max(20),
    description: z.string().trim().optional(),
    prompt: z.string().trim().optional(),
  })
  .strict()
  .refine(({ runs, description, prompt }) => {
    if (description === undefined && prompt === undefined) return true
    return runs.length === 1 && description === runs[0].description && prompt === runs[0].prompt
  }, 'Pass either runs or a single prompt and description, never both.')
const operationId = z.string().uuid()
const answers = z
  .object({
    runs: z
      .array(
        z.union([
          z.object({ operationId, selected: z.literal(false) }).strict(),
          z.object({ operationId, selected: z.literal(true), botId: positive }).strict(),
          z
            .object({
              operationId,
              selected: z.literal(true),
              providerId: setting,
              model: setting,
              effort: setting.optional(),
              modeId: setting.optional(),
            })
            .strict(),
        ]),
      )
      .max(20),
  })
  .strict()

type Choice = DispatchInput['assignee']
type Planned = { row: DispatchConfirmRow; place: ExecutionPlace }
type Group = { form: DispatchConfirmInput; remote?: RemoteCatalog; waiting: Map<string, Planned> }
type Outcome = DispatchReceipt | { operationId: string; state: 'cancelled' | 'skipped' }

function selected(
  row: DispatchConfirmRow,
  answer: DispatchConfirmAnswer,
  form: DispatchConfirmInput,
  nodeId: string,
): Choice | undefined {
  if (!answer.selected) return
  const { locked } = row
  if ('botId' in answer) {
    if (locked.providerId || locked.model || locked.effort || !form.bots.some((b) => b.botId === answer.botId)) {
      throw new CoordinatorError('invalid_bot')
    }
    return { kind: 'bot', nodeId, botId: answer.botId }
  }
  const { providerId, model, effort, modeId } = answer
  if (
    (locked.providerId && locked.providerId !== providerId) ||
    (locked.model && locked.model !== model) ||
    (locked.effort && locked.effort !== effort)
  )
    throw new CoordinatorError('selection_locked')
  return { kind: 'provider', providerId, model, effort, modeId }
}

function prepare(
  service: CoordinatorService,
  parent: number,
  plan: Planned,
  assignee: Choice,
  { form, remote }: Group,
): PreparedDispatch {
  const { row, place } = plan
  const input: DispatchInput = {
    operationId: row.operationId,
    prompt: row.prompt,
    place,
    taskId: row.task?.id,
    directory: row.directory,
    worktree: row.worktree ?? 'shared',
    assignee,
  }
  const prepared = remote
    ? preparePeer(service.store, service.nodeId, parent, input, row.description, remote)
    : service.prepare(parent, input, row.description)
  const { providerId, model, effort } = prepared.config
  const provider = form.providers.find((p) => p.providerId === providerId)
  if (assignee.kind === 'bot') {
    const bot = form.bots.find((b) => b.botId === assignee.botId)
    if (
      !bot ||
      bot.providerId !== providerId ||
      bot.model !== model ||
      (!remote && bot.name !== service.store.bot(assignee.botId).name)
    ) {
      throw new CoordinatorError('assignee_changed')
    }
  }
  const option = provider?.models.find((m) => m.id === model)
  if (!option || (effort && !(option.efforts ?? provider?.efforts)?.includes(effort))) {
    throw new CoordinatorError('invalid_model_or_effort')
  }
  if (provider && assignee.kind === 'provider' && assignee.modeId && !modeAvailable(provider, model, assignee.modeId)) {
    throw new CoordinatorError('invalid_mode')
  }
  if (!remote) {
    const current = peekProviderModels(providerId)
    if (
      !current ||
      (model !== 'default' && current.currentModelId !== model && !current.models.some((m) => m.modelId === model))
    ) {
      throw new CoordinatorError('invalid_model_or_effort')
    }
  }
  return prepared
}

function resultOf(receipt: Outcome, local: string) {
  return {
    ...receipt,
    operation_id: receipt.operationId,
    ...(receipt.state === 'accepted' && {
      agent_id:
        receipt.chat.nodeId === local
          ? 'ext-' + receipt.chat.chatId
          : remoteAgentId(receipt.chat.nodeId, receipt.chat.chatId),
      chat_id: receipt.chat.chatId,
      request_id: receipt.requestId,
      turn_id: receipt.requestId,
    }),
  }
}

async function localForm(
  { store }: CoordinatorService,
  project: LogicalProject | undefined,
  availableAgents: string[],
): Promise<DispatchConfirmInput> {
  const available = getProviders().filter((p) => p.available && availableAgents.includes(agentTypeForProvider(p.id)))
  const catalog = await agentModelCatalog(
    available.map((p) => agentTypeForProvider(p.id)),
    undefined,
    'external_agent_list_models',
    true,
  )
  return {
    runs: [],
    providers: catalog.flatMap((entry) => {
      const providerId = providerForAgentType(entry.agentType)
      return dispatchProvider(entry, available.find((p) => p.id === providerId)?.label ?? providerId) ?? []
    }),
    // Agents do a project's work. Bots are only offered to a Bot that delegates.
    bots: project
      ? []
      : store.storage
          .listAgents()
          .filter((bot) => !bot.hidden)
          .map((bot) => ({
            botId: bot.id,
            avatarId: bot.avatarId,
            name: bot.name,
            providerId: bot.provider,
            model: bot.model || 'default',
          })),
  }
}

function workspaceName(
  service: CoordinatorService,
  project: LogicalProject | undefined,
  { place, row }: Planned,
  remote?: RemoteCatalog,
) {
  const { nodeId, store } = service
  if (place.kind === 'root') {
    if (remote) throw new CoordinatorError('remote_workspace_required', 422)
    return project?.name || store.storage.getChatMeta(place.coordinatorChatId)?.title || 'Coordinator'
  }
  if (remote) {
    const ws = remote.workspaces.find((w) => w.id === place.workspaceId)
    if (!ws) throw new CoordinatorError('workspace_unavailable', 422)
    return `${remote.label} (${place.nodeId.slice(0, 8)}) · ${ws.project} / ${ws.name}`
  }
  const ws = workspaceFor(store, place.workspaceId)
  // A card brings its repository along; a new worktree of it has no path yet.
  if (row.task)
    return row.worktree === 'new' ? (store.storage.getProject(ws.projectId)?.name ?? ws.name) : ws.worktreePath
  if (
    project &&
    !project.links.some(
      ({ target }) => target.kind === 'repository' && target.nodeId === nodeId && target.id === ws.projectId,
    )
  ) {
    throw new CoordinatorError('repository_not_linked', 403)
  }
  return ws.worktreePath
}

export async function dispatchThreads(
  service: CoordinatorService,
  parent: number,
  project: LogicalProject | undefined,
  args: Record<string, unknown>,
  availableAgents: string[],
) {
  const { store, nodeId } = service
  const turn = getChatTurnStatus(parent).turnId
  if (!turn) throw new CoordinatorError('no_active_turn')
  const owner = store.owner(parent)
  if (owner?.kind === 'bot' && !store.bot(owner.botId).canDelegate)
    throw new CoordinatorError('delegation_disabled', 403)
  const multi = 'runs' in args
  const inputs = multi ? batch.parse(args).runs : [run.parse(args)]
  if (project && inputs.some((input) => input.bot_id)) {
    throw new CoordinatorError('bot_not_in_project', 403, 'Bots do not run project threads. Choose an agent and model.')
  }
  const cards = inputs.flatMap((input) => input.task_id ?? [])
  if (new Set(cards).size !== cards.length)
    throw new CoordinatorError('duplicate_task', 422, 'Dispatch each card once.')
  const plans: Planned[] = inputs.map((input) => {
    const suggested = {
      botId: input.bot_id,
      providerId: input.agent_type && providerForAgentType(input.agent_type),
      model: input.model,
      effort: input.effort,
    }
    if (input.task_id) {
      if (!project) throw new CoordinatorError('project_required', 403)
      const task = assertConversationDispatch(store.storage, input.task_id)
      if (store.projectOfTask(nodeId, task)?.logicalProjectId !== project.logicalProjectId)
        throw new CoordinatorError('task_not_linked', 403)
      const worktree = input.worktree ?? (input.workspace_id ? 'shared' : task.workspaceMode)
      const last = task.executionChatId != null ? store.storage.getChatMeta(task.executionChatId) : undefined
      return {
        row: {
          operationId: randomUUID(),
          task: { id: task.id, number: task.number, title: task.title },
          description: taskConversationTitle(task),
          prompt: input.prompt ?? '',
          workspace: '',
          worktree,
          locked: {},
          // Given to the same agent again, it keeps the permission mode it had.
          suggested: {
            ...suggested,
            ...(last?.providerId === suggested.providerId &&
              last?.metadata?.modeId && { modeId: last.metadata.modeId }),
          },
        },
        place: {
          kind: 'workspace',
          nodeId,
          workspaceId: taskPlace(store.storage, task, worktree, input.workspace_id).id,
        },
      }
    }
    const { description = '', prompt = '' } = input
    const target = input.target_node_id ?? nodeId
    if (!multi && target !== nodeId && !input.workspace_id) throw new CoordinatorError('remote_workspace_required', 422)
    const workspaceId = input.workspace_id ?? (target === nodeId ? project?.workspaceId : undefined)
    return {
      row: {
        operationId: randomUUID(),
        description,
        prompt,
        workspace: '',
        directory: input.directory,
        worktree: input.worktree,
        locked: {},
        suggested,
      },
      place: workspaceId
        ? { kind: 'workspace', nodeId: target, workspaceId }
        : { kind: 'root', nodeId: target, coordinatorChatId: parent },
    }
  })
  const groups = new Map<string, Group>()
  const outcomes = new Map<string, Promise<Outcome> | Outcome>()
  const unavailable = new Map<string, string>()
  const targets = new Set(plans.map((plan) => plan.place.nodeId))
  await Promise.all(
    [...targets].map(async (target) => {
      try {
        const remote = target === nodeId ? undefined : await projectCatalog(project, target)
        const form = remote
          ? { providers: remote.providers, bots: remote.bots, runs: [] }
          : await localForm(service, project, availableAgents)
        if (!form.providers.length) throw new CoordinatorError('provider_unavailable', 422)
        groups.set(target, { form, remote, waiting: new Map() })
      } catch (error) {
        if (!multi) throw error
        unavailable.set(target, error instanceof CoordinatorError ? error.code : 'catalog_unavailable')
      }
    }),
  )
  if (getChatTurnStatus(parent).turnId !== turn) throw new CoordinatorError('turn_changed')

  const userText = currentUserText(parent) ?? ''
  const rows = plans.map((plan) => plan.row)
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
      const duplicateLabel =
        remote &&
        [...remoteNodes].some((id) => {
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
          row.workspace = workspaceName(service, project, plan, remote)
        } catch (error) {
          if (!multi || !(error instanceof CoordinatorError)) throw error
          fail(plan, error.code)
          continue
        }
        // Dispatching a card is always confirmed in the form, with what the user named filled in.
        const { locked, direct } = row.task ? { locked: {}, direct: undefined } : selections[index]
        row.locked = locked
        store.stageDispatch(nodeId, parent, row.operationId, plan)
        if (direct) {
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
  await Promise.all(
    [...groups].map(async ([target, group]) => {
      const { waiting, form } = group
      if (!waiting.size) return
      const approved: string[] = []
      const decision = await requestHostElicitation(parent, {
        message: 'Choose who will run these threads',
        form: true,
        meta: { kind: 'operon/dispatch-confirm', tool_name: 'dispatch_confirm', tool_params: form },
        acceptAnswers: (raw) => {
          const parsed = answers.safeParse(raw)
          if (!parsed.success || getChatTurnStatus(parent).turnId !== turn) return false
          const rows = parsed.data.runs
          if (
            !rows.some((row) => row.selected) ||
            rows.length !== waiting.size ||
            new Set(rows.map((r) => r.operationId)).size !== rows.length
          )
            return false
          try {
            store.write(() => {
              for (const answer of rows) {
                const plan = waiting.get(answer.operationId)
                if (!plan) throw new CoordinatorError('invalid_operation')
                const choice = selected(plan.row, answer, form, target)
                store.confirmDispatch(
                  nodeId,
                  parent,
                  answer.operationId,
                  choice ? prepare(service, parent, plan, choice, group) : 'skipped',
                )
              }
            })
          } catch (error) {
            if (error instanceof CoordinatorError) {
              // The form only learns that it was refused, so leave the reason here.
              console.warn('[coordinator] dispatch confirmation refused:', error.code)
              return false
            }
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
    }),
  )
  const runs = await Promise.all(plans.map(async ({ row }) => resultOf(await outcomes.get(row.operationId)!, nodeId)))
  const result = multi ? { runs } : runs[0]
  if (!runs.some((run) => run.state === 'accepted')) return result
  return {
    ...result,
    message:
      'Accepted threads report back automatically. Acknowledge the dispatch and end this turn. Do not poll for results.',
  }
}
