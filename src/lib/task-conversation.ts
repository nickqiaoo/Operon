import type { SpecChatRef } from '@shared/spec'
import type { Task } from '@/types/task'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { localChat } from './chat-ref'
import { openRemoteChat } from './coordinator-navigation'

/**
 * Open the conversation working on a card, beside its files. A thread of a
 * Project keeps the link back to that Project. `openChat` is how the shell
 * opens a chat of this machine; one on `nodeId` opens the way remote chats do.
 */
export async function openTaskConversation(
  task: Pick<Task, 'conversation' | 'project' | 'executionChatId'>,
  { nodeId, openChat }: { nodeId?: string; openChat?: (chat: SpecChatRef) => void },
): Promise<void> {
  const chat = task.conversation
  if (!chat) return
  const { chatId, title, workspaceId, providerId, logicalProjectId } = chat
  const origin = logicalProjectId
    ? { kind: 'project' as const, logicalProjectId, nodeId, title: task.project?.name ?? '' }
    : undefined
  if (nodeId) {
    await openRemoteChat(
      { chat: { chatId, nodeId }, title, workspaceId: workspaceId ?? undefined, providerId },
      origin,
      !!origin,
    )
    return
  }
  if (origin) useCoordinatorUiStore.getState().setThreadOrigin(localChat(chatId), origin)
  useNavigationStore.getState().requestChatLatest(chatId)
  openChat?.({ chatId, title, providerId, workspaceId, subAgent: !!origin, updatedAt: 0 })
}
