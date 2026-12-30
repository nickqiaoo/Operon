import { useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { diffStatQuery } from '@/lib/git-queries'
import { useProjectStore } from '@/stores/project-store'
import { useStreamingStore } from '@/stores/streaming-store'
import { projectSidebarEntries } from '@/components/project/workspace-groups'

/** Enough to keep a long sidebar from firing one git process per row all at once. */
const CONCURRENCY = 4

/**
 * Keeps the sidebar's per-workspace +N/-N current: loads it for visible directory rows once
 * the list is known, again whenever a turn ends (that is when an agent's edits land),
 * and when the window comes back into focus (edits made outside the app).
 */
export function useWorkspaceDiffStats(): void {
  const projects = useProjectStore((s) => s.projects)
  const queryClient = useQueryClient()
  const streamingCount = useStreamingStore((s) => s.streamingTabIds.size)

  const pathsKey = useMemo(
    // Spec rows have no diff badge; their execution worktrees need no request.
    // Dispatched agents' worktrees do: the agent's row under its parent shows it.
    () =>
      [
        ...new Set(
          projects
            .flatMap((p) => {
              const entries = projectSidebarEntries(p, [], [])
              // A workspace whose directory is gone has nothing to diff.
              return [...entries.workspaces, ...entries.dispatched].filter((w) => !w.missing).map((w) => w.worktreePath)
            })
            .filter(Boolean),
        ),
      ]
        .sort()
        .join('\n'),
    [projects],
  )

  useEffect(() => {
    if (!pathsKey) return
    const paths = pathsKey.split('\n')

    const refresh = async () => {
      const queue = [...paths]
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
          for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
            // A worktree that is gone or not a repo just shows no count.
            await queryClient.fetchQuery({ ...diffStatQuery(path), staleTime: 0 }).catch(() => undefined)
          }
        }),
      )
    }

    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
    // streamingCount: re-read as turns start and end, so finished edits show up.
  }, [pathsKey, streamingCount, queryClient])
}
