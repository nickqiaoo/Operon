import { randomUUID } from 'node:crypto'
import type { UIMessage } from 'ai'
import type { AgentEvent, ApprovalResponse, HarnessSession, QuestionResult } from 'operon-agents'
import type { PermissionDecision, RuntimeStreamPart } from '@operon/agent-runtime'
import { notifyChatReply, runChatTurn } from '../ai/chat-flow.js'
import { persistInjectedUserMessage } from '../ai/persistence.js'
import { getChatStorage } from '../ai/state.js'
import { answerPending, cancelPending, interactiveHandlers } from './interactive-handlers.js'
import { OperonStreamMapper } from './message-mapper.js'
import { PartQueue } from './part-queue.js'
import { automatedNoticeText, peerSender, transcriptUserText } from './transcript-text.js'

export { peerSender, transcriptUserText }

/**
 * Turns that nobody in operon started.
 *
 * A chat's transcript is normally written by the turn the UI drove (`OperonRuntimeSession
 * .stream()` → `startChat` → persistence). Peers break that assumption: a teammate runs on
 * its own session with no UI request behind it, and a lead is WOKEN by a teammate's report
 * — a turn that starts on the lead's session while no `/api/ai/chat` request is open. Left
 * alone, both would run invisibly and never reach the chat rows that show them.
 *
 * This observer sits on every operon session's event stream and picks up exactly those
 * turns: while the UI is driving the session (`markDriven`) it stays silent; otherwise each
 * `turn.started` … `turn.ended` window is mapped through the same `OperonStreamMapper` →
 * `runAgentTurn` pipeline as a normal reply, persisted onto the chat whose `sessionId` is
 * this session, and published to the chat's turn stream so an open tab renders it as it streams.
 *
 * Such a turn can stop for an approval or a question like any other. The harness only asks a
 * live handler, and the UI-driven turn removes its own when it ends, so a passive turn
 * registers its own for as long as it runs; without one the harness parks the run durably
 * (`turn.paused`), where nothing in operon shows or answers it.
 */

interface ChatRef {
  chatId: number
  workspaceId?: number
  model?: string
  title?: string
  tp?: string
}

interface ObserveOptions {
  /** Push a `chat_complete` notification when a passive turn ends (leads, not teammates). */
  notifyOnTurnEnd?: boolean
}

interface ActiveRun {
  queue: PartQueue
  mapper: OperonStreamMapper
  /** The chat the turn renders on; without one there is nowhere to ask, so no handlers. */
  chat?: ChatRef
  approvals: Map<string, (response: ApprovalResponse) => void>
  questions: Map<string, (result: QuestionResult) => void>
}

interface Observation {
  session: HarnessSession
  unsubscribe: () => void
}

export interface PendingInjection {
  id: string
  text: string
}

// Keyed by session id but checked by INSTANCE: the peers network reopens a closed session
// (`actions.openSession` → `resumeSession`) as a new HarnessSession under the same id, and
// that new instance needs its own subscription.
const observed = new Map<string, Observation>()
const driven = new Set<string>()
/** The passive turn in flight on each session, by session id. */
const activeRuns = new Map<string, ActiveRun>()
/**
 * Framework steer id → caller's id & text, per live harness session. Shared between
 * `OperonRuntimeSession` (which enqueues steers) and passive turns (which may be what
 * consumes them when a background task or monitor woke the session).
 */
const pendingInjections = new WeakMap<HarnessSession, Map<string, PendingInjection>>()

export function registerPendingInjection(session: HarnessSession, steerId: string, entry: PendingInjection): void {
  let bySteer = pendingInjections.get(session)
  if (!bySteer) {
    bySteer = new Map()
    pendingInjections.set(session, bySteer)
  }
  bySteer.set(steerId, entry)
}

export function deletePendingInjection(session: HarnessSession, steerId: string): void {
  pendingInjections.get(session)?.delete(steerId)
}

export function hasPendingInjection(session: HarnessSession, steerId: string): boolean {
  return pendingInjections.get(session)?.has(steerId) === true
}

export function takePendingInjection(session: HarnessSession, steerId: string): PendingInjection | undefined {
  const bySteer = pendingInjections.get(session)
  const entry = bySteer?.get(steerId)
  if (entry !== undefined) bySteer?.delete(steerId)
  return entry
}

/** What the session was sent and has not read yet, oldest first, by framework steer id. */
export function listPendingInjections(session: HarnessSession): Array<[steerId: string, entry: PendingInjection]> {
  return [...(pendingInjections.get(session) ?? [])]
}

export function clearPendingInjections(session: HarnessSession): void {
  pendingInjections.delete(session)
}

function userSteerId(event: { message?: unknown; origin?: unknown }): string | undefined {
  const message = event.message as { role?: unknown } | undefined
  if (message?.role !== 'user') return undefined
  const origin = event.origin as { kind?: unknown; steerId?: unknown } | undefined
  if (origin?.kind !== 'user' && origin?.kind !== 'user_follow_up') return undefined
  return typeof origin.steerId === 'string' && origin.steerId.length > 0 ? origin.steerId : undefined
}

/** The UI is streaming this session right now — the observer must not double-record. */
export function markDriven(sessionId: string): void {
  driven.add(sessionId)
}

export function unmarkDriven(sessionId: string): void {
  driven.delete(sessionId)
}

/**
 * Hand the session's approval / question handlers back once a UI-driven turn is done with them:
 * to the passive turn already running on it (the harness can wake the next run before the
 * driven turn's stream has wound down), else to nobody.
 */
export function restoreIdleHandlers(session: HarnessSession): void {
  const run = activeRuns.get(session.id)
  if (run) installHandlers(session, run)
  else clearHandlers(session)
}

/**
 * Answer a request a passive turn is waiting on (`POST /permission-response`, via the session
 * manager's external resolver). False when no passive turn of this chat is waiting on that id.
 */
export function resolvePassiveApproval(chatId: number, approvalId: string, decision: PermissionDecision): boolean {
  for (const run of activeRuns.values()) {
    if (run.chat?.chatId !== chatId) continue
    if (answerPending(run, approvalId, decision)) return true
  }
  return false
}

function installHandlers(session: HarnessSession, run: ActiveRun): void {
  if (!run.chat) {
    clearHandlers(session)
    return
  }
  const handlers = interactiveHandlers({
    push: (part) => run.queue.push(part),
    mapper: run.mapper,
    approvals: run.approvals,
    questions: run.questions,
  })
  session.setApprovalHandler(handlers.approval)
  session.setQuestionHandler(handlers.question)
}

function clearHandlers(session: HarnessSession): void {
  session.setApprovalHandler(undefined)
  session.setQuestionHandler(undefined)
}

export function isObserved(sessionId: string): boolean {
  return observed.has(sessionId)
}

/** Stop observing (session closed / harness torn down). */
export function unobserveSession(sessionId: string): void {
  observed.get(sessionId)?.unsubscribe()
  observed.delete(sessionId)
}

/**
 * Attach the passive observer to `session`. Idempotent per session id. The chat is
 * resolved lazily on each turn (a chat row may be created after the session opened).
 */
export function observeSession(session: HarnessSession, options: ObserveOptions = {}): void {
  const current = observed.get(session.id)
  if (current?.session === session) return
  // Same id, new instance (reopened): drop the dead subscription first.
  current?.unsubscribe()
  let run: ActiveRun | null = null

  const finishRun = (): void => {
    if (!run) return
    const current = run
    run = null
    if (activeRuns.get(session.id) === current) activeRuns.delete(session.id)
    // Nothing can answer once the turn is over; a driven turn owns the handlers while it runs.
    cancelPending(current)
    if (!driven.has(session.id)) clearHandlers(session)
    // The mapper emits `finish` on `agent.ended`; a turn that ended some other way
    // (failed / cancelled) still needs its stream closed cleanly.
    current.queue.push({ type: 'finish', finishReason: 'stop' } as RuntimeStreamPart)
    current.queue.close()
  }

  const unsubscribe = session.onEvent((event: AgentEvent) => {
    // Dropped by a stop: it must not be taken for a message still waiting to be read.
    if (event.type === 'steer.discarded') deletePendingInjection(session, event.steerId)
    if (driven.has(session.id)) return
    const type = event.type as string
    if (type === 'turn.started' && event.address === 'main') {
      if (run) finishRun()
      run = {
        queue: new PartQueue(),
        mapper: new OperonStreamMapper((steerId) => takePendingInjection(session, steerId), session),
        chat: resolveChat(session.id),
        approvals: new Map(),
        questions: new Map(),
      }
      activeRuns.set(session.id, run)
      installHandlers(session, run)
      void runPassiveTurn(run, options)
      return
    }
    // The inbound message lands BEFORE `turn.started` (it is what starts the turn), so
    // it is recorded whether or not a run is open.
    if (type === 'message.appended' && event.address === 'main') {
      const appended = event as { message?: unknown; origin?: unknown }
      const steerId = userSteerId(appended)
      const tracked = steerId !== undefined && hasPendingInjection(session, steerId)
      // A tracked steer was already persisted by `injectIntoChat`. Mid-turn, `run.mapper`
      // consumes it below to place `data-injected-input` inside the reply; between turns,
      // no mapper is open so clear the entry here and avoid writing a duplicate user row.
      if (tracked && !run) takePendingInjection(session, steerId)
      const text = transcriptUserText(appended)
      // A notice the agent reads while a turn runs goes in the reply, where it read it
      // (the mapper below places it); only one that wakes the agent gets a row of its own.
      if (text && !tracked && !(run && automatedNoticeText(appended))) {
        const chat = resolveChat(session.id)
        const from = peerSender(appended)
        if (chat) persistInjectedUserMessage(chat.chatId, userUiMessage(text, from))
      }
      // An open run still maps it: an assistant message carries the tool-call arguments an
      // approval request shows, and the reason a failed model call ended the step.
    }
    if (!run) return
    for (const part of run.mapper.map(event)) run.queue.push(part)
    if (type === 'turn.ended' && event.address === 'main') finishRun()
  })

  observed.set(session.id, {
    session,
    unsubscribe: () => {
      unsubscribe()
      finishRun()
    },
  })
}

function resolveChat(sessionId: string): ChatRef | undefined {
  const row = getChatStorage()?.findChatBySessionId(sessionId)
  if (!row) return undefined
  return { chatId: row.id, workspaceId: row.workspaceId, model: row.model, title: row.title, tp: row.tp }
}

async function runPassiveTurn(run: ActiveRun, options: ObserveOptions): Promise<void> {
  const chat = run.chat
  if (!chat) {
    // No chat row for this session: drain so the queue never backs up.
    for await (const _ of run.queue) {
      // discard
    }
    return
  }

  const turn = await runChatTurn(
    {
      chatId: chat.chatId,
      messages: [],
      modelId: chat.model,
      providerId: 'custom',
      workspaceId: chat.workspaceId ?? undefined,
    },
    {
      output: run.queue,
      // A request waiting on the person marks the tab and reaches the inbox, as for any turn.
      notifyInbox: chat.tp === 'chat',
    },
  )
  const result = await turn.ended
  const { message, status, error } = result
  if (status === 'failed') console.warn(`[operon.peers] passive turn on chat ${chat.chatId} failed: ${error}`)
  if (message && options.notifyOnTurnEnd) notifyChatReply(result, chat.workspaceId, 'A teammate reported back')
}

function userUiMessage(text: string, peerFrom?: string): UIMessage {
  return {
    id: randomUUID(),
    role: 'user',
    parts: [{ type: 'text', text }],
    // A peer delivery is a user-role message only because that is how it reaches the
    // model. The stamp lets the UI render it as what it is — another agent talking —
    // instead of as something this user typed.
    ...(peerFrom ? { metadata: { peer: { from: peerFrom } } } : {}),
  }
}
