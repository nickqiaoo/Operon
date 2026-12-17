import { useState } from "react"
import { CoordinatorChatSurface } from "./CoordinatorChatSurface"

/** How many main chats stay mounted under the one on screen. */
const KEEP_MOUNTED = 6

interface StackEntry {
  nodeId?: string
  chatId: number
  title: string
}

/**
 * The main chats opened on a page, stacked: the current one on top, the ones
 * opened before it kept mounted beneath (draft, scroll and a running turn's
 * view survive switching between Projects), oldest dropped past a few.
 */
export function CoordinatorChatStack({ current, active, children, conversationHeader, composerHeader }: {
  current: StackEntry
  active: boolean
  children?: React.ReactNode
  conversationHeader?: React.ReactNode
  composerHeader?: React.ReactNode
}) {
  const [entries, setEntries] = useState<StackEntry[]>([current])
  const same = (entry: StackEntry) => entry.chatId === current.chatId && entry.nodeId === current.nodeId
  if (!same(entries[entries.length - 1])) {
    setEntries((prev) => [...prev.filter(e => !same(e)), current].slice(-KEEP_MOUNTED))
  }
  return (
    <>
      {entries.map((entry) => {
        const shown = same(entry)
        return (
          <div key={`${entry.nodeId ?? "local"}/${entry.chatId}`} className="absolute inset-0 bg-background" aria-hidden={!shown} inert={!shown}
            style={{ opacity: shown ? 1 : 0, zIndex: shown ? 1 : 0, pointerEvents: shown ? "auto" : "none" }}>
            <CoordinatorChatSurface nodeId={entry.nodeId} chatId={entry.chatId} title={shown ? current.title : entry.title}
              composerHeader={shown ? composerHeader : undefined} conversationHeader={shown ? conversationHeader : undefined} emptyState={shown ? children : undefined} visible={shown && active} />
          </div>
        )
      })}
    </>
  )
}
