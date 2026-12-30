import { queryOptions, skipToken, useQuery } from '@tanstack/react-query'
import type { MacFamily } from '@shared/mac-family'
import { hasDocumentNode } from './web-auth'
import { webDirectory } from './web-machines'
import { api } from './api'
import { getBaseUrlSync } from './api-client'
import { machineShortNames } from './machine-device'
import { apiOn, onNode, useChatNodeId } from './chat-api-context'

/** Other machines of the account, and what this one accepts from them (Remote settings). */
export const delegationKeys = {
  all: ['delegations'] as const,
  // Scoped by backend: the web shell can switch which machine it talks to.
  machines: () => ['delegations', getBaseUrlSync(), 'machines'] as const,
  macIcon: (family: MacFamily | null) => ['delegations', getBaseUrlSync(), 'mac-icon', family] as const,
  settings: () => ['delegations', getBaseUrlSync(), 'settings'] as const,
}

/**
 * The account's machines as `fromNodeId` sees them (`current` is that one).
 * Undefined: this machine.
 */
export const delegationMachinesQuery = (fromNodeId?: string) =>
  queryOptions({
    queryKey: onNode(delegationKeys.machines(), fromNodeId),
    queryFn: (): ReturnType<typeof api.delegationMachines> =>
      !fromNodeId && __APP_TARGET__ === 'web' && hasDocumentNode()
        ? webDirectory()
        : apiOn(fromNodeId).delegationMachines(),
    staleTime: 10_000,
    retry: false,
  })

/** Seen from the machine of the chat in scope; this machine outside a chat. */
export function useDelegationMachines(options?: { enabled?: boolean; refetchInterval?: number }) {
  const fromNodeId = useChatNodeId()
  return useQuery({ ...delegationMachinesQuery(fromNodeId), ...options })
}

/**
 * Another machine of the account as this machine sees it: its name and whether
 * Broker lists it online. Asked of this machine even inside that machine's chat
 * — the chat's own machine is the one that may not be answering. Empty for this
 * machine (`nodeId` undefined) or before the list loads.
 */
export function useMachineStatus(nodeId: string | undefined): {
  label?: string
  /** `label` cut to what tells the account's machines apart. */
  shortName?: string
  online?: boolean
} {
  const { data } = useQuery({ ...delegationMachinesQuery(undefined), enabled: !!nodeId, refetchInterval: 30_000 })
  const machine = nodeId ? data?.machines.find((m) => m.nodeId === nodeId) : undefined
  if (!data || !machine) return {}
  const shortName = machineShortNames(data.machines.map((m) => m.label))[data.machines.indexOf(machine)]
  return { label: machine.label, shortName, online: machine.online }
}

/**
 * The picture of a kind of Mac, from this machine's OS (undefined while it
 * loads). Null: it has none, or the server is too old to say.
 */
export function useMacIcon(family: MacFamily | null): string | null | undefined {
  const { data, isError } = useQuery({
    queryKey: delegationKeys.macIcon(family),
    queryFn: family ? () => api.macIcon(family) : skipToken,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  })
  return family == null || isError ? null : data?.icon
}

export function useDelegationSettings() {
  return useQuery({
    queryKey: delegationKeys.settings(),
    queryFn: api.delegationSettings,
    refetchInterval: 5_000,
    retry: false,
  })
}
