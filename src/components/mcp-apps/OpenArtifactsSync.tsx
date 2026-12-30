import { useEffect, useRef } from 'react'
import { useIntl } from 'react-intl'
import type {
  OpenArtifactsHostAction,
  OpenArtifactsHostFrame,
  OpenArtifactsHostResult,
  OpenArtifactsView,
} from '@shared/open-artifacts'
import { chatTabId, localChat } from '@/lib/chat-ref'
import { requestVia, transportFor } from '@/lib/api-client'
import { subscribeEvents } from '@/lib/event-stream'
import { hasMcpAppWebview, routeAppLink } from '@/lib/mcp-app-navigation'
import { startNewChatInWorkspace } from '@/lib/new-chat'
import { describeArtifactView } from '@/lib/open-artifacts-view'
import { mainWorkspaceOf } from '@/lib/workspace-actions'
import { useEditorStore } from '@/stores/editor-store'
import { queueAppMessage, setContextDetail, useAppComposer } from '@/stores/mcp-app-context'
import { resolveLocale, useLocaleStore } from '@/stores/locale-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { useTabsStore } from '@/stores/tabs-store'

function answerAction(id: string, result: OpenArtifactsHostResult): Promise<unknown> {
  return requestVia(transportFor(undefined), '/open-artifacts/actions/' + encodeURIComponent(id), {
    method: 'POST',
    body: JSON.stringify(result),
  }).catch(() => {})
}

function isPathInside(child: string, parent: string): boolean {
  const normChild = child.replace(/\/+$/, '')
  const normParent = parent.replace(/\/+$/, '')
  return normChild === normParent || normChild.startsWith(normParent + '/')
}

function resolveStartWorkspace(
  artifactRoot?: string,
): { workspaceId: number; projectId: number; worktreePath: string } | null {
  const store = useProjectStore.getState()
  const localProjects = projectsOn(store, null)

  // 1. Prefer the local workspace whose directory contains the artifact root.
  if (artifactRoot) {
    for (const project of localProjects) {
      for (const workspace of project.workspaces) {
        if (workspace.worktreePath && isPathInside(artifactRoot, workspace.worktreePath)) {
          return { workspaceId: workspace.id, projectId: project.id, worktreePath: workspace.worktreePath }
        }
      }
    }
  }

  // 2. Otherwise use the active local project's main checkout (matches ⌘N New Chat).
  const activeProject =
    localProjects.find((p) => p.id === store.activeProjectId) ??
    localProjects.find((p) => p.workspaces.some((w) => w.id === store.activeWorkspaceId))
  if (activeProject) {
    const main = mainWorkspaceOf(activeProject) ?? activeProject.workspaces[0]
    if (main) {
      return { workspaceId: main.id, projectId: activeProject.id, worktreePath: main.worktreePath }
    }
  }

  // 3. Fallback to the first available local workspace.
  for (const project of localProjects) {
    const main = mainWorkspaceOf(project) ?? project.workspaces[0]
    if (main) {
      return { workspaceId: main.id, projectId: project.id, worktreePath: main.worktreePath }
    }
  }
  return null
}

function ensureChatTabOpen(
  chatId: number,
  opts: { workspaceId?: number; title?: string; providerId?: string } = {},
): void {
  const navigation = useNavigationStore.getState()
  navigation.showWorkbench()
  const editor = useEditorStore.getState()
  const existing = editor.findChatTab(localChat(chatId))
  const workspaceId = existing ? existing.workspaceId : (opts.workspaceId ?? null)
  const shouldSwitchWorkspace = existing
    ? existing.workspaceId !== editor.currentWorkspaceId || editor.currentNodeId != null
    : workspaceId != null || editor.currentNodeId != null
  if (shouldSwitchWorkspace) {
    const project =
      workspaceId == null
        ? undefined
        : useProjectStore.getState().projects.find((p) => p.workspaces.some((w) => w.id === workspaceId))
    useProjectStore.getState().setActiveWorkspace(workspaceId, project?.id)
  }
  const tabId = useEditorStore
    .getState()
    .openChatTab(existing?.tabId ?? `chat:${chatId}`, opts.title, undefined, opts.providerId)
  useEditorStore.getState().setTabChatId(tabId, chatId)
}

type WakeAction = Extract<OpenArtifactsHostAction, { kind: 'wake' }>

const artifactLink = (artifactId: string) =>
  `operon://plugins/open-artifacts/app/ShowArtifact?path=${encodeURIComponent('/a/' + artifactId)}`

/** The conversation on the left, on this machine; undefined on any other page. */
function visibleConversation(): { tabId: string; chatId?: number } | undefined {
  const scope = useTabsStore.getState().coordinator
  if (scope)
    return scope.nodeId || scope.chatId == null
      ? undefined
      : { tabId: chatTabId({ chatId: scope.chatId }), chatId: scope.chatId }
  if (useNavigationStore.getState().main.kind !== 'workbench') return undefined
  const editor = useEditorStore.getState()
  const tab = editor.tabs.find((t) => t.id === editor.activeTabId && t.type === 'chat' && !t.nodeId && !t.isSideChat)
  return tab && { tabId: tab.id, chatId: tab.chatId ?? undefined }
}

/** Starts a conversation on the left and moves the artifact to its side. */
async function startConversation(action: WakeAction): Promise<{ tabId: string; chatId?: number }> {
  const target = resolveStartWorkspace(action.root)
  if (!target) throw Error('Open a project workspace first')
  const tabId = await startNewChatInWorkspace(target.workspaceId, target.projectId)
  // A panel opened while the left was empty is already beside it.
  const shown = useTabsStore
    .getState()
    .right.tabs.some(
      ({ payload: p }) =>
        p.type === 'mcp-app' && p.tool === 'ShowArtifact' && p.chatId == null && p.editorTabId == null,
    )
  // The message still goes out if the artifact can't be shown beside it.
  if (action.artifactId && !shown)
    await routeAppLink(artifactLink(action.artifactId), undefined, undefined, tabId).catch(() => {})
  return { tabId }
}

/**
 * Which conversation a message from an artifact page belongs to. Artifacts have no conversation
 * of their own: it is the one on the left. Only when none is there (the Apps page) does a new
 * one start; and a page open outside Operon goes back to the chat that last worked on it.
 */
async function conversationFor(action: WakeAction): Promise<{ tabId?: string; chatId?: number }> {
  const left = visibleConversation()
  const url = `open-artifacts://artifact/${action.artifactId}`
  if (left && useAppComposer.getState().groups[left.tabId]?.some((g) => g.contextKey === url)) return left
  const main = useNavigationStore.getState().main
  if (main.kind === 'apps' && main.selection?.tool === 'ShowArtifact') return startConversation(action)
  if (action.lastChat) {
    const { chatId, workspaceId, chatTitle, providerId } = action.lastChat
    if (left?.chatId !== chatId) ensureChatTabOpen(chatId, { workspaceId, title: chatTitle, providerId })
    return { chatId }
  }
  return left ?? startConversation(action)
}

async function handleOpenArtifactsAction(action: OpenArtifactsHostAction): Promise<OpenArtifactsHostResult> {
  try {
    if (action.kind === 'open') {
      if (action.lastChat && visibleConversation()?.chatId !== action.lastChat.chatId) {
        const { chatId, workspaceId, chatTitle, providerId } = action.lastChat
        ensureChatTabOpen(chatId, { workspaceId, title: chatTitle, providerId })
      }
      await routeAppLink(artifactLink(action.artifactId), undefined, action.lastChat?.chatId)
      return { ok: true, opened: true }
    }
    const { chatId, tabId } = await conversationFor(action)
    await queueAppMessage(action.text, { target: 'active', send: !action.stale }, chatId, undefined, tabId)
    return { ok: true, status: action.stale ? 'drafted' : 'delivered' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Open Artifacts action failed' }
  }
}

/**
 * Global renderer side of the built-in Open Artifacts plugin: sends what the person writes in an
 * artifact page to the conversation on the left, and keeps the composer chip on what is selected.
 */
export function OpenArtifactsSync() {
  const intl = useIntl()
  const intlRef = useRef(intl)
  intlRef.current = intl
  const locale = useLocaleStore((s) => resolveLocale(s.localeOverride))
  useEffect(() => {
    if (!hasMcpAppWebview()) return
    void requestVia(transportFor(undefined), '/open-artifacts/locale', {
      method: 'POST',
      body: JSON.stringify({ locale }),
    }).catch(() => {})
  }, [locale])
  useEffect(() => {
    // Only the desktop app shows artifact pages. A browser connected at the same time would
    // send every message a second time.
    if (!hasMcpAppWebview()) return
    const seen = new Set<string>()
    const show = (view: OpenArtifactsView) => setContextDetail(view.url, describeArtifactView(view, intlRef.current))
    const subscription = subscribeEvents<OpenArtifactsHostFrame>('open-artifacts', {
      onEvent: (frame) => {
        if (frame.type === 'view') return show(frame.view)
        if (frame.type === 'sync') frame.views.forEach(show)
        const actions = frame.type === 'sync' ? frame.actions : [frame.action]
        for (const action of actions) {
          if (seen.has(action.id)) continue
          seen.add(action.id)
          void handleOpenArtifactsAction(action).then((result) => answerAction(action.id, result))
        }
      },
    })
    return () => subscription.close()
  }, [])
  return null
}
