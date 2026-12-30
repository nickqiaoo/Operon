import { keepPreviousData, useQuery } from '@tanstack/react-query'

/** Which of these local ports answer right now. Only the desktop app can ask. */
export function useLocalServersOnline(ports: number[]) {
  const probe = window.electronAPI?.probeLocalServers
  return useQuery({
    queryKey: ['local-servers', 'online', ...[...ports].sort((a, b) => a - b)],
    queryFn: async (): Promise<Record<number, boolean>> => {
      const results = await window.electronAPI!.probeLocalServers!(ports)
      return Object.fromEntries(results.map((result) => [result.port, result.online]))
    },
    enabled: !!probe && ports.length > 0,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  })
}
