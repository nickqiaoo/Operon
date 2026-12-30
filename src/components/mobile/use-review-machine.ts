import { useQueries } from '@tanstack/react-query'
import { useDirectoryMachines } from '@/components/coordinator/Directory'
import { ApiError } from '@/lib/api-client'
import { nodeKeyOf, type NodeKey } from '@/lib/chat-ref'
import { githubLoginQuery } from '@/lib/code-review-queries'
import { useCodeReviewStore } from '@/stores/code-review-store'

export interface ReviewMachine {
  key: NodeKey
  nodeId?: string
  label: string
  online: boolean
  state: 'asking' | 'signed-in' | 'signed-out' | 'not-installed' | 'outdated' | 'failed'
}

/**
 * The machine to ask GitHub through. A pull request belongs to no machine, so any of the
 * account's whose `gh` is signed in will do: the one picked before, then the one
 * this phone is connected to, then the others.
 */
export function useReviewMachine(active: boolean) {
  const { machines, discovering } = useDirectoryMachines()
  const picked = useCodeReviewStore((s) => s.machine)
  const logins = useQueries({
    queries: machines.map(({ nodeId, online }) => ({ ...githubLoginQuery(nodeId), enabled: active && online })),
  })
  const all = machines.map(({ nodeId, label, online }, index): ReviewMachine => {
    const { data, error } = logins[index]
    return {
      key: nodeKeyOf(nodeId),
      nodeId,
      label,
      online,
      state: data
        ? data.isAuthenticated && data.isInstalled
          ? 'signed-in'
          : data.isInstalled
            ? 'signed-out'
            : 'not-installed'
        : // A server from before this page has no such route.
          error
          ? error instanceof ApiError && error.status === 404
            ? 'outdated'
            : 'failed'
          : online
            ? 'asking'
            : 'failed',
    }
  })
  const order = [...all.filter((m) => m.key === picked), ...all.filter((m) => m.key !== picked)]
  // The first that will do, once those before it have said they will not.
  const first = order.find((m) => m.state === 'signed-in' || m.state === 'asking')
  const waiting = discovering && picked !== undefined && !all.some((m) => m.key === picked)
  return {
    machines: all,
    found: !waiting && first?.state === 'signed-in' ? first : undefined,
    asking: waiting || first?.state === 'asking' || (!first && discovering),
    /** Where to say what is missing when none will do. */
    fallback: order.find((m) => m.online) ?? order[0],
    retry: () => {
      for (const [index, login] of logins.entries()) if (machines[index].online) void login.refetch()
    },
  }
}
