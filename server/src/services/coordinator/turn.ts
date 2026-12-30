import { extractAssistantText } from '../ai/message-utils.js'
import type { UIMessage } from 'ai'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import type { ReportSource } from '../../storage/coordinator-wakes.js'
import type { CoordinatorInbox, Delivery } from './inbox.js'
import type { CoordinatorProfile } from './runtime.js'
import { silentPeerTurn } from './thread-peers.js'

/**
 * The coordinator's part of one chat turn, in the order chat-flow calls it:
 *
 *   claim → (start fails? failStart) → accept → checkSend → settle (inside the
 *   reply's own write) → close
 *
 * chat-flow keeps running the model and the turn's lifecycle; what a turn owes
 * the report inbox lives here. `settleCoordinatorTurn` must run inside the same
 * `store.write` as the reply it settles, so a saved reply and its settled
 * reports are one transaction.
 */
export interface CoordinatorTurnReports {
  /** Reports this turn carries to the model. */
  delivery?: Delivery
  /** Where this turn's own outcome reports to (a thread reporting to its coordinator). */
  reportSource?: ReportSource
}

/**
 * The reports a turn starts with. A background report turn arrives with its
 * delivery; an ordinary user message claims what is waiting (`claimForUser`).
 * A report turn never reports itself onward.
 */
export function claimCoordinatorTurn(
  inbox: CoordinatorInbox,
  chatId: number,
  requestId: string,
  options: {
    delivery?: Delivery
    claimForUser: boolean
    skipPersistence?: boolean
  },
): CoordinatorTurnReports {
  const delivery = options.delivery ?? (options.claimForUser ? inbox.claim(chatId, requestId, false) : undefined)
  const reportSource = !delivery?.background && !options.skipPersistence ? inbox.source(chatId) : undefined
  return { delivery, reportSource }
}

/**
 * The turn never started. Its reports wait for the next user message (a user
 * turn) or are settled failed (a report turn); the thread's own outcome is
 * recorded unless the user cancelled it.
 */
export function failCoordinatorStart(
  inbox: CoordinatorInbox | undefined,
  reports: CoordinatorTurnReports,
  requestId: string,
  cancelled: boolean,
  error: unknown,
) {
  try {
    if (reports.delivery) inbox?.unfinished(reports.delivery, 'failed')
    if (reports.reportSource && !cancelled) {
      inbox?.record(reports.reportSource, requestId, undefined, error instanceof Error ? error.message : String(error))
    }
  } catch (reportError) {
    console.warn('[coordinator] failed to store startup outcome', reportError)
  }
}

/** The provider took the turn: its reports are no longer safe to resend blindly. */
export function acceptCoordinatorTurn(inbox: CoordinatorInbox | undefined, delivery: Delivery | undefined) {
  if (delivery) inbox?.settle(delivery, 'accepted')
}

/**
 * Re-check right before the model is called, after every await of the setup.
 * A trigger's isolated run stops if its rule was disabled or edited meanwhile.
 */
export function checkCoordinatorSend(
  store: CoordinatorStore | undefined,
  inbox: CoordinatorInbox | undefined,
  turn: {
    delivery?: Delivery
    profile?: CoordinatorProfile
    chatId: number
    operationId?: string
    triggerNotification?: boolean
  },
) {
  if (turn.delivery) inbox?.sending(turn.delivery)
  if (
    turn.profile?.isolatedTrigger &&
    !turn.triggerNotification &&
    !store?.triggerRunActive(turn.chatId, turn.operationId)
  ) {
    throw new Error('Trigger no longer active')
  }
}

/** A report turn that told the user nothing. It is settled without a message. */
export function silentReport(delivery: Delivery | undefined, message: UIMessage) {
  return !!delivery?.background && !extractAssistantText(message)
}

/** What a reply that relayed reports records about them. */
export function coordinatorReplyMetadata(
  delivery: Delivery,
  requestId: string,
  profile: CoordinatorProfile | undefined,
) {
  return {
    coordinatorOperationIds: delivery.batch.map((w) => w.operationId),
    coordinatorRequestId: requestId,
    ...(profile?.role === 'project' && {
      projectThreadLinks: delivery.batch.flatMap((w) => (w.report.linkId ? [w.report.linkId] : [])),
    }),
    ...(delivery.background && { coordinatorReport: true }),
    ...(delivery.background &&
      delivery.batch.every((w) => w.report.worker === 'heartbeat') && { heartbeatNotice: true }),
  }
}

/**
 * Settle the turn's reports with its reply. Done when the reply succeeded; a
 * failed or stopped user turn keeps them for the next user message without
 * waking the coordinator again. The thread's own outcome is recorded unless
 * the user stopped it.
 */
export function settleCoordinatorTurn(
  inbox: CoordinatorInbox | undefined,
  reports: CoordinatorTurnReports,
  outcome: {
    requestId: string
    message: UIMessage
    cancelled: boolean
    error?: string
    /** What started the turn. */
    prompt?: UIMessage
  },
) {
  const { delivery, reportSource } = reports
  if (delivery) {
    if (outcome.cancelled || outcome.error) inbox?.unfinished(delivery, outcome.cancelled ? 'cancelled' : 'failed')
    else inbox?.settle(delivery, 'done')
  }
  if (reportSource && !outcome.cancelled) {
    // Answering another thread is between the two of them; the project chat hears about work.
    const quiet = silentPeerTurn({
      status: outcome.error ? 'failed' : 'completed',
      prompt: outcome.prompt,
      message: outcome.message,
    })
    inbox?.record(reportSource, outcome.requestId, outcome.message, outcome.error, quiet)
  }
}

/** Only a claim still open at the very end (the final save failed) reaches this. */
export function closeCoordinatorTurn(inbox: CoordinatorInbox | undefined, delivery: Delivery | undefined) {
  if (delivery) inbox?.settle(delivery, 'uncertain')
}
