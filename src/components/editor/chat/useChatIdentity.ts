import { useMemo } from 'react'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { useChatNodeId, useChatRef } from '@/lib/chat-api-context'
import { parseWorkspaceBucketKey, type ChatRef } from '@/lib/chat-ref'
import type { ComposerScope } from '@/stores/composer-scope'
import { useEditorStore } from '@/stores/editor-store'
import type { EditorTab } from '@/types/editor'

type EditorState = ReturnType<typeof useEditorStore.getState>

/** The page a chat belongs to when it is not a workbench tab: a Project, a Bot, a review. */
export interface CoordinatorScope {
  key?: `coordinator/${string}`
  workspaceId?: number
  cwd?: string
  chatId?: number
}

/** Which conversation a panel shows, and what kind of conversation it is. */
export interface ChatIdentity {
  /** The tab's id (`chat:123`, or `chat:<uuid>` before the first send). */
  chatId: string
  tab: EditorTab | undefined
  /** The saved conversation's id; undefined until the first send. */
  dbChatId: number | undefined
  /** This chat on its machine, which chat-keyed stores are indexed by. */
  chatRef: ChatRef | undefined
  /** The machine the chat lives on; undefined for this one. */
  nodeId: string | undefined
  providerId: string | undefined
  /** The workspace the chat runs in. */
  workspaceId: number | null
  /**
   * Whose pending context (quotes, line comments, annotations) goes out with a
   * message. A Project's page has no single workspace, so it has a key of its own.
   */
  composerScope: ComposerScope
  coordinator: CoordinatorScope | undefined
  coordinatorTitle: string | undefined
  /** Shown inside a page (a Project's thread), not as a tab. */
  embedded: boolean
  isMobile: boolean

  /** A Bot's page: its messages are laid out as a chat between two people. */
  isBotHome: boolean
  /** The assistant beside a pull request. */
  isReviewChat: boolean
  /** Any chat on a Project's page. */
  isProjectChat: boolean
  /** A Project's main chat, the one that can move to another agent. */
  isProjectMainChat: boolean
}

/** A tab by id in the current bucket or any parked one. */
export function findTab(state: EditorState, tabId: string): EditorTab | undefined {
  const current = state.tabs.find((tab) => tab.id === tabId)
  if (current) return current
  for (const bucket of Object.values(state.workspaceStates)) {
    const parked = bucket.tabs.find((tab) => tab.id === tabId)
    if (parked) return parked
  }
  return undefined
}

export function useChatIdentity({
  chatId,
  providerId,
  embeddedThread,
  coordinator,
  coordinatorTitle,
}: {
  chatId: string
  providerId?: string
  embeddedThread?: EditorTab
  coordinator?: CoordinatorScope
  coordinatorTitle?: string
}): ChatIdentity {
  const nodeId = useChatNodeId()
  const isMobile = useIsMobileShell()
  // Of the bucket holding this tab — on the chat's machine, like the tab itself.
  const workspaceId = useEditorStore((state) => {
    if (coordinator) return coordinator.workspaceId ?? null
    if (state.tabs.some((tab) => tab.id === chatId)) return state.currentWorkspaceId
    for (const [key, workspace] of Object.entries(state.workspaceStates)) {
      if (workspace.tabs.some((tab) => tab.id === chatId)) return parseWorkspaceBucketKey(key).workspaceId
    }
    return null
  })
  const tab = useEditorStore((state) => embeddedThread ?? findTab(state, chatId))
  const dbChatId = tab?.chatId
  const chatRef = useChatRef(dbChatId)
  const embedded = !!embeddedThread

  return useMemo<ChatIdentity>(() => {
    const isProjectChat = !!coordinator?.key?.startsWith('coordinator/project/')
    return {
      chatId,
      tab,
      dbChatId,
      chatRef,
      nodeId,
      providerId,
      workspaceId,
      composerScope: coordinator?.key ?? workspaceId,
      coordinator,
      coordinatorTitle,
      embedded,
      isMobile,
      isBotHome: !!coordinator?.key?.startsWith('coordinator/bot/'),
      isReviewChat: !!coordinator?.key?.startsWith('coordinator/review/'),
      isProjectChat,
      // CoordinatorChatSurface registers main chats as hidden side tabs too.
      isProjectMainChat: isProjectChat && dbChatId != null && coordinator?.chatId === dbChatId,
    }
  }, [
    chatId,
    tab,
    dbChatId,
    chatRef,
    nodeId,
    providerId,
    workspaceId,
    coordinator,
    coordinatorTitle,
    embedded,
    isMobile,
  ])
}
