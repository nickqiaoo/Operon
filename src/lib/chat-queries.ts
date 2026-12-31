import { useCallback, useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQueries, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ChatStatus } from 'ai'
import { lastSettledStep, withTranscriptUpdate, type SubagentTranscript } from '@shared/background-tasks'
import { requestVia, transportFor } from './api-client'
import { api } from './api'
import { apiOn, onNode, useChatApi, useChatNodeId, useChatRef } from './chat-api-context'
import { chatKey, type ChatRef } from './chat-ref'
import type { AcpAccountUsage } from '@/components/editor/utils/chatMetadata'

/**
 * TanStack Query layer for the conversation lists (the desktop sidebar and
 * blank page, and the mobile Chats screen).
 *
 * The point of moving these off `useState` is the cache key. Both surfaces used
 * to hold their rows in component state and refetch on workspace change, which
 * meant that between the switch and the response landing they were rendering the
 * *previous* workspace's conversations — invisible on desktop (a few ms) and a
 * plainly wrong list on web. Keying by workspace makes that impossible: each
 * workspace has its own cache slot, so a switch shows either that workspace's
 * last known rows or a skeleton, never another one's.
 */

export type ChatHistoryListItem = Awaited<ReturnType<typeof api.chatHistoryList>>[number]

export const chatHistoryKeys = {
  list: (workspaceId: number | null | undefined, tp?: string) =>
    ['chat-history-list', workspaceId ?? 'all', tp ?? 'all'] as const,
  /**
   * The sidebar tree's latest conversations of one workspace. Under `list`'s
   * prefix, so invalidating a workspace's list refreshes its tree rows too.
   */
  workspaceLatest: (workspaceId: number) => ['chat-history-list', workspaceId, 'chat', 'sidebar'] as const,
  /** Every sidebar tree list, to refresh them together when a turn starts or ends. */
  allLists: () => ['chat-history-list'] as const,
  /** The user's own conversations across every workspace, most recently active first. */
  recent: () => ['chat-history-recent'] as const,
  /** Every revision of a sub-agent's steps. */
  subagentTranscripts: (chat: ChatRef, toolUseId: string) => ['subagent-transcript', chatKey(chat), toolUseId] as const,
  /** `revision` is the caller's "something changed" marker (another call, finished). */
  subagentTranscript: (chat: ChatRef, toolUseId: string, revision: string) =>
    ['subagent-transcript', chatKey(chat), toolUseId, revision] as const,
}

/**
 * Provider quota and context usage. Keyed by machine (`'local'` for this one):
 * quotas are per login on the machine the agent runs on, and chat ids are only
 * unique per machine. The top bar and local tabs share the `'local'` slots.
 */
export const aiUsageKeys = {
  claude: (node = 'local') => ['ai', 'claude-usage', node] as const,
  codex: (node = 'local') => ['ai', 'codex-usage', node] as const,
  antigravity: (node = 'local') => ['ai', 'antigravity-usage', node] as const,
  grok: (node = 'local') => ['ai', 'grok-usage', node] as const,
  context: (chatId: number, node = 'local') => ['ai', 'context-usage', node, chatId] as const,
}

// Chat panels and the sidebar share each machine's raw reading, including
// Claude's live updates. A failed read should leave the last good value intact.
const USAGE_POLL_MS = 120_000

function usageQuery<T>(
  queryKey: readonly string[],
  read: () => Promise<{ success: boolean; data?: T | null; error?: string }>,
) {
  return {
    queryKey,
    queryFn: async (): Promise<T | null> => {
      const result = await read()
      if (!result.success) throw new Error(result.error ?? 'Usage unavailable')
      return result.data ?? null
    },
    retry: 2,
    retryDelay: (attempt: number) => Math.min(5_000 * 2 ** attempt, 30_000),
    staleTime: USAGE_POLL_MS,
    refetchInterval: USAGE_POLL_MS,
    refetchIntervalInBackground: false,
  }
}

export const usageQueries = {
  claude: (nodeId?: string) => usageQuery(aiUsageKeys.claude(nodeId), () => apiOn(nodeId).aiGetClaudeUsage()),
  codex: (nodeId?: string) => usageQuery(aiUsageKeys.codex(nodeId), () => apiOn(nodeId).aiGetCodexUsage()),
  antigravity: (nodeId?: string) =>
    usageQuery(aiUsageKeys.antigravity(nodeId), () => apiOn(nodeId).aiGetAntigravityUsage()),
  grok: (nodeId?: string) => usageQuery(aiUsageKeys.grok(nodeId), () => apiOn(nodeId).aiGetGrokUsage()),
}

export function orderAntigravityUsage(usage: AcpAccountUsage | null): AcpAccountUsage | null {
  if (!usage) return null
  const groups = new Map<string, AcpAccountUsage['buckets']>()
  for (const bucket of usage.buckets) {
    const group = groups.get(bucket.group)
    if (group) group.push(bucket)
    else groups.set(bucket.group, [bucket])
  }
  const fiveHourFirst = (bucket: AcpAccountUsage['buckets'][number]) =>
    bucket.label.toLowerCase() === 'five hour limit remaining' ? 0 : 1
  const buckets = [...groups.values()].flatMap((group) => group.sort((a, b) => fiveHourFirst(a) - fiveHourFirst(b)))
  return { ...usage, buckets }
}

/**
 * Antigravity quota, from the CLI's own `agy usage` (after the first reading the
 * runtime refreshes while active or when a quota window resets). Null when there is
 * none. Shared by the rail ring and the Session panel card,
 * so both read one cache slot.
 */
export function useAntigravityUsage(enabled = true) {
  return useQuery({ ...usageQueries.antigravity(useChatNodeId()), select: orderAntigravityUsage, enabled })
}

/**
 * Grok quota, from the agent's own `x.ai/billing` (no turn spent; after the
 * first reading the runtime re-reads it only while a Grok process is up). Null
 * when there is none. Shared by the rail ring and the Session panel card.
 */
export function useGrokUsage(enabled = true) {
  return useQuery({ ...usageQueries.grok(useChatNodeId()), enabled })
}

/** Keeps the first row per id when an update moves a chat across a page boundary. */
const dedupeById = (items: ChatHistoryListItem[]): ChatHistoryListItem[] => {
  const seen = new Set<number>()
  return items.filter((item) => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}

interface UseChatHistoryListOptions {
  workspaceId: number | null | undefined
  /** The machine the workspace is on (undefined: this one). */
  nodeId?: string
  /** Server-side `tp` filter ("chat", "canvas", …). Omit for every kind. */
  tp?: string
  pageSize: number
  /** Request the latest text excerpt for two-line conversation rows. */
  preview?: boolean
  /** Skip fetching while the surface is hidden (dialog closed, conversation open). */
  enabled?: boolean
  /**
   * How long a fetched page counts as fresh. 0 refetches every time the surface
   * re-enables, which is what a list you keep navigating back to wants; a few
   * seconds is enough for a dialog the user opens repeatedly.
   */
  staleTime?: number
}

export function useChatHistoryList({
  workspaceId,
  nodeId,
  tp,
  pageSize,
  preview,
  enabled = true,
  staleTime = 5_000,
}: UseChatHistoryListOptions) {
  const key = onNode(chatHistoryKeys.list(workspaceId, tp), nodeId)
  const query = useInfiniteQuery({
    queryKey: preview ? [...key, { preview }] : key,
    queryFn: ({ pageParam }) =>
      apiOn(nodeId).chatHistoryList(workspaceId ?? undefined, tp, { limit: pageSize, offset: pageParam, preview }),
    initialPageParam: 0,
    // A short page means the server ran out of rows. Offset counts raw rows, not
    // deduped ones, or the next page would skip whatever we dropped.
    getNextPageParam: (lastPage, allPages) =>
      lastPage.length === pageSize ? allPages.reduce((total, page) => total + page.length, 0) : undefined,
    enabled,
    staleTime,
  })

  const items = useMemo(() => dedupeById(query.data?.pages.flat() ?? []), [query.data])

  const { fetchNextPage, hasNextPage, isFetchingNextPage, refetch } = query
  const loadMore = useCallback(() => {
    if (!hasNextPage || isFetchingNextPage) return
    void fetchNextPage()
  }, [fetchNextPage, hasNextPage, isFetchingNextPage])
  /** Re-read every loaded page now (pull to refresh); resolves when it lands. */
  const refresh = useCallback(() => refetch(), [refetch])

  return {
    items,
    hasMore: hasNextPage,
    isError: query.isError,
    /**
     * First load for *this* workspace, with nothing cached to show. Not
     * `isPending`: a disabled infinite query also reports pending, which would
     * leave a skeleton up on a surface that isn't even fetching.
     */
    isInitialLoading: query.isFetching && query.data === undefined,
    isLoadingMore: isFetchingNextPage,
    loadMore,
    refresh,
  }
}

const WORKSPACE_CHAT_PREVIEW_SIZE = 5
const WORKSPACE_CHAT_PAGE_SIZE = 10

/** Sidebar conversations, mounted only for expanded projects. */
/** `nodeId`: the workspace's machine (undefined: this one); workspace ids repeat across machines. */
export function useWorkspaceLatestChats(workspaceId: number, nodeId?: string) {
  const queryClient = useQueryClient()
  const queryKey = onNode(chatHistoryKeys.workspaceLatest(workspaceId), nodeId)
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: null as string | number | null,
    queryFn: ({ pageParam, signal }) =>
      apiOn(nodeId).workspaceChatHistoryPage(
        workspaceId,
        pageParam === null ? WORKSPACE_CHAT_PREVIEW_SIZE : WORKSPACE_CHAT_PAGE_SIZE,
        pageParam,
        signal,
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    staleTime: 15_000,
    refetchInterval: 60_000,
  })
  const chats = useMemo(() => dedupeById(query.data?.pages.flatMap((page) => page.items) ?? []), [query.data])
  type WorkspaceLatestData = NonNullable<typeof query.data>

  const showLess = useCallback(() => {
    queryClient.setQueryData<WorkspaceLatestData>(
      onNode(chatHistoryKeys.workspaceLatest(workspaceId), nodeId),
      (data) =>
        data && data.pages.length > 1
          ? { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) }
          : data,
    )
  }, [queryClient, workspaceId, nodeId])

  // "Show more" is for this look at the list only: folding the workspace
  // unmounts the list, and the pages it loaded stay in the cache — so the next
  // unfold would come back at full length. Trim back to the preview on the way out.
  useEffect(() => showLess, [showLess])

  return {
    chats,
    hasMore: query.hasNextPage,
    expanded: chats.length > WORKSPACE_CHAT_PREVIEW_SIZE,
    isFetching: query.isFetching,
    loadMore: () => void query.fetchNextPage({ cancelRefetch: false }),
    showLess,
  }
}

const RECENT_CHATS_LIMIT = 30

/**
 * Recently active conversations everywhere — the sidebar Active list's Recent
 * group. Server-side rather than "tabs I opened": closing a tab does not mean
 * the work stopped, and a chat driven from the phone never had a tab here.
 * Invalidated when a turn starts or ends; the interval catches the rest.
 */
export function useRecentChats() {
  return useQuery({
    queryKey: chatHistoryKeys.recent(),
    queryFn: () => api.chatHistoryList(undefined, 'chat', { limit: RECENT_CHATS_LIMIT }),
    staleTime: 15_000,
    refetchInterval: 60_000,
  })
}

/**
 * A background sub-agent's steps, read from its transcript. One cache entry per
 * revision: a card that scrolls away and back (rows remount) reads it from
 * cache instead of refetching, and a new revision — the agent made another
 * call, or finished — fetches once while the previous steps stay on screen.
 *
 * A new revision asks only for the steps after the ones an earlier revision
 * holds, and shares those with it: with all their output they are most of a
 * long transcript, and would otherwise be read and sent again on every step.
 */
export function useSubagentTranscript(
  chatId: number | undefined,
  toolUseId: string | undefined,
  enabled: boolean,
  revision: string,
): SubagentTranscript | undefined {
  // The transcript is on the machine of the tab asking.
  const chatApi = useChatApi()
  const queryClient = useQueryClient()
  const chat = useChatRef(chatId) ?? { chatId: 0 }
  const { data } = useQuery({
    queryKey: chatHistoryKeys.subagentTranscript(chat, toolUseId ?? '', revision),
    queryFn: async (): Promise<SubagentTranscript> => {
      const [latest] = queryClient
        .getQueryCache()
        .findAll({ queryKey: chatHistoryKeys.subagentTranscripts(chat, toolUseId!) })
        .map((query) => query.state as { data?: SubagentTranscript; dataUpdatedAt: number })
        .sort((a, b) => b.dataUpdatedAt - a.dataUpdatedAt)
      const known = latest?.data?.steps ?? []
      const result = await chatApi.aiSubagentTranscript(chatId!, toolUseId!, lastSettledStep(known))
      // Not written yet: the next revision tries again.
      if (result.error) throw new Error(result.error)
      return withTranscriptUpdate(known, result)
    },
    enabled: enabled && chatId != null && !!toolUseId,
    staleTime: Infinity,
    retry: false,
    placeholderData: keepPreviousData,
  })
  // A failed read (placeholder data isn't shown on error) keeps the last steps on screen.
  const identity = `${chatId}:${toolUseId}`
  const [last, setLast] = useState<{ identity: string; transcript: SubagentTranscript } | null>(null)
  if (data && (last?.identity !== identity || last.transcript !== data)) setLast({ identity, transcript: data })
  return data ?? (last?.identity === identity ? last.transcript : undefined)
}

export const turnDiffKeys = {
  all: ['turn-diffs'] as const,
  detail: (chatId: number | undefined, cwd: string | null) => ['turn-diffs', chatId ?? null, cwd] as const,
  files: (chatId: number, cwd: string, messageUid: string) => ['turn-diffs', chatId, cwd, 'files', messageUid] as const,
}

export function turnDiffsEnabled(
  chatId: number | undefined,
  cwd: string | null,
  status: ChatStatus,
  nodeTurnActive: boolean | null,
) {
  // Reopened chats start locally ready before resume attaches. Wait for the node's turn status:
  // null means the node has not yet answered whether a turn is still running.
  return chatId !== undefined && !!cwd && status !== 'streaming' && status !== 'submitted' && nodeTurnActive === false
}

export function useTurnDiffs(
  chatId: number | undefined,
  cwd: string | null,
  status: ChatStatus,
  nodeTurnActive: boolean | null,
) {
  const chatApi = useChatApi()
  const nodeId = useChatNodeId()
  const { data } = useQuery({
    queryKey: onNode(turnDiffKeys.detail(chatId, cwd), nodeId),
    queryFn: () => chatApi.aiGetTurnDiffs(chatId!, cwd!),
    enabled: turnDiffsEnabled(chatId, cwd, status, nodeTurnActive),
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  return chatId === undefined || !cwd ? null : (data ?? null)
}

/** The patches of one turn, for the phone's review sheet. */
export function useTurnFileDiffs(chatId: number, cwd: string, messageUid: string) {
  return useQuery({
    queryKey: turnDiffKeys.files(chatId, cwd, messageUid),
    queryFn: () => api.aiGetTurnFileDiffs(chatId, cwd, messageUid),
    retry: 1,
    refetchOnWindowFocus: false,
  })
}

/** Whether a turn changed files of its own, not only ones that are likely another chat's. */
export function changedOwnFiles(turn: { files: ReadonlyArray<{ likelyOther?: boolean }> }): boolean {
  return turn.files.some((file) => !file.likelyOther)
}

/**
 * The files a rewind can take back, while its dialog is open. Read afresh each
 * time: files change under it. A server that predates it answers 404.
 */
export function useRewindPreview(chatId: number | undefined, cwd: string | null, messageUid: string | null) {
  const chatApi = useChatApi()
  const nodeId = useChatNodeId()
  return useQuery({
    queryKey: onNode(['rewind-preview', chatId ?? null, cwd, messageUid] as const, nodeId),
    queryFn: () => chatApi.aiRewindPreview(chatId!, messageUid!, cwd!),
    enabled: chatId !== undefined && !!cwd && !!messageUid,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
}

/**
 * The newest turn of a chat that changed files, read from the cache
 * {@link useTurnDiffs} fills. Never fetches on its own: that hook already waits
 * for the turn to finish, and a fetch from here could expose a half-done turn.
 */
export function useLatestChangedTurnUid(chatId: number | undefined, cwd: string | null) {
  const chatApi = useChatApi()
  const nodeId = useChatNodeId()
  const { data } = useQuery({
    queryKey: onNode(turnDiffKeys.detail(chatId, cwd), nodeId),
    queryFn: () => chatApi.aiGetTurnDiffs(chatId!, cwd!),
    enabled: false,
    select: (diffs) => diffs.turns.filter(changedOwnFiles).at(-1)?.messageUid,
  })
  return data
}

export const chatKeys = {
  search: (q: string) => ['chat-search', q] as const,
}

interface ChatSearchResult {
  providerId: string | null
  chatId: number
  workspaceId: number | null
  workspaceName: string | null
  title: string
  updatedAt: number
  snippet: string
  matchRole: string | null
  matchCount: number
}

export function useChatSearch(q: string, machines: { nodeId?: string; label: string; online: boolean }[]) {
  const results = useQueries({
    queries: machines.map(({ nodeId, online }) => ({
      queryKey: onNode(chatKeys.search(q), nodeId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        requestVia<ChatSearchResult[]>(transportFor(nodeId), `/chat-history/search?q=${encodeURIComponent(q)}`, {
          signal,
        }),
      enabled: Boolean(q) && online,
      retry: false,
    })),
  })
  return {
    data: results
      .flatMap((result, index) =>
        machines[index].online
          ? (result.data ?? []).map((row) => ({
              ...row,
              nodeId: machines[index].nodeId,
              machine: machines[index].label,
            }))
          : [],
      )
      .sort((a, b) => b.updatedAt - a.updatedAt),
    isFetching: results.some((r) => r.isFetching),
    isError: results.some((r) => r.isError),
  }
}
