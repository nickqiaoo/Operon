/** What was read off one chat's messages, and how far into them the reading got. */
export interface DerivedEntry<State, Sources> {
  state: State
  sources: Sources
}

export interface DerivedStore<State, Sources> {
  /** The chat's entry, made on first use. Moving to another chat shows what is known of it. */
  open: (chatId: string) => DerivedEntry<State, Sources>
  /** Hands a new state to React. Skip it when nothing on screen would change. */
  show: (state: State) => void
  getState: () => State
  subscribe: (notify: () => void) => () => void
}

/**
 * Keeps what a chat's messages add up to outside React, for `useSyncExternalStore`.
 * Messages are read as they stream in, a few times a second: only the new ones each
 * time, and React hears about it only when the result is worth another render.
 */
export function createDerivedStore<State, Sources>(
  createEntry: () => DerivedEntry<State, Sources>,
): DerivedStore<State, Sources> {
  const entries = new Map<string, DerivedEntry<State, Sources>>()
  const listeners = new Set<() => void>()
  let openChat: string | undefined
  let shown = createEntry().state

  const show = (state: State) => {
    if (state === shown) return
    shown = state
    for (const notify of listeners) notify()
  }

  return {
    open(chatId) {
      let entry = entries.get(chatId)
      if (!entry) {
        entry = createEntry()
        entries.set(chatId, entry)
      }
      if (openChat !== chatId) {
        openChat = chatId
        show(entry.state)
      }
      return entry
    },
    show,
    getState: () => shown,
    subscribe(notify) {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
  }
}
