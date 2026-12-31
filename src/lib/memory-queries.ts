import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useChatApi } from './chat-api-context'

/** TanStack Query layer for long-term memory: its pages, their facts, and searches over them. */

export const memoryKeys = {
  all: ['memory'] as const,
  pages: () => ['memory', 'pages'] as const,
  page: (slug: string) => ['memory', 'page', slug] as const,
  search: (query: string) => ['memory', 'search', query] as const,
}

export function useMemoryPages() {
  const api = useChatApi()
  return useQuery({ queryKey: memoryKeys.pages(), queryFn: () => api.memoryList() })
}

/** One page with its facts, read once `enabled`. */
export function useMemoryPage(slug: string, enabled: boolean) {
  const api = useChatApi()
  return useQuery({ queryKey: memoryKeys.page(slug), queryFn: () => api.memoryGet(slug), enabled })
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

/** Deletes a page with everything on it, or one fact. The last fact of a page takes the page with it. */
export function useMemoryDeletion() {
  const api = useChatApi()
  const client = useQueryClient()
  return useMutation({
    mutationFn: (target: { page: string } | { fact: number }) =>
      'page' in target ? api.memoryDeletePage(target.page) : api.memoryDeleteFact(target.fact),
    onSettled: () => client.invalidateQueries({ queryKey: memoryKeys.all }),
  })
}
