import { queryOptions, useQueries, useQuery, type QueryClient } from '@tanstack/react-query'
import type { DeviceRequest } from '@shared/e2ee/device-request'
import { useDeviceRequestStore } from '@/stores/device-request-store'
import { apiOn, onNode } from './chat-api-context'
import { delegationMachinesQuery } from './delegation-queries'
import { getSelectedNodeId } from './web-auth'

/** Signed-in devices waiting for their number to be typed for a machine. */
export const deviceRequestKeys = {
  all: ['device-requests'] as const,
}

/**
 * Kept current by each machine's inbox stream (`useInboxStream`, `watchFocusNode`),
 * which says when one comes or goes. `nodeId` undefined: the machine the app talks to.
 */
const deviceRequestsQuery = (nodeId?: string) =>
  queryOptions({
    queryKey: onNode(deviceRequestKeys.all, nodeId),
    queryFn: async () => (await apiOn(nodeId).deviceRequests()).requests,
    // A machine from before this existed has no such route.
    retry: false,
  })

/** This computer's own. Only a window that can approve asks; `enabled` is off everywhere else. */
export function useDeviceRequests(enabled: boolean) {
  return useQuery({ ...deviceRequestsQuery(), enabled })
}

export interface MachineDeviceRequest {
  request: DeviceRequest
  /** Undefined: the machine the app talks to. */
  nodeId: string | undefined
  machine: string
}

/** Those of every machine this phone or browser is paired with, oldest first. */
export function useMachineDeviceRequests(): MachineDeviceRequest[] {
  const { data } = useQuery(delegationMachinesQuery())
  const machines = (data?.machines ?? [])
    .filter((machine) => machine.online && machine.paired !== false)
    .map(({ nodeId, label, current }) => ({ nodeId: current ? undefined : nodeId, label }))
  const waiting = useQueries({ queries: machines.map(({ nodeId }) => deviceRequestsQuery(nodeId)) })
  return machines
    .flatMap(({ nodeId, label }, index) =>
      (waiting[index].data ?? []).map((request) => ({ request, nodeId, machine: label })),
    )
    .sort((a, b) => a.request.createdAt - b.request.createdAt)
}

/**
 * Its notification was tapped: bring the question up, also one put away before.
 * False when there is none any more; throws when the machine cannot be asked.
 */
export async function showDeviceRequests(client: QueryClient, nodeId: string | undefined): Promise<boolean> {
  useDeviceRequestStore.getState().showAll()
  const query = deviceRequestsQuery(nodeId === getSelectedNodeId() ? undefined : nodeId)
  const requests = await client.fetchQuery({ ...query, staleTime: 0 })
  return requests.some((request) => request.expiresAt > Date.now())
}
