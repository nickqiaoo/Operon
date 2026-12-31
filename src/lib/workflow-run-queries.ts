import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { queryClient } from './query-client'
import { onNode, useChatApi, useChatNodeId, useChatTransport } from './chat-api-context'
import { subscribeChatTurnStatus } from './chat-status-events'
import {
  foldAgentChunks,
  INITIAL_AGENT_STREAM_STATE,
  joinAgentStreams,
  parseStreamChunk,
  reduceAgentChunk,
  type AgentStreamState,
} from '@/components/editor/components/agent-stream'
import { useLatest } from '@/hooks/useLatest'

/**
 * TanStack Query layer for a workflow run's detail panel: the script it was
 * launched with, and one agent's transcript.
 */
export const workflowRunKeys = {
  all: ['workflow-run'] as const,
  script: (runId: string) => ['workflow-run', runId, 'script'] as const,
  /**
   * What an agent has saved, without a turn still running (that one is watched
   * live). Keyed by its latest chat too: a handoff adds one, and the transcript
   * then has to be read again.
   */
  agentChunks: (runId: string, agentIndex: number, chatId: number | null) =>
    ['workflow-run', runId, 'agent', agentIndex, 'chunks', chatId] as const,
}

/** A run's script never changes once launched: fetched once, on first open. */
export function useWorkflowRunScript(runId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: workflowRunKeys.script(runId),
    queryFn: async () => (await api.aiWorkflowScript(runId)).script ?? '',
    enabled,
    staleTime: Infinity,
    retry: false,
  })
}

export interface WorkflowAgentTranscript {
  /** Null until the saved part has been read once. */
  state: AgentStreamState | null
  truncated: boolean
  loading: boolean
}

/**
 * One agent's transcript, as the panel renders it.
 *
 * What the agent has saved is read once. A sub-agent is a chat, so a turn it is
 * running is watched the way any chat's is: its turn stream
 * (`GET /ai/chat/stream/:chatId`), opened when the chat status stream announces
 * the turn. When the turn ends the saved part is read again, which now holds
 * it, and the live copy is dropped. Nothing polls.
 *
 * `chatId` is the agent's latest chat (a handoff to another provider starts a
 * new one); undefined for a run from before agents ran as chats, whose output
 * is only in the run's log.
 */
export function useWorkflowAgentTranscript(
  runId: string | undefined,
  agentIndex: number,
  chatId: number | undefined,
  { enabled }: { enabled: boolean },
): WorkflowAgentTranscript {
  const chatApi = useChatApi()
  const transport = useChatTransport()
  const nodeId = useChatNodeId()
  const queryKey = onNode(workflowRunKeys.agentChunks(runId ?? '', agentIndex, chatId ?? null), nodeId)
  const saved = useQuery({
    queryKey,
    queryFn: () => chatApi.aiWorkflowAgentChunks(runId!, agentIndex, { settled: true }),
    enabled: enabled && runId != null,
    retry: false,
  })
  const live = useLiveTurn(chatId, {
    enabled: enabled && runId != null,
    nodeId,
    transport,
    // The ended turn is in what is saved now; read it before the live copy goes.
    onTurnEnded: () => queryClient.refetchQueries({ queryKey, exact: true }),
  })

  // On its own, so the live turn's updates never go over the saved part again.
  const savedState = useMemo(() => saved.data && foldAgentChunks(saved.data.chunks), [saved.data])

  return {
    // A failed read renders as an empty transcript rather than spinning forever.
    state: saved.isError ? INITIAL_AGENT_STREAM_STATE : savedState ? joinAgentStreams(savedState, live) : null,
    truncated: saved.data?.truncated ?? false,
    loading: saved.isFetching,
  }
}

const RETRY_MS = 1500
/** How often a running turn is drawn again, as in the chat itself. */
const SHOW_MS = 50

/**
 * Reads a chat's running turn to its end, and again from the start each time the
 * connection drops. `outline` asks for only what the panel shows, which keeps the
 * start short: text and a line per tool call, without what the tools returned.
 */
async function followTurn(
  chatId: number,
  transport: ReturnType<typeof useChatTransport>,
  signal: AbortSignal,
  isCurrent: () => boolean,
  onReply: (reply: AgentStreamState) => void,
) {
  while (isCurrent()) {
    try {
      const response = await fetch(`${await transport.baseUrl()}/ai/chat/stream/${chatId}?outline=1`, {
        headers: transport.authHeaders(),
        signal,
      })
      // 204: the turn is already over; its end arrives on the status stream.
      if (response.status === 204 || !response.ok || !response.body) return
      let reply = INITIAL_AGENT_STREAM_STATE
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        const before = reply
        for (const line of lines) {
          const chunk = parseStreamChunk(line)
          if (chunk) reply = reduceAgentChunk(reply, chunk)
        }
        if (reply !== before && !signal.aborted) onReply(reply)
      }
    } catch {
      if (signal.aborted) return
    }
    // Dropped mid-turn: the stream opens with the reply from the start again.
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
  }
}

/**
 * The turn a chat is running now, from its turn stream; the initial state while
 * it runs none. Each chunk goes onto the reply so far as it arrives, and the
 * result is shown at most every `SHOW_MS`.
 */
function useLiveTurn(
  chatId: number | undefined,
  {
    enabled,
    nodeId,
    transport,
    onTurnEnded,
  }: {
    enabled: boolean
    nodeId: string | undefined
    transport: ReturnType<typeof useChatTransport>
    onTurnEnded: () => Promise<unknown>
  },
): AgentStreamState {
  const [shown, setShown] = useState(INITIAL_AGENT_STREAM_STATE)
  // Read through a ref so a new callback identity does not reopen the stream.
  const turnEnded = useLatest(onTurnEnded)

  useEffect(() => {
    if (!enabled || chatId == null) return
    let disposed = false
    let turnId: string | null = null
    let attached: AbortController | null = null
    let reply = INITIAL_AGENT_STREAM_STATE
    let timer: ReturnType<typeof setTimeout> | undefined

    const show = (next: AgentStreamState) => {
      reply = next
      if (timer !== undefined) return
      timer = setTimeout(() => {
        timer = undefined
        setShown(reply)
      }, SHOW_MS)
    }
    // At once: what the live copy held is on screen a second time, as saved.
    const drop = () => {
      clearTimeout(timer)
      timer = undefined
      setShown(INITIAL_AGENT_STREAM_STATE)
    }

    const attach = (turn: string) => {
      attached?.abort()
      const controller = new AbortController()
      attached = controller
      drop()
      const isCurrent = () => !disposed && turnId === turn && !controller.signal.aborted
      void followTurn(chatId, transport, controller.signal, isCurrent, show)
    }

    const unsubscribe = subscribeChatTurnStatus(nodeId ? { nodeId, chatId } : { chatId }, {
      onStatus: (status) => {
        if (status.active && status.turnId && status.turnId !== turnId) {
          turnId = status.turnId
          attach(status.turnId)
          return
        }
        if (status.active || turnId == null) return
        turnId = null
        attached?.abort()
        attached = null
        void turnEnded.current().finally(() => {
          // A newer turn may have started meanwhile; its reply is not ours to drop.
          if (!disposed && turnId == null) drop()
        })
      },
    })

    return () => {
      disposed = true
      unsubscribe()
      attached?.abort()
      drop()
    }
  }, [enabled, chatId, nodeId, transport, turnEnded])

  return shown
}
