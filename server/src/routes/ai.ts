import { transcriptAfter } from '@shared/background-tasks'
import { canScheduleAt } from '@shared/scheduled-messages'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { posix } from 'node:path'
import { reviewModeAllowed } from '@shared/permission-modes'
import { z } from 'zod'
import type { FileUIPart } from 'ai'
import * as aiService from '../services/ai.js'
import { getChatStorage } from '../services/ai/state.js'
import type { AiChatRequest } from '../services/ai/types.js'
import { isChatTurnBusy, waitForChatTurnIdle } from '../services/ai/chat-turn-lifecycle.js'
import { botInputContext } from '../services/ai/approval-inbox.js'
import { listPendingApprovals } from '../services/ai/chat-pending-input.js'
import { coordinatorCwd } from '../services/coordinator/runtime.js'
import { parseSessionState, sessionState } from '../services/coordinator/session.js'
import { pauseThread } from '../services/coordinator/thread-peers.js'
import { getProviders } from '../services/ai/providers.js'
import { publishExternalAgentSettings } from '../services/external-agent.js'
import { rememberChatTurnSettings } from '../services/ai/persistence.js'
import { replaceLiveAgent, steerLiveAgent } from '../services/workflow/live-agents.js'
import { workspaceChatAgentContext, type WorkspaceChatContextStorage } from '../services/workspace-assistant.js'
import { nameWorkspaceFromMessage, type WorkspaceNamingStorage } from '../services/workspace-naming.js'

// Coordinator homes and dispatched threads are absent from ordinary chat history.
// Give Focus a title and the Bot directory an identity on the existing status stream.
function withWork(turn: aiService.ChatTurnStatus) {
  const storage = getChatStorage()
  if (!turn.active || !storage?.coordinators) return turn
  const meta = storage.getChatMeta(turn.chatId)
  const status = { ...turn, workspaceId: meta?.workspaceId ?? null }
  const binding = meta?.metadata?.externalAgent
  if (binding?.assistantActivityId || binding?.worker === 'heartbeat') return { ...status, workTitle: null }
  const store = storage.coordinators
  const owner = binding?.remoteParent ? undefined : store.owner(binding?.parentChatId ?? status.chatId)
  const scope = !binding && !owner ? store.storage.getChatScope(status.chatId) : undefined
  const botId = owner?.kind === 'bot' ? owner.botId : (binding?.botId ?? scope?.agentId)
  if (!owner && botId == null && !binding?.operationId && meta?.tp !== 'chat') return status
  return { ...status, botId, workTitle: binding?.description || meta?.title }
}

function withBotInput({ chatId, pending }: { chatId: number; pending: aiService.PendingInputSummary[] }) {
  const bot = pending.length ? botInputContext(chatId) : undefined
  return { chatId, pending: bot ? pending.map((item) => ({ ...item, bot })) : pending }
}

const fileState = z
  .object({
    blob: z.string().regex(/^[0-9a-f]{40}$/),
    mode: z.enum(['100644', '100755', '120000']),
  })
  .nullable()
const undoRewindInput = z.object({
  cwd: z.string().min(1),
  chatId: z.number().int().optional(),
  written: z
    .array(
      z.object({
        path: z
          .string()
          .min(1)
          .refine((file) => !posix.isAbsolute(file) && !posix.normalize(file).startsWith('..')),
        before: fileState,
        after: fileState,
      }),
    )
    .optional(),
  backupSnapshotId: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  files: z.array(z.string()).optional(),
})

type AiRouteStorage = WorkspaceChatContextStorage & WorkspaceNamingStorage

/** The text the user typed across the request's messages, oldest first. */
function userTextOf(messages: unknown[]): string {
  const texts: string[] = []
  for (const message of messages) {
    if (!message || typeof message !== 'object' || (message as { role?: unknown }).role !== 'user') continue
    const parts = (message as { parts?: unknown }).parts
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') {
        const text = (part as { text?: unknown }).text
        if (typeof text === 'string' && text.trim()) texts.push(text.trim())
      }
    }
  }
  return texts.join('\n\n')
}

/**
 * Give an interactive workspace chat the task-board context it needs, so the
 * agent can work with the project's board from a plain conversation.
 * Derives the project from the chat's workspace and acts as the hidden
 * Workspace Assistant. No-op unless this is a workspace-bound
 * user chat (cronjob/canvas/subagent/linear call startChat directly and never
 * hit this route; a chat with no workspace has no project board).
 *
 * Deliberately does NOT set sourceChatId here: a brand-new chat's first message
 * carries no chatId yet (the client only learns it from the X-Chat-Id response
 * header), so reading payload.chatId would bail on message #1 and the session
 * would be created without task_board. startChat fills sourceChatId from the
 * server-assigned chatId once chatRecord is resolved — present on message #1,
 * so the session is built with task_board once and never rebuilt (a late
 * sourceChatId would change the session params key and destroy the cached,
 * stateful provider session mid-chat).
 */
export function enrichChatAgentContext(payload: AiChatRequest, storage: AiRouteStorage): void {
  const saved = payload.chatId ? getChatStorage()?.getChatMeta(payload.chatId) : undefined
  if (
    payload.chatId &&
    (saved?.metadata?.externalAgent?.operationId || getChatStorage()?.coordinators?.owner(payload.chatId))
  ) {
    payload.workspaceId = saved?.workspaceId
    payload.agentContext = undefined
    payload.instructions = undefined
    payload.env = undefined
    return
  }
  if (payload.agentContext || (payload.tp && payload.tp !== 'chat')) return
  const workspaceId = saved?.metadata?.sshEnvironment ? saved.workspaceId : payload.workspaceId
  payload.agentContext = workspaceChatAgentContext(storage, { ...payload, workspaceId })
}

export function aiRoutes(
  storage: AiRouteStorage,
  scheduled?: import('../services/scheduled-messages.js').ScheduledMessages,
) {
  const router = new Hono()

  if (scheduled) {
    router.post('/scheduled', async (c) => {
      const { sendAt, payload } = await c.req.json<{ sendAt: number; payload: AiChatRequest }>()
      const msg = payload?.messages?.[0]
      if (!canScheduleAt(sendAt))
        return c.json({ code: 'schedule_time_invalid', error: 'Choose a time within the next 12 hours.' }, 400)
      if (
        !msg ||
        payload.messages.length !== 1 ||
        msg.role !== 'user' ||
        !msg.id ||
        !Array.isArray(msg.parts) ||
        !msg.parts.length ||
        !msg.parts.every(
          (p) =>
            (p.type === 'text' && typeof p.text === 'string') ||
            (p.type === 'file' && typeof p.url === 'string' && !p.url.startsWith('blob:')),
        )
      ) {
        return c.json({ code: 'schedule_message_invalid', error: 'Choose a future time and enter a message.' }, 400)
      }
      return c.json(scheduled.enqueue(sendAt, payload))
    })
    router.get('/scheduled/:chatId', (c) => c.json(scheduled.list(Number(c.req.param('chatId')))))
    router.delete('/scheduled/:chatId/:id', (c) =>
      scheduled.cancel(Number(c.req.param('chatId')), c.req.param('id'))
        ? c.json({ success: true })
        : c.json({ error: 'This message is no longer pending.' }, 409),
    )
  }

  // POST /api/ai/chat - returns standard AI SDK UIMessageStream response
  router.post('/chat', async (c) => {
    const payload = (await c.req.json()) as AiChatRequest
    // Diagnostic: count chat requests. Two lines with the same lastUserId for a
    // single send ⇒ the client double-fired /api/ai/chat (root of the dup user
    // message + double agent run).
    if (payload?.chatId && storage.getChatScope?.(payload.chatId)) return c.json({ error: 'managed_chat' }, 409)
    const msgs: Array<{ role?: string; id?: string }> = Array.isArray(payload?.messages) ? payload.messages : []
    const lastUser = [...msgs].reverse().find((m) => m?.role === 'user')
    console.log('[ai/chat] request', { chatId: payload?.chatId, lastUserId: lastUser?.id, msgCount: msgs.length })
    enrichChatAgentContext(payload, storage)
    // A chat's worktree still under its placeholder name gets one from what was
    // just sent, if that says what the work is (in the background).
    if (payload.workspaceId && msgs[msgs.length - 1]?.role === 'user') {
      void nameWorkspaceFromMessage(storage, payload.workspaceId, userTextOf(msgs))
    }
    // Deliberately NOT passing c.req.raw.signal: a dropped request only ends its
    // subscription, never the turn. Other surfaces may be attached to it via
    // /chat/stream/:chatId, and the requester itself can re-attach after a reload
    // or a tunnel blip. Only a deliberate POST /api/ai/abort ends a turn early.
    const latest = payload.messages?.at(-1)
    const userText =
      latest?.role === 'user' && payload.chatId && getChatStorage()?.coordinators?.owner(payload.chatId)
        ? userTextOf([latest])
        : undefined
    const response = await aiService.handleChat(payload, undefined, { userText })
    return response
  })

  // GET /api/ai/chat/stream/:chatId — attach to the chat's turn. Answers with
  // the reply as it stands, then every chunk after it until the turn ends, over
  // the same response; the SDK rebuilds the assistant message by id, replacing
  // what the client already showed of it. 204 when there is no turn to attach to
  // (the SDK reads that as "nothing to resume"; the client reads history).
  // `?unsaved=1`: leave out the steps of the reply that history already has.
  // `?outline=1`: only what a workflow run's panel shows of the reply.
  router.get('/chat/stream/:chatId', (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    const stream = Number.isFinite(chatId) ? aiService.getChatTurnStream(chatId) : undefined
    if (!stream) return c.body(null, 204)
    return aiService.turnStreamResponse(stream, {
      unsaved: c.req.query('unsaved') === '1',
      outline: c.req.query('outline') === '1',
    })
  })

  // GET /api/ai/chat/status — what every chat is doing, on one stream: whether
  // it has a turn, what it waits on a person for, its background sub-agents,
  // its next-prompt guess. It opens with a `sync` frame holding all of it, then
  // sends a frame per change.
  //
  // One stream for every chat, not one per open conversation: the renderer
  // reaches this server over plain HTTP/1.1, where a browser allows 6 sockets per
  // origin, and a handful of per-chat streams filled the pool so every later
  // request — sending a message included — queued behind them. In the app it is
  // one channel of `/api/events` (see app.ts).
  router.get('/chat/status', (c) => {
    return streamSSE(c, async (stream) => {
      let closed = false
      let wake: () => void = () => {}
      const untilClosed = new Promise<void>((resolve) => {
        wake = resolve
      })
      const close = (): void => {
        closed = true
        wake()
      }
      stream.onAbort(close)

      // Subscribe BEFORE the snapshot, not after: a turn starting between the two
      // would otherwise fall through both — absent from the snapshot that was
      // already serialized, and not yet reaching a listener. The overlap can only
      // duplicate an event, and clients are idempotent on turnId; the gap cannot
      // be recovered at all.
      const unsub = aiService.onChatTurnStatus((status) => {
        if (closed) return
        stream.writeSSE({ data: JSON.stringify({ type: 'turn', status: withWork(status) }) }).catch(close)
      })
      // What each chat is waiting on a person for (chat-pending-input.ts). Same
      // subscribe-before-snapshot order, same idempotent frames: each one carries
      // the chat's whole pending list, not a delta.
      const unsubPending = aiService.subscribePendingInput((change) => {
        if (closed) return
        const pending = change.pending.map(aiService.summarizePendingInput)
        stream
          .writeSSE({
            data: JSON.stringify({ type: 'pending-input', ...withBotInput({ chatId: change.chatId, pending }) }),
          })
          .catch(close)
      })
      // Background sub-agents per chat (chat-background-tasks.ts), whole list per
      // frame like pending input.
      const unsubBackground = aiService.subscribeBackgroundTasks((change) => {
        if (closed) return
        stream
          .writeSSE({ data: JSON.stringify({ type: 'background-tasks', chatId: change.chatId, tasks: change.tasks }) })
          .catch(close)
      })
      // Claude Code's next-prompt guess per chat (chat-prompt-suggestions.ts);
      // `text: null` clears it.
      const unsubSuggestions = aiService.subscribePromptSuggestions((change) => {
        if (closed) return
        stream
          .writeSSE({ data: JSON.stringify({ type: 'prompt-suggestion', chatId: change.chatId, text: change.text }) })
          .catch(close)
      })

      // Every chat with a turn. A chat missing from this list has none, which is
      // how one stream answers for conversations the client never named.
      await stream
        .writeSSE({
          data: JSON.stringify({
            type: 'sync',
            turns: aiService.listActiveChatTurns().map(withWork),
            pendingInput: aiService.listChatsAwaitingInput().map(withBotInput),
            backgroundTasks: aiService.listChatBackgroundTasks(),
            promptSuggestions: aiService.listChatPromptSuggestions(),
          }),
        })
        .catch(close)
      await untilClosed
      unsub()
      unsubPending()
      unsubBackground()
      unsubSuggestions()
    })
  })

  // GET /api/ai/chat/:chatId/subagent/:toolUseId — the steps of the sub-agent a
  // chat's Agent (Claude Code) or subagent (OpenCode) call spawned, read from the
  // provider's own record of it. A background agent's card has no other source
  // for them. `?after=<toolCallId>`: only the steps after that one.
  router.get('/chat/:chatId/subagent/:toolUseId', async (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    if (!Number.isFinite(chatId)) return c.json({ error: 'Invalid chat id' }, 400)
    const transcript = await aiService.getSubagentTranscript(chatId, c.req.param('toolUseId'))
    if (!transcript) return c.json({ error: 'Sub-agent transcript not found' }, 404)
    return c.json(transcriptAfter(transcript, c.req.query('after')))
  })

  // POST /api/ai/permission-response
  router.post('/permission-response', async (c) => {
    const body = await c.req.json<{ id: string; outcome: unknown; chatId: number }>().catch(() => null)
    if (!body || typeof body.id !== 'string' || !Number.isSafeInteger(body.chatId)) {
      return c.json({ success: false }, 400)
    }
    const { id, outcome, chatId } = body
    if (chatId && storage.getChatScope?.(chatId)?.closedAt != null) return c.json({ error: 'chat_closed' }, 409)
    const result = aiService.handlePermissionResponse(id, outcome, chatId)
    return c.json({ success: result })
  })

  // GET /api/ai/pending-approvals/:chatId — the chat's pending tool approvals.
  // Feeds the inbox detail pane's inline Approve/Deny; resolution goes through
  // POST /permission-response like every other approval surface.
  router.get('/pending-approvals/:chatId', (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    return c.json({ approvals: aiService.listPendingApprovals(chatId) })
  })

  // POST /api/ai/session/cleanup
  router.post('/session/cleanup', async (c) => {
    const { chatId } = await c.req.json<{ chatId: number }>()
    const result = aiService.handleSessionCleanup(chatId)
    return c.json({ success: result })
  })

  // POST /api/ai/rewind — unified git-based rewind (provider-agnostic).
  // Reverts only files this chat can claim; anything another chat touched comes
  // back in `skipped`. Re-post with `force` once the user confirms those, or
  // send `files` with exactly what the user picked from the preview.
  router.post('/rewind', async (c) => {
    const { chatId, messageUid, cwd, force, files, overwrite } = await c.req.json<{
      chatId: number
      messageUid: string
      cwd: string
      force?: boolean
      files?: string[]
      overwrite?: string[]
    }>()
    if (storage.getChatScope?.(chatId)) return c.json({ error: 'managed_chat' }, 409)
    const result = await aiService.rewindToCheckpoint(chatId, messageUid, cwd, { force, files, overwrite })
    return c.json(result)
  })

  // GET /api/ai/rewind-preview/:chatId?cwd=&messageUid= — the files that rewind
  // can take back, and which of them may not be this chat's.
  router.get('/rewind-preview/:chatId', async (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    const cwd = c.req.query('cwd')
    const messageUid = c.req.query('messageUid')
    if (!cwd || !messageUid) return c.json({ error: 'cwd and messageUid are required' }, 400)
    return c.json(await aiService.previewRewind(chatId, messageUid, cwd))
  })

  // GET /api/ai/checkpoints/:chatId — list all checkpoints for a chat
  router.get('/checkpoints/:chatId', (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    const checkpoints = aiService.listCheckpoints(chatId)
    return c.json({ checkpoints })
  })

  // GET /api/ai/turn-diffs/:chatId?cwd= — per-turn file changes for every turn
  router.get('/turn-diffs/:chatId', async (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    const cwd = c.req.query('cwd')
    if (!cwd) return c.json({ error: 'cwd is required' }, 400)
    const result = await aiService.getTurnDiffs(chatId, cwd)
    return c.json(result)
  })

  // GET /api/ai/turn-file-diffs/:chatId?cwd=&messageUid= — all per-file unified
  // diffs for one turn, in one call (review panel's "Last turn" scope).
  // messageUid selects the turn; omit for the most recent.
  router.get('/turn-file-diffs/:chatId', async (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    const cwd = c.req.query('cwd')
    const messageUid = c.req.query('messageUid')
    if (!cwd) return c.json({ error: 'cwd is required' }, 400)
    const result = await aiService.getTurnFileDiffs(chatId, cwd, messageUid)
    return c.json(result)
  })

  // POST /api/ai/undo-rewind — put back what a rewind took away. `written` is
  // what that rewind returned; older clients send its backup and paths instead.
  router.post('/undo-rewind', async (c) => {
    const input = undoRewindInput.safeParse(await c.req.json())
    if (!input.success) return c.json({ error: 'Invalid undo request' }, 400)
    return c.json(await aiService.undoRewind(input.data))
  })

  // --- Workflows: one feed over the event log (services/workflow/store.ts) ---

  const sseHeaders = {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  }

  // GET /api/ai/workflow/runs — recent runs, folded from the log. The panel uses
  // the feed below; this is for one-shot readers.
  router.get('/workflow/runs', (c) => {
    const limitRaw = Number(c.req.query('limit') ?? '50')
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 200) : 50
    return c.json({ runs: aiService.listWorkflowRuns(limit) })
  })

  // GET /api/ai/workflow/feed — SSE: every run's view, kept current. A
  // sub-agent's output is not on it: the agent is a chat, watched on that chat's
  // turn stream (GET /chat/stream/:chatId).
  router.get('/workflow/feed', (c) => {
    const limit = Number.parseInt(c.req.query('limit') ?? '50', 10)
    return new Response(aiService.getWorkflowFeed(Number.isFinite(limit) ? limit : 50), { headers: sseHeaders })
  })

  // POST /api/ai/workflow/run/:runId/stop — abort an in-flight run (→ 'stopped')
  router.post('/workflow/run/:runId/stop', (c) => {
    return c.json(aiService.stopWorkflow(c.req.param('runId')))
  })

  // GET /api/ai/workflow/run/:runId/result — the final result, kept out of the
  // run view because it can be large.
  router.get('/workflow/run/:runId/result', (c) => {
    return c.json(aiService.getWorkflowResult(c.req.param('runId')))
  })

  // GET /api/ai/workflow/run/:runId/script — the script it was launched with,
  // for reading it back in the panel. Off the run view because it is the biggest
  // field a run has and the list would carry one per row.
  router.get('/workflow/run/:runId/script', (c) => {
    return c.json(aiService.getWorkflowScript(c.req.param('runId')))
  })

  // GET /api/ai/workflow/run/:runId/agent/:index/chunks?settled=1 — one
  // sub-agent's recorded output. `settled` leaves out a turn still running: a
  // panel watching that turn's stream renders it from there.
  router.get('/workflow/run/:runId/agent/:index/chunks', (c) => {
    const index = Number.parseInt(c.req.param('index'), 10)
    if (!Number.isFinite(index)) return c.json({ error: 'Invalid agent index' }, 400)
    const settled = c.req.query('settled') === '1'
    return c.json(aiService.getWorkflowAgentChunks(c.req.param('runId'), index, { settled }))
  })

  // POST /api/ai/workflow/run/:runId/agent/:index/steer — message a sub-agent
  // while it works, without stopping it.
  router.post('/workflow/run/:runId/agent/:index/steer', async (c) => {
    const index = Number.parseInt(c.req.param('index'), 10)
    if (!Number.isFinite(index)) return c.json({ success: false, error: 'Invalid agent index' }, 400)
    const { text } = await c.req.json<{ text?: string }>().catch(() => ({ text: undefined }))
    const result = await steerLiveAgent(c.req.param('runId'), index, text ?? '')
    return c.json(result, result.success ? 200 : 409)
  })

  // POST /api/ai/workflow/run/:runId/agent/:index/replace — hand a running
  // sub-agent's work to another provider; the run carries on.
  router.post('/workflow/run/:runId/agent/:index/replace', async (c) => {
    const index = Number.parseInt(c.req.param('index'), 10)
    if (!Number.isFinite(index)) return c.json({ success: false, error: 'Invalid agent index' }, 400)
    const { providerId, modelId } = await c.req
      .json<{ providerId?: string; modelId?: string }>()
      .catch(() => ({ providerId: undefined, modelId: undefined }))
    if (!providerId || !aiService.getSessionManager().hasProvider(providerId)) {
      return c.json({ success: false, error: `Unknown agent: ${providerId ?? '(none)'}` }, 400)
    }
    const result = replaceLiveAgent(c.req.param('runId'), index, { providerId, modelId: modelId || undefined })
    return c.json(result, result.success ? 200 : 409)
  })

  // POST /api/ai/cc/dynamic-set — update a live session's turn settings.
  // Path kept for compatibility; no longer Claude-only.
  router.post('/cc/dynamic-set', async (c) => {
    const payload = await c.req.json<{
      chatId: number
      modelId?: string
      modeId?: string
      thinkingLevel?: string
      serviceTier?: string
      /** Another agent for a project chat. The next turn starts with the previous agent's handoff note. */
      providerId?: string
    }>()
    const { chatId, modelId, modeId, thinkingLevel, providerId } = payload
    const storage = getChatStorage()
    const owner = storage?.coordinators?.owner(chatId)
    const meta = storage?.getChatMeta(chatId)
    if (meta?.metadata?.codeReview && modeId && !reviewModeAllowed(meta.providerId ?? '', modeId)) {
      return c.json({ success: false, error: 'A code review cannot run with full access.' }, 409)
    }
    const child = meta?.metadata?.externalAgent
    if (owner?.kind === 'bot' || child?.worker) {
      return c.json({ success: false, error: 'Edit the bot to change its settings.' }, 409)
    }
    if (storage && meta && providerId && providerId !== meta.providerId) {
      const store = storage.coordinators
      if (!store || owner?.kind !== 'project') {
        return c.json({ success: false, error: 'Only a project chat can move to another agent.' }, 409)
      }
      if (!getProviders().some((provider) => provider.id === providerId && provider.available)) {
        return c.json({ success: false, error: 'That agent is not available on this machine.' }, 400)
      }
      if (isChatTurnBusy(chatId)) {
        return c.json({ success: false, error: 'Wait for the current reply to finish.' }, 409)
      }
      if (listPendingApprovals(chatId).length) {
        return c.json({ success: false, error: 'Answer the pending request first.' }, 409)
      }
      // The session itself moves on the next turn (see planSession's handoff).
      store.write(() => {
        // A legacy fingerprint or a just-promoted chat has no provider in its
        // session state. Preserve the original owner before replacing it.
        const previous = parseSessionState(store.sessionState(chatId))
        if (meta.sessionId && meta.providerId && (!previous || previous === 'legacy')) {
          store.saveSessionState(
            chatId,
            JSON.stringify(
              sessionState({
                provider: meta.providerId,
                model: meta.model,
                cwd: coordinatorCwd(store, owner, meta.workspaceId),
                sections: {},
              }),
            ),
          )
        }
        storage.switchChatAgent(chatId, providerId, modelId)
      })
      return c.json({ success: true })
    }
    const agentMeta = rememberChatTurnSettings(chatId, { modeId, modelId, thinkingLevel })
    if (agentMeta) publishExternalAgentSettings(chatId, agentMeta)
    // Saved above; the next turn applies it to the same session. Never change a
    // running coordinator's permissions or model midway through a tool call.
    if ((owner || child?.operationId) && (modeId || modelId || thinkingLevel)) {
      return c.json({ success: true })
    }
    const result = await aiService.handleCCDynamicSet(chatId, {
      model: modelId,
      mode: modeId,
      effort: thinkingLevel,
      ...('serviceTier' in payload
        ? { serviceTier: payload.serviceTier === 'fast' ? ('fast' as const) : undefined }
        : {}),
    })
    return c.json(result)
  })

  // POST /api/ai/compact - compact conversation history
  router.post('/compact', async (c) => {
    const payload = await c.req.json<{
      chatId: number
      modelId: string
      providerId?: string
      workspaceId?: number
    }>()
    const result = await aiService.handleCompact(payload)
    return c.json(result, result.success ? 200 : 400)
  })

  // POST /api/ai/abort
  router.post('/abort', async (c) => {
    const { chatId } = await c.req.json<{ chatId: number }>()
    const running = isChatTurnBusy(chatId)
    const result = aiService.abortChat(chatId)
    if (running && result) pauseThread(getChatStorage()?.coordinators, chatId)
    // Don't answer until the aborted turn has finished writing its (partial)
    // assistant message. The client reconciles its transcript against chat
    // history as soon as Stop settles; replying while the write is still in
    // flight hands it a tail without the reply it has on screen, and it then
    // drops everything the turn had already streamed.
    await waitForChatTurnIdle(chatId)
    return c.json({ success: result })
  })

  // POST /api/ai/inject
  router.post('/inject', async (c) => {
    const { chatId, content, turnMessageId, messageId, mode, files } = await c.req.json<{
      chatId: number
      content: string
      turnMessageId?: string
      messageId?: string
      mode?: 'steer' | 'followup'
      files?: FileUIPart[]
    }>()
    const normalizedTurnMessageId =
      typeof turnMessageId === 'string' && turnMessageId.length > 0 ? turnMessageId : undefined
    const normalizedMessageId =
      typeof messageId === 'string' && /^[\w-]{1,128}$/.test(messageId) ? messageId : undefined
    const result = await aiService.injectIntoChat(chatId, content, normalizedTurnMessageId, {
      messageId: normalizedMessageId,
      userFacing: true,
      mode: mode === 'followup' ? 'followup' : 'steer',
      files: Array.isArray(files)
        ? files.filter(
            (file): file is FileUIPart =>
              file?.type === 'file' && typeof file.url === 'string' && typeof file.mediaType === 'string',
          )
        : undefined,
    })
    return c.json(result, result.success ? 200 : 400)
  })

  // POST /api/ai/inject/:action — a steer the agent has not read yet: withdraw it, or send it now
  router.post('/inject/:action{withdraw|send-now}', async (c) => {
    const { chatId, messageId } = await c.req.json<{ chatId: number; messageId: string }>()
    const action = c.req.param('action') === 'withdraw' ? 'withdraw' : 'send-now'
    const result = await aiService.controlSteer(chatId, messageId, action)
    return c.json(result, result.success ? 200 : 400)
  })

  // GET /api/ai/context-usage/:chatId — detailed context window breakdown.
  //
  // Always 200, unlike its neighbours: the failures here are ordinary states of
  // a chat rather than bad requests — no session open on this node, or a
  // provider that doesn't report context usage at all. The client polls this
  // every few seconds during a turn and already reads `success`, so answering
  // 4xx only filled the browser console with red for a working app.
  router.get('/context-usage/:chatId', async (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    return c.json(await aiService.getContextUsage(chatId))
  })

  // GET /api/ai/claude-usage — account quota, independent of any conversation.
  // `?force=1` is the Refresh button asking to skip the caches on the way down.
  router.get('/claude-usage', async (c) => {
    const result = await aiService.getClaudeUsageLimits({ force: c.req.query('force') === '1' })
    return c.json(result, result.success ? 200 : 400)
  })

  // GET /api/ai/codex-usage — account quota, independent of any conversation
  router.get('/codex-usage', async (c) => {
    const result = await aiService.getCodexUsageLimits({ force: c.req.query('force') === '1' })
    return c.json(result, result.success ? 200 : 400)
  })

  // GET /api/ai/antigravity-usage — account quota from the agent's own /usage report
  router.get('/antigravity-usage', async (c) => {
    const result = await aiService.getAntigravityUsageLimits({ force: c.req.query('force') === '1' })
    return c.json(result, result.success ? 200 : 400)
  })

  // GET /api/ai/grok-usage — account quota from the agent's own x.ai/billing
  router.get('/grok-usage', async (c) => {
    const result = await aiService.getGrokUsageLimits({ force: c.req.query('force') === '1' })
    return c.json(result, result.success ? 200 : 400)
  })

  // GET /api/ai/goal/:chatId — current thread goal (for banner rehydration)
  router.get('/goal/:chatId', async (c) => {
    const chatId = parseInt(c.req.param('chatId'), 10)
    const result = await aiService.getChatGoal(chatId)
    return c.json(result, result.success ? 200 : 400)
  })

  // POST /api/ai/goal/clear — clear the goal + stop the pursuit loop
  router.post('/goal/clear', async (c) => {
    const { chatId } = await c.req.json<{ chatId: number }>()
    const result = await aiService.clearChatGoal(chatId)
    return c.json(result, result.success ? 200 : 400)
  })

  // POST /api/ai/goal/status — pause the active goal (resume is driven via /chat)
  router.post('/goal/status', async (c) => {
    const { chatId, status } = await c.req.json<{ chatId: number; status: 'active' | 'paused' }>()
    const result = await aiService.setChatGoalStatus(chatId, status)
    return c.json(result, result.success ? 200 : 400)
  })

  // POST /api/ai/agent-control — provider-supported session runtime control.
  // Generic method+params; the chat UI's Session panel drives this.
  router.post('/agent-control', async (c) => {
    const { chatId, method, params } = await c.req.json<{
      chatId: number
      method: string
      params?: unknown
    }>()
    const result = await aiService.agentControl(chatId, method, params)
    return c.json(result, result.success ? 200 : 400)
  })

  // GET /api/ai/providers
  router.get('/providers', (c) => {
    return c.json(aiService.getProviders())
  })

  // GET /api/ai/providers/:id/models
  router.get('/providers/:id/models', async (c) => {
    const providerId = c.req.param('id')
    const result = await aiService.getProviderModels(providerId, c.req.query('force') === '1')
    return c.json(result)
  })

  return router
}
