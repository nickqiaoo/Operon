import { QueryClient } from '@tanstack/react-query'

/**
 * What to do while the system says there is no network. The server is usually on
 * this machine, so a request is always tried; only its retries wait. On a phone
 * they don't either: Wi-Fi without Internet can still reach a native LAN transport.
 */
export const networkMode = __APP_NATIVE__ ? 'always' : 'offlineFirst'

/**
 * Single app-wide QueryClient. Defaults mirror Codex's client: only a bounded
 * retry policy is set globally; everything else (staleTime, refetchOnWindowFocus)
 * is decided per query so each surface opts into its own freshness behaviour.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      networkMode,
      retry: (failureCount) => failureCount < 3,
    },
    mutations: { networkMode },
  },
})
