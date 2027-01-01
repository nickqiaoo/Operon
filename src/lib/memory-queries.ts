import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useChatApi } from './chat-api-context'

/** TanStack Query layer for long-term memory: its facts, and searches over them. */

export const memoryKeys = {
  all: ['memory'] as const,
  facts: () => ['memory', 'facts'] as const,
  search: (query: string) => ['memory', 'search', query] as const,
}

/** Every fact, the newest first. */
export function useMemoryFacts() {
  const api = useChatApi()
  return useQuery({ queryKey: memoryKeys.facts(), queryFn: () => api.memoryFacts() })
}

/** The facts that answer `query`. An empty query searches for nothing. */
export function useMemorySearch(query: string) {
  const api = useChatApi()
  return useQuery({
    queryKey: memoryKeys.search(query),
    queryFn: () => api.memorySearch(query),
    enabled: query !== '',
    placeholderData: keepPreviousData,
  })
}

/** Deletes a fact with everything it said before. */
export function useMemoryDeletion() {
  const api = useChatApi()
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api.memoryDeleteFact(id),
    onSettled: () => client.invalidateQueries({ queryKey: memoryKeys.all }),
  })
}
