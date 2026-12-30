import type { LogicalProject, WorkItem } from '@shared/coordinators'
import { toast } from 'sonner'
import type { OpenChat } from './active-conversations'
import { useCoordinatorUiStore, type ThreadOrigin } from '@/stores/coordinator-ui-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { useEditorStore } from '@/stores/editor-store'
import { useProjectStore } from '@/stores/project-store'
import { findWorkspace } from './workspace-nav'
import { chatTabId, localChat } from './chat-ref'
import type { EditorTab } from '@/types/editor'

/**
 * Root threads stay on their owner's page. Repository threads open in the
 * workbench with a link back to the Project or Bot.
 * `localNodeId`: this machine's id as the Coordinator reported it.
 */
export function openWorkItem(
  item: WorkItem,
  options: {
    localNodeId: string
    origin: ThreadOrigin
    openChat: OpenChat
    /** It is a thread this Coordinator started (an agent's own conversation). */
    dispatched?: boolean
    unavailableMessage: string
  },
): void {
  const { origin } = options
  if (
    options.dispatched &&
    item.workspaceId == null &&
    item.worker !== 'webhook' &&
    item.chat.nodeId === (origin.nodeId ?? options.localNodeId)
  ) {
    const { title, providerId } = item
    const thread = { chatId: item.chat.chatId, title, providerId, cwd: item.cwd }
    const nav = useNavigationStore.getState()
    nav.requestChatLatest(thread.chatId)
    nav.showMain(
      origin.kind === 'bot'
        ? { kind: 'bot', botId: origin.botId, nodeId: origin.nodeId, thread }
        : { kind: 'project', logicalProjectId: origin.logicalProjectId, nodeId: origin.nodeId, thread },
    )
    return
  }
  if (item.chat.nodeId !== options.localNodeId) {
    void openRemoteChat(item, options.origin, options.dispatched).catch(() => toast.message(options.unavailableMessage))
    return
  }
  useCoordinatorUiStore.getState().setThreadOrigin(localChat(item.chat.chatId), options.origin)
  useNavigationStore.getState().requestChatLatest(item.chat.chatId)
  // A root thread runs in its Coordinator's folder. Do not show the previous
  // repository's files or worktree actions alongside it.
  if (item.workspaceId == null && useProjectStore.getState().activeWorkspaceId != null) {
    useProjectStore.getState().setActiveWorkspace(null)
  }
  options.openChat({
    chatId: item.chat.chatId,
    workspaceId: item.workspaceId,
    title: item.title,
    ...(options.dispatched ? { subAgent: true } : {}),
  })
}

/** Open a chat of another machine in the workbench, loading its repositories first when needed. */
export async function openRemoteChat(
  item: Pick<WorkItem, 'chat' | 'title' | 'workspaceId' | 'providerId'>,
  origin?: ThreadOrigin,
  dispatched?: boolean,
) {
  const { nodeId } = item.chat
  const existing = useEditorStore.getState().findChatTab(item.chat)
  const workspaceId = existing ? existing.workspaceId : item.workspaceId
  if (workspaceId != null) {
    if (!findWorkspace(workspaceId, nodeId)) {
      const before = useNavigationStore.getState().main
      await useProjectStore.getState().loadRemoteProjects(nodeId)
      if (useNavigationStore.getState().main !== before) return
    }
    const workspace = findWorkspace(workspaceId, nodeId)
    if (!workspace) throw new Error('workspace_unavailable')
    useProjectStore.getState().setActiveWorkspace(workspaceId, workspace.projectId, nodeId)
  } else {
    useProjectStore.getState().setActiveWorkspace(null)
  }
  if (origin) useCoordinatorUiStore.getState().setThreadOrigin(item.chat, origin)
  useNavigationStore.getState().showWorkbench()
  useEditorStore
    .getState()
    .openChatTab(existing?.tabId ?? chatTabId(item.chat), item.title, undefined, item.providerId, dispatched)
}

export function isDispatchedChat(project: LogicalProject | undefined, chatId: number, nodeId: string): boolean {
  return (
    project?.links.some(
      (link) =>
        link.origin === 'dispatched' &&
        link.target.kind === 'chat' &&
        link.target.id === chatId &&
        link.target.nodeId === nodeId,
    ) ?? false
  )
}

/** The Project a chat is linked to (as a thread or added by hand). */
export function projectOfChat(
  projects: readonly LogicalProject[],
  chatId: number,
  nodeId?: string,
): { project: LogicalProject; linkId: string; origin: 'manual' | 'dispatched' } | undefined {
  for (const project of projects) {
    if (project.archived) continue
    const link = project.links.find(
      (l) =>
        l.target.kind === 'chat' &&
        l.target.id === chatId &&
        l.target.nodeId === (nodeId ?? project.coordinatorRef.nodeId),
    )
    if (link) return { project, linkId: link.linkId, origin: link.origin }
  }
  return undefined
}

/**
 * A chat that becomes a Coordinator's main chat leaves the workbench: its tab
 * turns into a hidden one (as a side chat is), so the conversation and its
 * live turn carry over to the Project page without a cleanup or a reload.
 */
export function moveChatOutOfWorkbench(chatId: number, nodeId?: string): void {
  const found = useEditorStore.getState().findChatTab({ chatId, nodeId })
  if (!found) return
  const hide = (bucket: { tabs: EditorTab[]; activeTabId: string }) => {
    const tabs = bucket.tabs.map((t) => (t.id === found.tabId ? { ...t, isSideChat: true } : t))
    const shown = tabs.filter((t) => !t.isSideChat)
    const activeTabId = bucket.activeTabId === found.tabId ? (shown.at(-1)?.id ?? '') : bucket.activeTabId
    return { tabs, activeTabId }
  }
  useEditorStore.setState((s) => {
    if (s.tabs.some((t) => t.id === found.tabId)) return hide({ tabs: s.tabs, activeTabId: s.activeTabId })
    const workspaceStates = { ...s.workspaceStates }
    for (const [key, bucket] of Object.entries(workspaceStates)) {
      if (bucket.tabs.some((t) => t.id === found.tabId)) workspaceStates[key] = hide(bucket)
    }
    return { workspaceStates }
  })
}
