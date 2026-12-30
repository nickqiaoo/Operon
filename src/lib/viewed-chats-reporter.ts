import { apiOn } from './chat-api-context'
import { hasAppFocus, onAppFocusChange } from './app-foreground'

/**
 * Tells the server which chats this window has in front of the user, so a turn
 * that finishes in one of them skips the inbox (they watched it finish). Every
 * visible ChatPanel registers here — split panes can show several at once — and
 * the union is reported only while the window is visible and focused.
 *
 * The server expires a report after ~75s, so while anything is on screen it is
 * re-sent on a heartbeat; a closed tab simply stops beating.
 */

const HEARTBEAT_MS = 30_000

const clientId =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `client-${Date.now()}-${Math.random().toString(36).slice(2)}`

const surfaces = new Map<symbol, { chatId: number; nodeId?: string }>()
/** The assistant's thread is not a chat row, so it is reported as a flag beside the ids. */
const assistantSurfaces = new Set<symbol>()
let lastSent = new Map<string | undefined, number[]>()
let lastSentAssistant = false
let heartbeat: ReturnType<typeof setInterval> | null = null
let stopListening: (() => void) | undefined

function onScreen(): boolean {
  return document.visibilityState === 'visible' && hasAppFocus()
}

function currentChatIds() {
  const nodes = new Map<string | undefined, number[]>()
  if (onScreen())
    for (const { chatId, nodeId } of surfaces.values()) {
      const ids = nodes.get(nodeId) ?? []
      if (!ids.includes(chatId)) ids.push(chatId)
      nodes.set(nodeId, ids)
    }
  return nodes
}

function currentAssistant(): boolean {
  return onScreen() && assistantSurfaces.size > 0
}

function send(nodeId: string | undefined, chatIds: number[], assistant: boolean): void {
  apiOn(nodeId)
    .inboxSetViewing({ clientId, chatIds, assistant })
    .catch(() => {
      // Best effort: a missed report only means one extra inbox row.
    })
}

function sync(): void {
  if (surfaces.size || assistantSurfaces.size) {
    stopListening ??= onAppFocusChange(sync)
  } else {
    stopListening?.()
    stopListening = undefined
  }
  const chatIds = currentChatIds()
  const assistant = currentAssistant()
  if (assistant && !chatIds.has(undefined)) chatIds.set(undefined, [])
  for (const nodeId of new Set([...lastSent.keys(), ...chatIds.keys()])) {
    const ids = chatIds.get(nodeId) ?? []
    if (ids.join(',') !== lastSent.get(nodeId)?.join(',') || (!nodeId && assistant !== lastSentAssistant)) {
      send(nodeId, ids, !nodeId && assistant)
    }
  }
  lastSent = chatIds
  lastSentAssistant = assistant
  const anything = chatIds.size > 0
  if (anything && heartbeat == null) {
    heartbeat = setInterval(() => {
      for (const [nodeId, ids] of lastSent) send(nodeId, ids, !nodeId && lastSentAssistant)
    }, HEARTBEAT_MS)
  } else if (!anything && heartbeat != null) {
    clearInterval(heartbeat)
    heartbeat = null
  }
}

/** Register a chat surface that is currently shown. Returns the unregister. */
export function registerViewedChat(chatId: number, nodeId?: string): () => void {
  const key = Symbol('chat-surface')
  surfaces.set(key, { chatId, nodeId })
  sync()
  return () => {
    surfaces.delete(key)
    sync()
  }
}

/**
 * Register the assistant's thread as shown, so what it says while you read it does not also
 * land in the inbox or buzz your phone. Returns the unregister.
 */
export function registerViewedAssistant(): () => void {
  const key = Symbol('assistant-surface')
  assistantSurfaces.add(key)
  sync()
  return () => {
    assistantSurfaces.delete(key)
    sync()
  }
}
