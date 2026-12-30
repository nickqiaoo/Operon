import { waitForChatTurnIdle } from '../ai/chat-turn-lifecycle.js'
import { clearPendingApprovals } from '../ai/chat-pending-input.js'
import type { ScopedChat } from '../../types/scoped-chat.js'
import type { ScopedChatStorageAdapter } from '../../storage/interface.js'
import { abortChat } from '../ai.js'
import { getSessionManager } from '../ai/state.js'
import { cancelDebounce } from './debounce-manager.js'

/** Close the identity before any asynchronous teardown. Late callbacks cannot target its replacement. */
export async function resetScopedChat(
  storage: Pick<ScopedChatStorageAdapter, 'rotateChat' | 'updateScopedChat'>,
  binding: ScopedChat,
  replace = true,
): Promise<void> {
  cancelDebounce('binding:' + binding.id)
  const parents = [binding.id]
  const previous = binding.metadata?.waitingForStop
  if (Array.isArray(previous)) parents.push(...previous.filter(Number.isSafeInteger))
  const next = storage.rotateChat(binding.id, replace, parents)
  abortChat(binding.id)
  clearPendingApprovals(binding.id)
  // Load the runtime integrations only after revocation. They depend on the
  // agent orchestrator themselves and cannot be initialized during import.
  const { listExternalAgents } = await import('../external-agent.js')
  const { stopRemoteAgent, remoteAgentStatus } = await import('../remote-agents.js')
  const children = parents
    .flatMap((parent) => listExternalAgents(parent))
    .filter(
      (child) =>
        !child.remoteParent &&
        !child.assistantActivityId &&
        (child.status === 'running' || child.status === 'queued' || child.status === 'interrupted'),
    )
  const stop = async (id: number) => {
    if (id !== binding.id) {
      abortChat(id)
      clearPendingApprovals(id)
    }
    await getSessionManager().destroy(id)
    if (!(await waitForChatTurnIdle(id))) throw new Error('Chat is still stopping')
  }
  const stopped = await Promise.allSettled([
    stop(binding.id),
    ...children.map(async (child) => {
      if (!child.remote) return stop(child.childChatId)
      await stopRemoteAgent(child.parentChatId, child.agentId)
      const status = await remoteAgentStatus(child.parentChatId, child.agentId)
      if (status.status === 'running' || status.status === 'queued') throw new Error('Remote agent is still stopping')
    }),
  ])
  if (stopped.some((r) => r.status === 'rejected')) {
    console.warn('[scoped-chat] Stop unconfirmed', binding.id)
    return
  }
  if (next) storage.updateScopedChat(next, { metadata: { waitingForStop: null } })
}
