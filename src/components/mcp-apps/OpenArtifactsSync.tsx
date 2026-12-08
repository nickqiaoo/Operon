import { useEffect } from 'react'
import type {
  OpenArtifactsHostAction,
  OpenArtifactsHostFrame,
  OpenArtifactsHostResult,
} from '@shared/open-artifacts'
import { localChat } from '@/lib/chat-ref'
import { requestVia, transportFor } from '@/lib/api-client'
import { subscribeEvents } from '@/lib/event-stream'
import { routeAppLink } from '@/lib/mcp-app-navigation'
import { startNewChatInWorkspace } from '@/lib/new-chat'
import { mainWorkspaceOf } from '@/lib/workspace-actions'
import { useEditorStore } from '@/stores/editor-store'
import { queueAppMessage } from '@/stores/mcp-app-context'
import { useNavigationStore } from '@/stores/navigation-store'
import { projectsOn, useProjectStore } from '@/stores/project-store'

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

function resolveStartWorkspace(artifactRoot?: string): { workspaceId: number; projectId: number; worktreePath: string } | null {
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

async function handleOpenArtifactsAction(action: OpenArtifactsHostAction): Promise<OpenArtifactsHostResult> {
  try {
    if (action.kind === 'wake') {
      if (action.chatId != null) {
        ensureChatTabOpen(action.chatId, {
          workspaceId: action.workspaceId,
          title: action.chatTitle,
          providerId: action.providerId,
        })
      }
      await queueAppMessage(
        action.text,
        { target: 'active', send: true },
        action.chatId,
        undefined,
        action.draftSession,
      )
      return { ok: true, status: 'delivered' }
    }

    if (action.kind === 'open') {
      if (action.chatId != null) {
        ensureChatTabOpen(action.chatId, {
          workspaceId: action.workspaceId,
          title: action.chatTitle,
          providerId: action.providerId,
        })
      }
      const link = `operon://plugins/open-artifacts/app/ShowArtifact?path=${encodeURIComponent('/a/' + action.artifactId)}`
      await routeAppLink(link, undefined, action.chatId, action.draftSession)
      return { ok: true, opened: true }
    }

    const target = resolveStartWorkspace(action.root)
    if (!target) {
      return { ok: false, error: 'Open a project workspace first' }
    }
    const tabId = await startNewChatInWorkspace(target.workspaceId, target.projectId, undefined, action.providerId)
    if (action.artifactId) {
      const link = `operon://plugins/open-artifacts/app/ShowArtifact?path=${encodeURIComponent('/a/' + action.artifactId)}`
      await routeAppLink(link, undefined, undefined, tabId).catch(() => {})
    }
    if (action.prompt?.trim()) {
      await queueAppMessage(action.prompt, { target: 'active', send: true }, undefined, undefined, tabId)
    }
    return { ok: true, draftSession: tabId, workspace: target.worktreePath }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Open Artifacts action failed' }
  }
}

/**
 * Global renderer listener for built-in Open Artifacts harness callbacks
 * (`wake.deliver`, `host.open`, `session.start`).
 */
export function OpenArtifactsSync() {
  useEffect(() => {
    const seen = new Set<string>()
    const subscription = subscribeEvents<OpenArtifactsHostFrame>('open-artifacts', {
      onEvent: (frame) => {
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
