import { useMemo } from 'react'
import type { RevealAgentChat } from '@/lib/agent-chat-navigation'
import { create } from 'zustand'
import { buildChatChildren, type ChatChild } from '@/lib/chat-children'
import { toast } from 'sonner'
import { activateWorkspace } from '@/lib/workspace-nav'
import { remoteMachineNow } from '@/lib/machine-reachability'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useEditorStore } from '@/stores/editor-store'
import { isOnNode, useExternalAgentsStore } from '@/stores/external-agents-store'
import { chatTabId, nodeEntries, nodeKeyOf, type ChatRef } from '@/lib/chat-ref'
import { useProjectStore } from '@/stores/project-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { botOfHomeChat, projectOfMainChat } from '@/lib/coordinator-queries'

export interface ParentChatInfo {
  chatId: number
  botWorker?: boolean
  title: string
  workspaceId: number | null
  providerId?: string | null
}

function parentChatKey(chatId: number, nodeId?: string): string {
  return nodeId ? `${nodeId}:${chatId}` : String(chatId)
}

/** Lightweight cache of child-chat -> parent-chat metadata loaded via chatHistoryGet. */
export const useChatParentStore = create<{
  parents: ReadonlyMap<string, ParentChatInfo>
  setParent: (chatId: number, parent: ParentChatInfo | null, nodeId?: string) => void
}>((set) => ({
  parents: new Map(),
  setParent: (chatId, parent, nodeId) =>
    set((state) => {
      const key = parentChatKey(chatId, nodeId)
      const prev = state.parents.get(key)
      if (parent == null) {
        if (!prev) return state
        const next = new Map(state.parents)
        next.delete(key)
        return { parents: next }
      }
      if (
        prev &&
        prev.chatId === parent.chatId &&
        prev.title === parent.title &&
        prev.workspaceId === parent.workspaceId &&
        prev.providerId === parent.providerId
      ) {
        return state
      }
      const next = new Map(state.parents)
      next.set(key, parent)
      return { parents: next }
    }),
}))

export function useChatParent(chatId: number | undefined, nodeId?: string): ParentChatInfo | null {
  return useChatParentStore((s) => (chatId == null ? null : (s.parents.get(parentChatKey(chatId, nodeId)) ?? null)))
}

/**
 * The agents a chat started, live (see `buildChatChildren`): external agents it
 * dispatched, and — when it is a board task's session — the sub-tasks handed out
 * from it. The stores are pushed; the sub-tasks come with the project tree.
 */
export function useChatChildren(chat: ChatRef | undefined): ChatChild[] {
  const agents = useExternalAgentsStore((s) => s.agents)
  const pendingByChat = useChatPendingInputStore((s) => s.pendingByChat)
  const projects = useProjectStore((s) => s.projects)
  const chatId = chat?.chatId
  const nodeId = chat?.nodeId
  return useMemo(() => {
    if (chatId == null) return []
    // A chat's children are reported by the machine it lives on, with chat ids
    // of that machine. The project tree (board sub-tasks) is this machine's.
    const children = buildChatChildren({
      chatId,
      externalAgents: [...agents.values()].filter((agent) => isOnNode(agent, nodeId)),
      pendingByChat: nodeEntries(pendingByChat, nodeKeyOf(nodeId)),
      pendingOn: (remote) => nodeEntries(pendingByChat, nodeKeyOf(remote)),
      taskChildren: nodeId ? [] : projects.flatMap((p) => p.taskChildren ?? []),
    })
    // Each child on its own machine: the parent's, unless it was started on another.
    return nodeId ? children.map((child) => ({ ...child, nodeId: child.nodeId ?? nodeId })) : children
  }, [chatId, nodeId, agents, pendingByChat, projects])
}

/** Sessions of board sub-tasks, by chat id: they show under their parent's session, not as rows of their own. */
export function useTaskChildChatIds(): ReadonlySet<number> {
  const projects = useProjectStore((s) => s.projects)
  return useMemo(() => new Set(projects.flatMap((p) => (p.taskChildren ?? []).map((c) => c.chatId))), [projects])
}

/**
 * The name of the workspace an agent works in, when it is not the one on screen:
 * its changes are on that branch, not in the worktree the parent shows.
 */
export function useOtherWorkspaceName(workspaceId: number | undefined): string | undefined {
  const currentWorkspaceId = useEditorStore((s) => s.currentWorkspaceId)
  // From the store, so the name appears once a reload brings a new workspace in.
  return useProjectStore((s) => {
    if (workspaceId == null || workspaceId === currentWorkspaceId) return undefined
    for (const project of s.projects) {
      const workspace = project.workspaces.find((w) => w.id === workspaceId)
      if (workspace) return workspace.name
    }
    return undefined
  })
}

/**
 * Bring an external agent's conversation up. Agents no longer open a tab when they
 * start; this is how one gets opened (or focused, when it already is).
 *
 * In its own workspace's editor, like any conversation opened from elsewhere: one
 * working in a workspace of its own goes there, rather than into the parent's tabs
 * where the git panel and files would be another worktree's.
 */
/** How long opening another machine's agent waits for that machine to answer before saying it can't. */
export const REMOTE_SWITCH_WAIT_MS = 3_000

function notReachable(nodeId: string): false {
  const { label, online } = remoteMachineNow(nodeId)
  const machine = label ?? 'The other machine'
  toast(online === false ? `${machine} is offline` : `Can't reach ${machine}`, {
    description: 'This agent runs there. Open it once that machine is back online.',
  })
  return false
}

export async function openChildChat(
  child: Pick<ChatChild, 'childChatId' | 'nodeId' | 'title' | 'providerId' | 'modelId' | 'modeId' | 'workspaceId'>,
  reveal?: RevealAgentChat,
): Promise<boolean> {
  const editor = useEditorStore.getState()
  const ref: ChatRef = child.nodeId
    ? { nodeId: child.nodeId, chatId: child.childChatId }
    : { chatId: child.childChatId }
  // Already open somewhere: that tab, in whatever workspace holds it.
  const existing = editor.findChatTab(ref)
  // Its own workspace, on its own machine: a remote agent's workspace sits under
  // that machine in the tree, and switching there points the whole workbench at it.
  const workspaceId = existing ? existing.workspaceId : child.workspaceId
  const nodeId = existing ? existing.nodeId : child.nodeId
  const here = workspaceId === editor.currentWorkspaceId && (nodeId ?? null) === editor.currentNodeId
  if (workspaceId != null && !here) {
    if (nodeId) {
      // Another machine's agent opens only while that machine answers. Before, a
      // click on one that was away looked dead (its tree request hung for as long
      // as Broker took to give up), and then opened an empty tab saying nothing.
      if (remoteMachineNow(nodeId).unreachable) return notReachable(nodeId)
      const switched = await Promise.race([
        activateWorkspace(workspaceId, nodeId),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), REMOTE_SWITCH_WAIT_MS)),
      ])
      // A machine that answered without that workspace (removed since) still has the chat.
      if (switched === 'timeout' || (switched === false && remoteMachineNow(nodeId).unreachable))
        return notReachable(nodeId)
    } else {
      await activateWorkspace(workspaceId)
    }
  }
  const tabId = useEditorStore
    .getState()
    .openChatTab(
      existing?.tabId ?? chatTabId(ref),
      child.title,
      { modelId: child.modelId ?? 'default', ...(child.modeId ? { modeId: child.modeId } : {}) },
      child.providerId,
      true,
    )
  reveal?.(tabId)
  return true
}

/**
 * Jump back from a child agent session to its parent conversation, switching
 * workspaces first if the parent lives in another worktree.
 */
export async function openParentChat(
  parent: ParentChatInfo,
  nodeId?: string,
  reveal?: RevealAgentChat,
): Promise<boolean> {
  // A Project's main chat or a Bot's Home Chat is shown on its page, never as a tab.
  if (!nodeId) {
    const project = projectOfMainChat(parent.chatId)
    const botId = project ? undefined : botOfHomeChat(parent.chatId)
    if (project || botId != null) {
      useNavigationStore
        .getState()
        .showMain(
          project ? { kind: 'project', logicalProjectId: project.logicalProjectId } : { kind: 'bot', botId: botId! },
        )
      return true
    }
  }
  const editor = useEditorStore.getState()
  const ref: ChatRef = nodeId ? { nodeId, chatId: parent.chatId } : { chatId: parent.chatId }
  const existing = editor.findChatTab(ref)
  const workspaceId = existing ? existing.workspaceId : parent.workspaceId
  const targetNodeId = existing ? existing.nodeId : nodeId
  const here = workspaceId === editor.currentWorkspaceId && (targetNodeId ?? null) === editor.currentNodeId
  if (workspaceId != null && !here) {
    if (targetNodeId) {
      if (remoteMachineNow(targetNodeId).unreachable) return notReachable(targetNodeId)
      const switched = await Promise.race([
        activateWorkspace(workspaceId, targetNodeId),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), REMOTE_SWITCH_WAIT_MS)),
      ])
      if (switched === 'timeout' || (switched === false && remoteMachineNow(targetNodeId).unreachable)) {
        return notReachable(targetNodeId)
      }
    } else {
      await activateWorkspace(workspaceId)
    }
  }
  const tabId = useEditorStore.getState().openChatTab(
    existing?.tabId ?? chatTabId(ref),
    parent.title || 'Chat',
    undefined,
    parent.providerId ?? undefined,
    // In a nested chain, the existing parent may itself be a child agent.
    existing ? undefined : false,
  )
  reveal?.(tabId)
  return true
}
