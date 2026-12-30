import type { CoordinatorChange } from '@shared/coordinators'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import { subscribePendingInput } from '../ai/chat-pending-input.js'
import { onChatTurnStatus } from '../ai/chat-turn-lifecycle.js'
import { onTaskEvent } from '../channel-bus.js'
import { subscribeExternalAgents } from '../external-agent.js'
import { selfNodeId } from '../local-identity.js'

/** How long work-changed frames for one coordinator are merged. */
export const WORK_CHANGE_WINDOW_MS = 300

/**
 * Throttles work-changed per coordinator. The first change is sent at once.
 * Changes during the following window merge into one frame at its end, and a
 * window that sent something opens another, so a steady stream of changes
 * yields one frame per window and the last change is always sent. Each
 * coordinator has its own window: a busy project never delays another.
 */
export function coalesceWork(send: (coordinatorChatId: number) => void, windowMs = WORK_CHANGE_WINDOW_MS) {
  const windows = new Map<number, { timer: ReturnType<typeof setTimeout>; dirty: boolean }>()
  const open = (id: number) => {
    const timer = setTimeout(() => {
      const entry = windows.get(id)
      if (!entry?.dirty) {
        windows.delete(id)
        return
      }
      send(id)
      open(id)
    }, windowMs)
    timer.unref?.()
    windows.set(id, { timer, dirty: false })
  }
  return {
    change(id: number) {
      const entry = windows.get(id)
      if (entry) {
        entry.dirty = true
        return
      }
      send(id)
      open(id)
    },
    dispose() {
      for (const { timer } of windows.values()) clearTimeout(timer)
      windows.clear()
    },
  }
}

// Invalidation only. No messages, approvals or credentials are copied onto this channel.
export function coordinatorEvents(store: CoordinatorStore): Response {
  const nodeId = selfNodeId()
  const encoder = new TextEncoder()
  const dispose: Array<() => void> = []
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (change: CoordinatorChange) => {
        controller.enqueue(encoder.encode('data: ' + JSON.stringify(change) + '\n\n'))
      }
      const work = coalesceWork((coordinatorChatId) => send({ type: 'work-changed', coordinatorChatId }))
      function refresh(id: number | undefined) {
        if (id) work.change(id)
      }
      function linked(kind: 'chat' | 'task', id: number) {
        for (const project of store.linkedProjects(nodeId, kind, id)) refresh(project.chatId)
      }
      function chatChanged({ chatId }: { chatId: number }) {
        linked('chat', chatId)
        const agent = store.storage.getChatMeta(chatId)?.metadata?.externalAgent
        if (agent && !agent.remoteParent && !agent.assistantActivityId) {
          if (store.owner(agent.parentChatId)?.kind === 'bot') refresh(agent.parentChatId)
          if (agent.botId) refresh(store.botChat(agent.botId))
        }
        const binding = store.storage.getChatScope(chatId)
        if (binding) {
          refresh(store.botChat(binding.agentId))
          if (binding.scopeKind === 'task') linked('task', Number(binding.scopeKey))
        }
      }
      dispose.push(
        // Every other kind of change passes straight through.
        store.subscribe((change) =>
          change.type === 'work-changed' ? refresh(change.coordinatorChatId) : send(change),
        ),
        onChatTurnStatus(chatChanged),
        subscribePendingInput(chatChanged),
        subscribeExternalAgents((event) => {
          if (event.type !== 'sync' && !event.agent.remote) chatChanged({ chatId: event.agent.childChatId })
        }),
        onTaskEvent(null, ({ task }) => {
          linked('task', task.id)
          // A sub-task is on a project through its parent.
          if (task.parentTaskId != null) linked('task', task.parentTaskId)
          if (task.assignedAgentId) refresh(store.botChat(task.assignedAgentId))
        }),
        () => work.dispose(),
      )
    },
    cancel() {
      for (const unsubscribe of dispose) unsubscribe()
    },
  })
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}
