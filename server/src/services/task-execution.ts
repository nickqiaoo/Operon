import type { ChatStorageAdapter, TaskStorageAdapter } from '../storage/interface.js'
import type { Task } from '../types/task.js'
import { isChatTurnBusy } from './ai/chat-turn-lifecycle.js'
import { selfNodeId } from './local-identity.js'
import { readRunView } from './workflow/store.js'
import { isTaskTitlePending } from './task-title.js'

/**
 * A task as the board shows it: with its title still being generated, with the
 * conversation it was dispatched to and whether that is working, and with a Spec's design/review workflows counted as running (they run before, or
 * alongside, the Spec's task sessions).
 */
export function withTaskExecution<T extends Task | null>(
  storage: TaskStorageAdapter & Partial<Pick<ChatStorageAdapter, 'getChatMeta' | 'coordinators'>>,
  input: T,
): T {
  let task = input && isTaskTitlePending(input.id) ? { ...input, titlePending: true } : input
  const project = task ? storage.coordinators?.projectOfTask(selfNodeId(), task) : undefined
  if (task && project) task = { ...task, project }
  // A Bot's session has its status in storage; a conversation's is whether it has a turn.
  const chatId = task?.executionStatus == null ? task?.executionChatId : null
  const chat = chatId != null ? storage.getChatMeta?.(chatId) : undefined
  if (task && chatId != null && chat) {
    // Null for an ordinary conversation, which opens in its workspace instead of a project.
    const dispatcher = chat.metadata?.externalAgent?.operationId
      ? storage.coordinators?.owner(chat.metadata.externalAgent.parentChatId)
      : undefined
    task = {
      ...task,
      executionStatus: isChatTurnBusy(chatId) ? 'active' : 'idle',
      executionAgent: { id: -1, name: chat.providerId ?? '', provider: chat.providerId ?? '', model: chat.model ?? '' },
      conversation: {
        chatId,
        title: chat.title ?? '',
        workspaceId: chat.workspaceId ?? null,
        providerId: chat.providerId ?? '',
        ...(chat.model && { model: chat.model }),
        ...(chat.thinkingLevel && { effort: chat.thinkingLevel }),
        ...(chat.metadata?.modeId && { modeId: chat.metadata.modeId }),
        logicalProjectId: dispatcher?.kind === 'project' ? dispatcher.logicalProjectId : null,
      },
    }
  }
  if (!task || task.specStage == null || task.executionStatus === 'active') return task
  const run = storage.specRunGet(task.id)
  const workflow = run?.workflowRunId ? readRunView(run.workflowRunId) : undefined
  const agent =
    workflow?.status === 'running' ? workflow.agents.find((a) => a.state === 'running' && a.agentType) : undefined
  if (!agent?.agentType) return task
  return {
    ...task,
    executionStatus: 'active',
    executionAgent: { id: -1, name: agent.label, provider: agent.agentType, model: agent.modelId ?? '' },
  }
}
