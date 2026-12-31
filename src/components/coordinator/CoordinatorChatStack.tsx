import { useLayoutEffect, useMemo, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { ChatPanel } from '@/components/editor/ChatPanel'
import { useNavigationStore } from '@/stores/navigation-store'
import { useTabsStore } from '@/stores/tabs-store'
import { chatKey, chatTabId } from '@/lib/chat-ref'
import { moveChatOutOfWorkbench } from '@/lib/coordinator-navigation'
import { CoordinatorChatSurface } from './CoordinatorChatSurface'
import { usePhonePanels } from './PhonePanels'
import type { CoordinatorThread } from '@shared/coordinators'
import type { EditorTab } from '@/types/editor'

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
export function CoordinatorChatStack({
  current,
  ownerKind,
  active,
  children,
  conversationHeader,
  composerHeader,
}: {
  ownerKind: 'bot' | 'project'
  current: StackEntry
  active: boolean
  children?: React.ReactNode
  conversationHeader?: React.ReactNode
  composerHeader?: React.ReactNode
}) {
  const thread = useNavigationStore((s) => (s.main.kind === ownerKind ? s.main.thread : undefined))
  const previewingHome = usePhonePanels()?.previewingHome
  const [entries, setEntries] = useState<StackEntry[]>([current])
  const same = (entry: StackEntry) => entry.chatId === current.chatId && entry.nodeId === current.nodeId
  if (!same(entries[entries.length - 1])) {
    setEntries((prev) => [...prev.filter((e) => !same(e)), current].slice(-KEEP_MOUNTED))
  }
  return (
    <>
      {entries.map((entry) => {
        const shown = (!thread || !!previewingHome) && same(entry)
        return (
          <div
            key={`${entry.nodeId ?? 'local'}/${entry.chatId}`}
            className="absolute inset-0 bg-background"
            aria-hidden={!shown}
            inert={!shown}
            style={{ opacity: shown ? 1 : 0, zIndex: shown ? 1 : 0, pointerEvents: shown ? 'auto' : 'none' }}
          >
            <CoordinatorChatSurface
              nodeId={entry.nodeId}
              chatId={entry.chatId}
              title={shown ? current.title : entry.title}
              composerHeader={shown ? composerHeader : undefined}
              conversationHeader={shown ? conversationHeader : undefined}
              emptyState={shown ? children : undefined}
              visible={shown && active}
            />
          </div>
        )
      })}
      {thread && (
        <ExpandedThread
          key={chatTabId({ chatId: thread.chatId, nodeId: current.nodeId })}
          thread={thread}
          parent={current}
          active={active}
        />
      )}
    </>
  )
}

// Keep the owner's panels and terminal, but give the thread its own chat and draft.
function ExpandedThread({
  thread,
  parent,
  active,
}: {
  thread: CoordinatorThread
  parent: StackEntry
  active: boolean
}) {
  const { nodeId } = parent
  const { chatId, title, providerId } = thread
  const phone = usePhonePanels()
  const cwd = useTabsStore((s) =>
    s.coordinator?.chatId === chatId && s.coordinator.nodeId === nodeId ? s.coordinator.cwd : undefined,
  )
  const tab = useMemo<EditorTab>(
    () => ({
      id: chatTabId({ chatId, nodeId }),
      type: 'chat',
      chatId,
      nodeId,
      title,
      providerId,
      isSubAgent: true,
      isSideChat: true,
    }),
    [chatId, nodeId, title, providerId],
  )
  const coordinator = useMemo(
    () => ({
      key: `coordinator/thread/${chatKey({ chatId, nodeId })}` as const,
      cwd,
    }),
    [chatId, nodeId, cwd],
  )
  useLayoutEffect(() => moveChatOutOfWorkbench(chatId, nodeId), [chatId, nodeId])
  const back = () => {
    const nav = useNavigationStore.getState()
    if (nav.main.kind === 'bot' || nav.main.kind === 'project') nav.showMain({ ...nav.main, thread: undefined })
  }
  return (
    <div
      hidden={phone?.previewingHome}
      className="absolute inset-0 z-10 flex flex-col bg-background"
      data-testid="expanded-thread"
    >
      {/* On a phone the page's own title bar already goes back to the owner. */}
      {!phone && (
        <div className="flex min-w-0 items-center gap-2 px-3 py-2 text-sm">
          <button
            data-testid="header-coordinator-origin"
            className="flex max-w-[45%] items-center gap-1 rounded-md px-2 py-1 text-muted-foreground hover:bg-row-hover"
            onClick={back}
          >
            <ArrowLeft className="size-4 shrink-0" />
            <span className="truncate">{parent.title}</span>
          </button>
          <span className="truncate font-medium">{title}</span>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <ChatPanel
          chatId={tab.id}
          providerId={providerId}
          embeddedThread={tab}
          coordinator={coordinator}
          floatingHeader={phone?.native}
          mobileKeyboardOpen={phone?.keyboardOpen}
          visible={active && !phone?.section && !phone?.previewingHome}
        />
      </div>
    </div>
  )
}
