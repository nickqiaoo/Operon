import { useCallback } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { gitBranchesQuery } from '@/lib/git-queries'
import { moveDraftToWorkspace } from '@/lib/new-chat'
import { queryClient } from '@/lib/query-client'
import { createAutoWorkspace } from '@/lib/workspace-actions'
import { draftWorktreeIntent, useDraftChatStore } from '@/stores/draft-chat-store'
import { useEditorStore } from '@/stores/editor-store'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import type { ChatIdentity } from './useChatIdentity'

export type PrepareWorktree = (beforeMove?: (workspaceId: number) => void) => Promise<number>

/** Cuts the worktree a draft asked for and moves its tab into it. Resolves to the new workspace. */
export function useDraftWorktree({ chatId, nodeId, workspaceId }: ChatIdentity): PrepareWorktree {
  const intl = useIntl()
  return useCallback(
    async (beforeMove) => {
      const intent = draftWorktreeIntent(chatId)
      const project = projectsOn(useProjectStore.getState(), nodeId).find((p) =>
        p.workspaces.some((w) => w.id === workspaceId),
      )
      const workspace = project?.workspaces.find((w) => w.id === workspaceId)
      const draft = useDraftChatStore.getState()
      if (intent.creating) throw Error('Worktree creation already in progress.')
      draft.setCreating(chatId, true)
      const create = async () => {
        if (!project || !workspace) throw Error('Workspace unavailable.')
        const base =
          intent.baseBranch ??
          (await queryClient.fetchQuery(gitBranchesQuery(workspace.worktreePath, nodeId))).find(
            (b) => b.current && !b.remote,
          )?.name
        const created = await createAutoWorkspace(project, { base }, nodeId)
        beforeMove?.(created.id)
        draft.clear(chatId)
        const editor = useEditorStore.getState()
        if (editor.activeTabId === chatId) moveDraftToWorkspace(chatId, created.id, project.id, nodeId)
        else editor.moveTabToWorkspace(chatId, created.id)
        return created.id
      }
      return create().catch((error: unknown) => {
        draft.setCreating(chatId, false)
        toast.error(
          intl.formatMessage({ id: 'draftChat.worktreeFailed', defaultMessage: 'Could not create the worktree' }),
          {
            description: error instanceof Error ? error.message : String(error),
          },
        )
        throw error
      })
    },
    [chatId, nodeId, workspaceId, intl],
  )
}
