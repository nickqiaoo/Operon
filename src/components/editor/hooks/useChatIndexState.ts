import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { UIMessage } from 'ai'
import {
  applyMessageToChatIndex,
  buildChatIndexState,
  createEmptyChatIndexSources,
  createEmptyChatIndexState,
  type ChatIndexSources,
  type ChatIndexState,
} from '../utils/chat-derived'
import { createDerivedStore } from './derived-store'

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((value) => b.has(value))

// Entries are re-parsed from tool parts on every pass, so compare by content.
// They are small (one per external agent run), so JSON is cheap enough.
const sameMap = <V>(a: Map<string, V>, b: Map<string, V>) =>
  a.size === b.size &&
  [...a].every(([key, value]) => {
    const other = b.get(key)
    return other === value || (other !== undefined && JSON.stringify(other) === JSON.stringify(value))
  })

const createChatIndexStore = () =>
  createDerivedStore<ChatIndexState, ChatIndexSources>(() => ({
    state: createEmptyChatIndexState(),
    sources: createEmptyChatIndexSources(),
  }))

/** Reads the messages that are new or changed since the last call. */
function indexMessages(store: ReturnType<typeof createChatIndexStore>, chatId: string, messages: UIMessage[]) {
  const entry = store.open(chatId)
  const lastMessage = messages[messages.length - 1]
  const sources = entry.sources

  const resetState = () => {
    const nextState = createEmptyChatIndexState()
    const alreadyEmpty =
      sources.initialized &&
      sources.processedCount === 0 &&
      entry.state.backgroundTaskIds.size === 0 &&
      entry.state.externalAgentTasksById.size === 0 &&
      entry.state.externalAgentNotificationsByTaskId.size === 0

    entry.sources = {
      ...createEmptyChatIndexSources(),
      initialized: true,
      processedCount: messages.length,
      lastMessageId: lastMessage?.id,
      lastMessageParts: lastMessage?.parts ?? [],
    }
    entry.state = nextState
    if (!alreadyEmpty) {
      store.show(nextState)
    }
  }

  if (messages.length === 0) {
    resetState()
    return
  }

  const shouldRebuild =
    !sources.initialized ||
    sources.processedCount > messages.length ||
    (sources.processedCount > 0 &&
      messages[Math.min(sources.processedCount - 1, messages.length - 1)]?.id !== sources.lastMessageId)

  if (shouldRebuild) {
    const rebuilt = buildChatIndexState(messages)
    entry.sources = rebuilt.sources
    entry.state = rebuilt.state
    store.show(rebuilt.state)
    return
  }

  let nextState = entry.state
  let changed = false

  const cloneState = () => {
    if (changed) return
    nextState = {
      backgroundTaskIds: new Set(nextState.backgroundTaskIds),
      externalAgentTasksById: new Map(nextState.externalAgentTasksById),
      externalAgentNotificationsByTaskId: new Map(nextState.externalAgentNotificationsByTaskId),
    }
    changed = true
  }

  // The message that was last may have gone on since: a streaming reply does, many
  // times a second. Only the parts that are new objects, and by identity: looking at
  // what the tools returned would read megabytes each time in a long turn.
  const previousLast = messages[sources.processedCount - 1]
  const changedParts = previousLast?.parts?.filter((part, index) => part !== sources.lastMessageParts[index])
  if (previousLast && changedParts?.length) {
    cloneState()
    applyMessageToChatIndex(nextState, { ...previousLast, parts: changedParts })
  }

  for (let index = sources.processedCount; index < messages.length; index += 1) {
    cloneState()
    applyMessageToChatIndex(nextState, messages[index])
  }

  sources.initialized = true
  sources.processedCount = messages.length
  sources.lastMessageId = lastMessage?.id
  sources.lastMessageParts = lastMessage?.parts ?? []

  if (changed) {
    // Every streamed chunk re-applies the last message into fresh collections.
    // Keep the ones whose content didn't change, and skip the state update (a
    // second, synchronous render of the whole chat panel per chunk, since this
    // is a layout effect) when none did.
    const previous = entry.state
    const backgroundTaskIds = sameSet(previous.backgroundTaskIds, nextState.backgroundTaskIds)
      ? previous.backgroundTaskIds
      : nextState.backgroundTaskIds
    const externalAgentTasksById = sameMap(previous.externalAgentTasksById, nextState.externalAgentTasksById)
      ? previous.externalAgentTasksById
      : nextState.externalAgentTasksById
    const externalAgentNotificationsByTaskId = sameMap(
      previous.externalAgentNotificationsByTaskId,
      nextState.externalAgentNotificationsByTaskId,
    )
      ? previous.externalAgentNotificationsByTaskId
      : nextState.externalAgentNotificationsByTaskId
    if (
      backgroundTaskIds !== previous.backgroundTaskIds ||
      externalAgentTasksById !== previous.externalAgentTasksById ||
      externalAgentNotificationsByTaskId !== previous.externalAgentNotificationsByTaskId
    ) {
      entry.state = { backgroundTaskIds, externalAgentTasksById, externalAgentNotificationsByTaskId }
      store.show(entry.state)
    }
  }
}

export function useChatIndexState({
  chatId,
  messages,
  historyLoaded,
}: {
  chatId: string
  messages: UIMessage[]
  historyLoaded: boolean
}) {
  const [store] = useState(createChatIndexStore)
  const chatIndexState = useSyncExternalStore(store.subscribe, store.getState)

  useLayoutEffect(() => {
    if (historyLoaded) indexMessages(store, chatId, messages)
    else store.open(chatId)
  }, [store, chatId, historyLoaded, messages])

  return useMemo(
    () => ({
      backgroundTaskIds: chatIndexState.backgroundTaskIds,
      externalAgentTasks: Array.from(chatIndexState.externalAgentTasksById.values()),
      externalAgentNotificationsByTaskId: chatIndexState.externalAgentNotificationsByTaskId,
    }),
    [chatIndexState],
  )
}
