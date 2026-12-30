// The user inbox's view of conversations waiting on a person: a pending request
// raises a `chat_needs_input` notification (user-facing turns only), and once a
// chat has none left the unread row retires. The pending state itself lives in
// chat-pending-input.ts; this is one subscriber to it. The inbox detail pane
// lists pendings via GET /ai/pending-approvals and resolves them through the
// normal POST /permission-response path like every other approval surface.

import { notificationIcon } from '../../../../shared/notification-sender.js'
import { quietUntil } from '../quiet-hours.js'
import { getChatHistoryService, getChatStorage, getNotificationStorage } from './state.js'
import { notify, emitCounts } from '../notification-service.js'
import { emitInboxEvent } from '../channel-bus.js'
import { subscribePendingInput, type PendingApproval } from './chat-pending-input.js'

/** Resolve the owner, not the executor of a project or channel assignment. */
export function botInputContext(chatId: number) {
  const store = getChatStorage()?.coordinators
  if (!store) return
  const meta = getChatHistoryService()?.getChatMeta(chatId)
  const binding = meta?.metadata?.externalAgent
  if (binding?.remoteParent || binding?.assistantActivityId || binding?.worker === 'heartbeat') return
  const homeChatId = binding?.parentChatId ?? chatId
  const owner = store.owner(homeChatId)
  if (owner?.kind !== 'bot') return
  const bot = store.storage.getAgent(owner.botId)
  return {
    id: owner.botId,
    name: bot?.name || 'Bot',
    avatarId: bot?.avatarId,
    homeChatId,
    threadTitle: binding && (binding.description || meta?.title),
    quiet: quietUntil(store, homeChatId) !== undefined,
  }
}

function announce(chatId: number, approval: PendingApproval, firstPending: boolean): void {
  if (!approval.userFacing) return
  const storage = getNotificationStorage()
  if (!storage) return
  const { toolName, origin } = approval
  const meta = getChatHistoryService()?.getChatMeta(chatId)
  const owner = botInputContext(chatId)
  // A Bot can also be acting in a channel or a project. Use its name and
  // artwork without giving that conversation the home chat's routing or quiet hours.
  const bot = owner ?? (meta?.botId != null ? getChatStorage()?.coordinators?.storage.getAgent(meta.botId) : undefined)
  notify(storage, {
    kind: 'chat_needs_input',
    severity: 'action',
    sourceKey: `chat:${chatId}`,
    chatId,
    workspaceId: meta?.workspaceId ?? null,
    // A turn can request several approvals back to back; only the first one takes
    // the chat from "running" to "waiting on you", so only that one is worth a
    // phone push. The rest still refresh the inbox row (the tool name in it
    // should be current) with push suppressed.
    push: firstPending && !owner?.quiet,
    agentId: bot?.id,
    icon: notificationIcon(bot ?? undefined, meta?.providerId),
    title: bot ? [bot.name, owner?.threadTitle].filter(Boolean).join(' · ') : meta?.title?.trim() || 'Workspace chat',
    // Name the sub-agent: this conversation launched a workflow and is now idle,
    // so an unattributed "waiting for approval" reads as if the chat itself were
    // stuck.
    body: origin
      ? toolName === 'AskUserQuestion'
        ? `Sub-agent ${origin} asked you a question`
        : `Sub-agent ${origin} is waiting for approval · ${toolName}`
      : toolName === 'AskUserQuestion' || toolName === 'ask_user'
        ? bot
          ? 'Question for you'
          : 'The agent asked you a question'
        : toolName === 'ExitPlanMode'
          ? bot
            ? 'Plan ready for review'
            : 'The agent proposed a plan for review'
          : `Waiting for approval · ${toolName}`,
  })
}

/**
 * Once a chat has nothing pending left, its needs-input row stops asking: it
 * drops out of Needs you (severity → info) and stays in the history. When the
 * user answered, it is read too. A turn that ended on its own keeps its read
 * state — chat_complete re-raises the same sourceKey row unless the chat is on
 * screen, and then nothing else would ever settle it.
 *
 * Read rows are settled as well: viewing the chat reads the row while the
 * approval is still open, and only marking unread rows read left those asking
 * forever.
 */
function retire(chatId: number, markRead: boolean): void {
  const storage = getNotificationStorage()
  if (!storage) return
  try {
    const changed = storage.notificationSettleNeedsInput(`chat:${chatId}`, { markRead })
    for (const id of changed) {
      const row = storage.notificationGet(id)
      if (row) emitInboxEvent({ type: 'notification_upsert', notification: row })
    }
    if (changed.length > 0) emitCounts(storage)
  } catch (err) {
    console.error('[Inbox] retiring needs-input row failed:', err)
  }
}

subscribePendingInput((change) => {
  if (change.reason === 'requested') announce(change.chatId, change.approval, change.first)
  else if (change.reason === 'resolved' && change.pending.length === 0) retire(change.chatId, true)
  else if (change.reason === 'cleared') {
    // No chat_complete will replace a worker's expired request.
    const worker = getChatHistoryService()?.getChatMeta(change.chatId)?.metadata?.externalAgent?.worker
    retire(change.chatId, !!worker)
  }
})
