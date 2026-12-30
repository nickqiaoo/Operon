import { useCallback } from 'react'
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  parsePullUrl,
  pullUrl,
  type PullGroup,
  type PullOverview,
  type PullWrite,
  type ReviewChat,
} from '@shared/code-review'
import { ApiError } from './api-client'
import { apiOn, onNode, useChatApi, useChatNodeId } from './chat-api-context'
import { queryClient } from './query-client'

/**
 * TanStack Query layer for the Code Review page. Everything about one pull
 * request sits under `pull(url)`, so a comment, a push or a refresh renews all
 * of it at once.
 *
 * GitHub is asked through the `gh` of the machine in scope (`ChatApiProvider`),
 * which outside one is this machine. The phone puts its page in the scope of
 * whichever machine is signed in.
 */
export const codeReviewKeys = {
  status: () => ['code-review', 'status'] as const,
  lists: () => ['code-review', 'list'] as const,
  list: (group: PullGroup, limit: number) => ['code-review', 'list', group, limit] as const,
  search: (words: string) => ['code-review', 'list', 'search', words] as const,
  pull: (url: string) => ['code-review', 'pull', url] as const,
  overview: (url: string) => ['code-review', 'pull', url, 'overview'] as const,
  threads: (url: string) => ['code-review', 'pull', url, 'threads'] as const,
  // Named by the commit: a push asks for a new list and leaves the old one on screen until it is here.
  files: (url: string, head: string) => ['code-review', 'pull', url, 'files', head] as const,
  file: (url: string, path: string, head: string, base: string) =>
    ['code-review', 'file', url, path, head, base] as const,
  reviewers: (url: string, words: string) => ['code-review', 'reviewers', url, words] as const,
  chats: () => ['code-review', 'chats'] as const,
  report: (url: string) => ['code-review', 'report', url] as const,
}

const MINUTE = 60_000
/** GitHub said no: asking again at once gets the same answer. */
const retry = (count: number, error: unknown) => !(error instanceof ApiError) && count < 2

/** What each request needs to know about the machine in scope. */
function useMachine() {
  return { api: useChatApi(), nodeId: useChatNodeId() }
}

export const githubLoginQuery = (nodeId: string | undefined) =>
  queryOptions({
    queryKey: onNode(codeReviewKeys.status(), nodeId),
    queryFn: () => apiOn(nodeId).reviewStatus(),
    staleTime: MINUTE,
    retry,
  })

export function useGithubLogin() {
  return useQuery(githubLoginQuery(useChatNodeId()))
}

/** Asks `gh` again rather than reading what the server remembers. */
export function useCheckGithubLogin() {
  const client = useQueryClient()
  const { api, nodeId } = useMachine()
  return useMutation({
    mutationFn: () => api.reviewStatus(true),
    onSuccess: (status) => client.setQueryData(githubLoginQuery(nodeId).queryKey, status),
  })
}

export function usePullList(group: PullGroup, limit: number, enabled: boolean) {
  const { api, nodeId } = useMachine()
  return useQuery({
    queryKey: onNode(codeReviewKeys.list(group, limit), nodeId),
    queryFn: () => api.reviewPulls(group, limit),
    // A longer list replaces the shorter one without a gap.
    placeholderData: (previous) => previous,
    enabled,
    staleTime: MINUTE / 2,
    refetchInterval: 2 * MINUTE,
    retry,
  })
}

export function usePullSearch(words: string, enabled: boolean) {
  const { api, nodeId } = useMachine()
  return useQuery({
    queryKey: onNode(codeReviewKeys.search(words), nodeId),
    queryFn: () => api.reviewSearch(words),
    enabled: enabled && !!words,
    staleTime: MINUTE,
    retry,
  })
}

/** `active`: on screen. Checks and reviews move by themselves, so it keeps asking then. */
export function usePull(url: string, active: boolean) {
  const { api, nodeId } = useMachine()
  return useQuery({
    queryKey: onNode(codeReviewKeys.overview(url), nodeId),
    queryFn: () => api.reviewPull(url),
    enabled: active,
    staleTime: MINUTE / 4,
    retry,
    // GitHub works out whether it can merge only when first asked.
    refetchInterval: ({ state: { data } }) =>
      data?.state !== 'OPEN'
        ? false
        : data.mergeable === 'UNKNOWN'
          ? 3_000
          : data.runs.some((run) => run.state === 'pending')
            ? MINUTE / 3
            : MINUTE,
  })
}

export function usePullThreads(url: string, active: boolean) {
  const { api, nodeId } = useMachine()
  return useQuery({
    queryKey: onNode(codeReviewKeys.threads(url), nodeId),
    queryFn: async () => (await api.reviewThreads(url)).threads,
    enabled: active,
    staleTime: MINUTE / 4,
    refetchInterval: MINUTE,
    retry,
  })
}

export function usePullFiles(url: string, head: string | undefined, active: boolean) {
  const { api, nodeId } = useMachine()
  return useQuery({
    queryKey: onNode(codeReviewKeys.files(url, head ?? ''), nodeId),
    queryFn: () => api.reviewFiles(url),
    enabled: active && !!head,
    staleTime: Infinity,
    retry,
    placeholderData: (previous) => previous,
  })
}

export function useReviewerChoices(url: string, words: string, enabled: boolean) {
  const { api, nodeId } = useMachine()
  return useQuery({
    queryKey: onNode(codeReviewKeys.reviewers(url, words), nodeId),
    queryFn: async () => (await api.reviewReviewers(url, words)).people,
    enabled,
    staleTime: MINUTE,
    retry,
    placeholderData: (previous) => previous,
  })
}

/** The AI conversations there are, one per pull request. */
export function useReviewChats() {
  const { api, nodeId } = useMachine()
  return useQuery({
    queryKey: onNode(codeReviewKeys.chats(), nodeId),
    queryFn: async () => (await api.reviewChats()).chats,
    staleTime: Infinity,
  })
}

/** What the last AI review of a pull request found. */
export function useReviewReport(url: string, enabled: boolean) {
  const { api, nodeId } = useMachine()
  return useQuery({
    queryKey: onNode(codeReviewKeys.report(url), nodeId),
    queryFn: async () => (await api.reviewReport(url)).report,
    enabled,
    staleTime: Infinity,
  })
}

/** Both versions of one file, for the lines the diff leaves out. They belong to commits, so they never go stale. */
export function useLoadPullFile(url: string) {
  const client = useQueryClient()
  const { api, nodeId } = useMachine()
  return useCallback(
    (input: { path: string; previousPath?: string; status: string; head: string; base: string }) =>
      client.fetchQuery({
        queryKey: onNode(codeReviewKeys.file(url, input.path, input.head, input.base), nodeId),
        queryFn: () => api.reviewFile({ url, ...input }),
        staleTime: Infinity,
      }),
    [client, api, nodeId, url],
  )
}

/** The pull request a conversation on this machine is about, if it is one of these. */
export function pullOfReviewChat(chatId: number): string | undefined {
  return queryClient.getQueryData<ReviewChat[]>(codeReviewKeys.chats())?.find((chat) => chat.chatId === chatId)?.url
}

export function refreshPull(client: QueryClient, url: string): Promise<unknown> {
  return Promise.all([
    client.invalidateQueries({ queryKey: codeReviewKeys.pull(url) }),
    client.invalidateQueries({ queryKey: codeReviewKeys.lists() }),
  ])
}

/** Everything written to GitHub goes through here, so what is on screen is renewed whether it worked or not. */
export function usePullWrite(url: string) {
  const client = useQueryClient()
  const { api } = useMachine()
  return useMutation({
    retry: false,
    mutationFn: (input: PullWrite) => api.reviewWrite(input),
    onSettled: () => refreshPull(client, url),
  })
}

/** A conversation for the pull request; with `replace`, a fresh one in place of that. */
export function useOpenReviewChat() {
  const client = useQueryClient()
  const { api, nodeId } = useMachine()
  return useMutation({
    retry: false,
    mutationFn: async ({ replace, ...input }: { url: string; title: string; providerId: string; replace?: number }) => {
      if (replace !== undefined) await api.reviewChatRemove(replace)
      return api.reviewChatOpen(input)
    },
    onSuccess: (chat) =>
      client.setQueryData<ReviewChat[]>(onNode(codeReviewKeys.chats(), nodeId), (chats = []) => [
        ...chats.filter((c) => c.url !== chat.url),
        chat,
      ]),
    onSettled: (_chat, _error, { url }) => {
      void client.invalidateQueries({ queryKey: codeReviewKeys.chats() })
      void client.invalidateQueries({ queryKey: codeReviewKeys.report(url) })
    },
  })
}

/** What the list already knows about a pull request, to show while the rest loads. */
export function pullTitleFromLists(url: string): string | undefined {
  for (const [, data] of queryClient.getQueriesData<{ items?: Pick<PullOverview, 'url' | 'title'>[] }>({
    queryKey: codeReviewKeys.lists(),
  })) {
    const found = data?.items?.find((item) => item.url === url)
    if (found) return found.title
  }
  return undefined
}

export const normalPullUrl = (url: string): string | undefined => {
  const ref = parsePullUrl(url)
  return ref ? pullUrl(ref) : undefined
}
