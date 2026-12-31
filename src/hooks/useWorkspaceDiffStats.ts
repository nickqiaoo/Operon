import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { LOCAL_NODE, nodeEntries } from '@/lib/chat-ref'
import { diffStatQuery } from '@/lib/git-queries'
import { useProjectStore } from '@/stores/project-store'
import { useChatRunningStore } from '@/stores/chat-running-store'
import { projectSidebarEntries } from '@/components/project/workspace-groups'

/** Enough to keep a long sidebar from firing one git process per row all at once. */
const CONCURRENCY = 4

/**
 * Keeps the sidebar's per-workspace +N/-N current: loads it for visible directory rows once
 * the list is known, one row's again when a turn there ends (that is when an agent's edits
 * land), and the ones not read lately when the window comes back into focus (edits made
 * outside the app).
 */
export function useWorkspaceDiffStats(): void {
  const projects = useProjectStore((s) => s.projects)
  const queryClient = useQueryClient()

  // As a string: `projects` is a new list on every sync, and mostly says the same.
  const rowsKey = JSON.stringify(
    projects.flatMap((project) => {
      // Spec rows have no diff badge; their execution worktrees need no request.
      // Dispatched agents' worktrees do: the agent's row under its parent shows it.
      const entries = projectSidebarEntries(project, [], [])
      return (
        [...entries.workspaces, ...entries.dispatched]
          // A workspace whose directory is gone has nothing to diff.
          .filter((workspace) => !workspace.missing && workspace.worktreePath)
          .map((workspace): [number, string] => [workspace.id, workspace.worktreePath])
      )
    }),
  )

  useEffect(() => {
    const pathOf = new Map(JSON.parse(rowsKey) as [number, string][])

    // Rows read within the query's stale time are left as they are.
    const refresh = async () => {
      const queue = [...new Set(pathOf.values())]
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
          for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
            // A worktree that is gone or not a repo just shows no count.
            await queryClient.fetchQuery(diffStatQuery(path)).catch(() => undefined)
          }
        }),
      )
    }

    void refresh()
    window.addEventListener('focus', refresh)
    const unsubscribe = useChatRunningStore.subscribe((state, previous) => {
      if (state.turns === previous.turns) return
      const running = nodeEntries(state.turns, LOCAL_NODE)
      const ended = new Set<string>()
      for (const [chatId, turn] of nodeEntries(previous.turns, LOCAL_NODE)) {
        const path = turn.workspaceId != null && !running.has(chatId) ? pathOf.get(turn.workspaceId) : undefined
        if (path) ended.add(path)
      }
      for (const path of ended) {
        void queryClient.fetchQuery({ ...diffStatQuery(path), staleTime: 0 }).catch(() => undefined)
      }
    })
    return () => {
      window.removeEventListener('focus', refresh)
      unsubscribe()
    }
  }, [rowsKey, queryClient])
}
