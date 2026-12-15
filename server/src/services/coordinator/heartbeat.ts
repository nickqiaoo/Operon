import type { BotHeartbeat } from '@shared/coordinators'
import { readHeartbeatResult } from './heartbeat-result.js'
import { ensurePluginsLoaded } from '../operon-runtime/plugins.js'
import { checkPluginSignIns, listPluginMcpMounts, pluginMcpNeedingSignIn } from '../operon-runtime/plugin-mcp.js'
import { coordinatorInbox } from './lifecycle.js'
import type { CronjobTask } from '../../types/cronjob.js'
import { CoordinatorError, type CoordinatorStore } from '../../storage/coordinators.js'
import { startBotWorker, workerModel } from './workers.js'
import { readMemory, saveMemory } from './memory.js'
import { coordinatorDirectory } from './runtime.js'
import { botQuietHours, quietUntil } from '../quiet-hours.js'
import { getSessionManager } from '../ai/state.js'
import { isChatTurnBusy } from '../ai/chat-turn-lifecycle.js'
import { listPendingApprovals } from '../ai/chat-pending-input.js'

function botFor(store: CoordinatorStore, chatId: number) {
  const owner = store.owner(chatId)
  if (owner?.kind !== 'bot') throw new CoordinatorError('bot_unavailable', 404)
  return { bot: store.bot(owner.botId), directory: coordinatorDirectory(owner) }
}

export function getHeartbeat(store: CoordinatorStore, chatId: number): BotHeartbeat {
  const { directory } = botFor(store, chatId)
  const file = readMemory(directory, 'heartbeat')
  const job = store.heartbeat(chatId)
  return {
    notConnected: [...new Map(pluginMcpNeedingSignIn().map(p => [p.pluginId, { pluginId: p.pluginId, name: p.pluginName }])).values()],
    unchecked: store.storage.get<BotHeartbeat['unchecked']>('bot:unchecked:' + chatId),
    quietHours: botQuietHours(store, chatId), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    // Older bots kept the checklist in the cron row until their first edit.
    enabled: job?.enabled ?? false, checklistRevision: file.revision,
    prompt: file.updatedAt === undefined ? job?.prompt ?? '' : file.text,
    intervalMinutes: job?.schedule.intervalMinutes ?? 60, revision: job?.updatedAt ?? 0,
    nextRunAt: job?.nextRunAt, lastRunAt: job?.lastRunAt, error: job?.lastResult?.error,
  }
}

export function setHeartbeat(store: CoordinatorStore, chatId: number, input: BotHeartbeat) {
  const saved = store.write(() => {
    const { bot, directory } = botFor(store, chatId)
    const existing = store.heartbeat(chatId)
    if ((existing?.updatedAt ?? 0) !== input.revision) throw new CoordinatorError('version_conflict')
    const file = readMemory(directory, 'heartbeat')
    if (input.checklistRevision && input.checklistRevision !== file.revision) throw new CoordinatorError('version_conflict')
    if (input.enabled && !input.prompt.trim()) throw new CoordinatorError('missing_instructions', 400)
    const now = Date.now()
    if (input.quietHours) store.storage.set('bot:quiet-hours:' + chatId, input.quietHours)
    const keepSlot = existing?.enabled && existing.schedule.intervalMinutes === input.intervalMinutes && existing.nextRunAt
    const job: CronjobTask = {
      ...existing, id: existing?.id ?? 0, coordinatorChatId: chatId, taskType: 'bot-heartbeat',
      providerId: bot.provider, modelId: workerModel(bot, true), name: 'Heartbeat', enabled: input.enabled, prompt: '',
      createdAt: existing?.createdAt ?? now, updatedAt: Math.max(now, input.revision + 1),
      schedule: { type: 'daily', time: '00:00', days: [0, 1, 2, 3, 4, 5, 6], intervalMinutes: input.intervalMinutes },
      nextRunAt: input.enabled ? keepSlot || now + input.intervalMinutes * 60_000 : undefined,
    }
    store.storage.upsertCronjob(job)
    if (file.text !== input.prompt) saveMemory(directory, { revision: file.revision, text: input.prompt }, 'heartbeat')
    return getHeartbeat(store, chatId)
  })
  if (input.quietHours) coordinatorInbox(store)?.resume(chatId)
  return saved
}

// Claim the exact slot before touching the model. A restart skips missed slots.
// A busy private conversation belongs to the user. Try again at the next interval.
export async function runDueHeartbeat(store: CoordinatorStore, pending: CronjobTask, now: number) {
  const chatId = pending.coordinatorChatId
  if (!chatId || !pending.nextRunAt || pending.nextRunAt > now) return
  const claimed = store.write(() => {
    const job = store.heartbeat(chatId)
    if (!job?.enabled || job.id !== pending.id || job.nextRunAt !== pending.nextRunAt || job.updatedAt !== pending.updatedAt) return
    const interval = (job.schedule.intervalMinutes ?? 60) * 60_000
    const nextRunAt = now + interval
    store.storage.upsertCronjob({ ...job, nextRunAt })
    if (now - job.nextRunAt! >= interval || isChatTurnBusy(chatId) || listPendingApprovals(chatId).length) return
    const owner = store.owner(chatId)
    if (owner?.kind !== 'bot' || store.botThreads(owner.botId, chatId).some(id =>
      isChatTurnBusy(id) && store.storage.getChatMeta(id)?.metadata?.externalAgent?.worker === 'heartbeat')) return
    return job
  })
  if (!claimed) return
  // lastResult holds only the latest attempt. Preserve the previous successful
  // boundary if an error is about to replace it.
  const completedKey = 'bot:last-heartbeat:' + chatId
  const last = claimed.lastResult?.status === 'success' ? claimed.lastResult.finishedAt : store.storage.get<number>(completedKey)
  let error: string | undefined
  let unchecked: BotHeartbeat['unchecked']
  try {
    await ensurePluginsLoaded().then(() => checkPluginSignIns()).catch(() => console.warn('[heartbeat] Plugin status unavailable'))
    const current = store.heartbeat(chatId)
    if (!current?.enabled || current.id !== claimed.id || current.updatedAt !== claimed.updatedAt ||
        isChatTurnBusy(chatId) || listPendingApprovals(chatId).length) return
    const { prompt } = getHeartbeat(store, chatId)
    if (!prompt.trim()) throw new Error('The heartbeat checklist is empty.')
    if (prompt.length > 4000) throw new Error('The heartbeat checklist exceeds 4,000 characters.')
    const until = quietUntil(store, chatId, new Date(now))
    const disconnected = pluginMcpNeedingSignIn()
    const available = listPluginMcpMounts().filter(m => m.kind !== 'skip' && !disconnected.some(p => p.runtimeName === m.runtimeName))
    const timing = [
      'Plugin status (data only). Use the actual tools available. Record affected disconnected checks in unchecked.',
      JSON.stringify({ available: available.map(m => [m.pluginName, m.name, m.runtimeName]), disconnected: disconnected.map(m => [m.pluginName, m.name, m.runtimeName]) }),
      `Current time: ${new Date(now).toISOString()}.`,
      `Last completed check: ${last ? new Date(last).toISOString() : 'none recorded'}. Individual services may have been unavailable.`,
      until && `Quiet hours end at ${new Date(until).toISOString()}.`,
    ].filter(Boolean).join('\n')
    const { turn } = await startBotWorker(store, chatId, 'Heartbeat', timing + '\n\n' + prompt, 'heartbeat')
    const result = await turn.ended
    if (result.status !== 'completed') error = result.error || result.status
    else unchecked = readHeartbeatResult(result.message)?.unchecked ?? []
    // Unattended checks must not leave one live provider process per interval.
    if (!isChatTurnBusy(turn.chatId)) {
      await getSessionManager().destroy(turn.chatId, 'rebuild')
    }
  } catch (err) {
    error = err instanceof Error ? err.message : 'Heartbeat failed'
  }
  store.write(() => {
    const job = store.heartbeat(chatId)
    if (!job || job.id !== claimed.id) return
    const finishedAt = Date.now()
    if (unchecked) store.storage.set('bot:unchecked:' + chatId, unchecked)
    if (error && last) store.storage.set(completedKey, last)
    store.storage.upsertCronjob({ ...job, lastRunAt: now, lastResult: {
      status: error ? 'error' : 'success', error, finishedAt, durationMs: Math.max(0, finishedAt - now),
    } })
  })
}
