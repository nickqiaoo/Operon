import { queryOptions } from '@tanstack/react-query'
import { apiOn, onNode } from './chat-api-context'

export const computerUseKeys = {
  all: ['computer-use'] as const,
  appIcon: (appId: string) => ['computer-use', 'app-icon', appId] as const,
}

/** Name and icon of an app, from the machine the conversation runs on. Null when it has none. */
export const appIconQuery = (appId: string, nodeId?: string) =>
  queryOptions({
    queryKey: onNode(computerUseKeys.appIcon(appId), nodeId),
    queryFn: async () => (await apiOn(nodeId).computerUseAppIcon(appId)).app,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  })
