import type { ScopedChatStorageAdapter, ChannelStorageAdapter, ProjectStorageAdapter } from '../../storage/interface.js'
import { planChannelRewake, wakeUpChatForRecovery } from './agent-orchestrator.js'
import { canWake, streamOfChat, unreadIn } from './session-stream.js'

type Storage = ChannelStorageAdapter & ProjectStorageAdapter & ScopedChatStorageAdapter

// Reset stale runtime status without automatically waking any Chat.
export function resetAgentSessionsOnStartup(storage: Storage): void {
  const bindings = [
    ...storage.listScopedChats({ scopeKind: 'app' }),
    ...storage.listScopedChats({ scopeKind: 'thread' }),
    ...storage.listScopedChats({ scopeKind: 'task' }),
    ...storage.listScopedChats({ scopeKind: 'telegram' }),
    ...storage.listScopedChats({ scopeKind: 'slack' }),
  ]
  for (const binding of bindings) {
    if (binding.status !== 'active') continue
    storage.updateScopedChat(binding.id, { status: 'idle' })
  }
}

// Explicit recovery only. Unknown deliveries never appear in unreadIn.
export async function recoverAgentSessions(storage: Storage): Promise<void> {
  const bindings = [
    ...storage.listScopedChats({ scopeKind: 'app' }),
    ...storage.listScopedChats({ scopeKind: 'thread' }),
  ]

  for (const binding of bindings) {
    // Only recover bindings that were previously online
    if (binding.status === 'offline') continue

    const stream = streamOfChat(storage, binding)
    if (!stream) continue
    const channelId = stream.channelId
    const channel = storage.getChannel(channelId)
    if (!channel) continue

    let needsRecovery = false

    // Unread messages that warrant a turn? (Same rule as turn end, so agent-only
    // chatter past the follow-up limit doesn't wake it after a restart either.)
    const unread = unreadIn(storage, binding.agentId, stream)
    if (unread.some(canWake) && planChannelRewake(binding)) needsRecovery = true

    if (needsRecovery) {
      try {
        await wakeUpChatForRecovery(binding.id)
      } catch (err) {
        console.error(
          `[Recovery] Failed to resume binding ${binding.id} (agent=${binding.agentId} channel=${channelId}):`,
          err,
        )
      }
    } else {
      // Reset to idle — the previous 'active' status is stale after restart
      storage.updateScopedChat(binding.id, { status: 'idle' })
    }
  }
}
