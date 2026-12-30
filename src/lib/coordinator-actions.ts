import type { IntlShape } from 'react-intl'
import { create } from 'zustand'
import { apiOn } from './chat-api-context'
import { ApiError } from './api-client'
import { invalidateCoordinatorWork, newOperationId } from './coordinator-queries'
import type { WorkActionInput, WorkActionReceipt, WorkItem } from '@shared/coordinators'

/**
 * Follow up on / stop a chat from a Project's Overview or a Bot's details.
 *
 * The rule that shapes this file: an action whose answer never came may still
 * have been delivered. So it isn't forgotten — it stays here, unconfirmed, with
 * its operation id, and the only way to send it again is Retry, which reuses
 * that id so the server finds the first one instead of delivering twice. A new
 * action on the same chat waits until the user retries or dismisses it.
 */

export type WorkActionRequest = { action: 'send'; text: string } | { action: 'stop' }

export interface PendingWorkAction {
  coordinatorChatId: number
  remoteHost?: string
  input: WorkActionInput
  /** `sending`: in flight. `unconfirmed`: asked, no definite answer. */
  status: 'sending' | 'unconfirmed'
}

interface WorkActionsState {
  pending: Record<string, PendingWorkAction>
}

export const useWorkActionsStore = create<WorkActionsState>(() => ({ pending: {} }))

// A read-only Bot view of a Project thread must never inherit its retry controls.
export const workItemKey = (parent: number, { chat, linkId }: WorkItem, remoteHost?: string): string =>
  `${remoteHost ?? 'local'}:${parent}:${chat.nodeId}:${chat.chatId}:${linkId ?? ''}`

function setPending(key: string, value: PendingWorkAction | null): void {
  useWorkActionsStore.setState((s) => {
    const pending = { ...s.pending }
    if (value) pending[key] = value
    else delete pending[key]
    return { pending }
  })
}

export function usePendingWorkAction(
  coordinatorChatId: number,
  item: WorkItem,
  remoteHost?: string,
): PendingWorkAction | undefined {
  return useWorkActionsStore((s) => s.pending[workItemKey(coordinatorChatId, item, remoteHost)])
}

/** Which actions the row offers: what the server allows, and Stop only with a turn to name. */
export function availableWorkActions(item: WorkItem): { send: boolean; stop: boolean } {
  return {
    send: item.allowed.includes('send'),
    stop: item.allowed.includes('stop') && !!item.turnId,
  }
}

export type WorkActionOutcome =
  | { kind: 'accepted'; receipt: WorkActionReceipt }
  /** Not known to have arrived; kept for Retry. `offline`: the machine is unreachable. */
  | { kind: 'unconfirmed'; offline: boolean }
  /** The server said no (or the work changed underneath): nothing was delivered. */
  | { kind: 'rejected'; error: unknown }
  | { kind: 'failed'; code?: string }
  /** Another action on this chat is in flight or unconfirmed. */
  | { kind: 'busy' }

/** 400/403/404/409/422: a definite no. Anything else may or may not have arrived. */
function isRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status)
}

async function deliver(key: string, entry: PendingWorkAction): Promise<WorkActionOutcome> {
  setPending(key, { ...entry, status: 'sending' })
  try {
    const receipt = await apiOn(entry.remoteHost).coordinatorAction(entry.coordinatorChatId, entry.input)
    if (receipt.state === 'pending' || receipt.state === 'uncertain') {
      setPending(key, { ...entry, status: 'unconfirmed' })
      return { kind: 'unconfirmed', offline: false }
    }
    setPending(key, null)
    void invalidateCoordinatorWork(entry.coordinatorChatId, entry.remoteHost)
    return receipt.state === 'accepted' ? { kind: 'accepted', receipt } : { kind: 'failed', code: receipt.code }
  } catch (error) {
    if (isRefusal(error)) {
      setPending(key, null)
      // What it was allowed to do, or which turn is running, has changed: read it again.
      void invalidateCoordinatorWork(entry.coordinatorChatId, entry.remoteHost)
      return { kind: 'rejected', error }
    }
    setPending(key, { ...entry, status: 'unconfirmed' })
    return {
      kind: 'unconfirmed',
      offline: error instanceof ApiError && (error.status === 503 || error.code === 'node_offline'),
    }
  }
}

/** Start an action on a WorkItem. Refuses (`busy`) while another one on it is unsettled. */
export function performWorkAction(
  coordinatorChatId: number,
  item: WorkItem,
  request: WorkActionRequest,
  remoteHost?: string,
): Promise<WorkActionOutcome> {
  const key = workItemKey(coordinatorChatId, item, remoteHost)
  if (useWorkActionsStore.getState().pending[key]) return Promise.resolve({ kind: 'busy' })
  const base = { operationId: newOperationId(), target: item.chat, ...(item.linkId ? { linkId: item.linkId } : {}) }
  let input: WorkActionInput
  if (request.action === 'send') {
    input = { ...base, action: 'send', text: request.text }
  } else {
    // Stop names the turn it means, so a stop that arrives late can't end the next one.
    if (!item.turnId) return Promise.resolve({ kind: 'rejected', error: new ApiError(409, 'no running turn') })
    input = { ...base, action: 'stop', expectedTurnId: item.turnId }
  }
  return deliver(key, { coordinatorChatId, remoteHost, input, status: 'sending' })
}

/** Send an unconfirmed action again, as the same operation. */
export function retryWorkAction(
  coordinatorChatId: number,
  item: WorkItem,
  remoteHost?: string,
): Promise<WorkActionOutcome> {
  const key = workItemKey(coordinatorChatId, item, remoteHost)
  const entry = useWorkActionsStore.getState().pending[key]
  if (!entry || entry.status !== 'unconfirmed') return Promise.resolve({ kind: 'busy' })
  return deliver(key, entry)
}

/** Stop tracking an unconfirmed action (it may still arrive). */
export function dismissWorkAction(coordinatorChatId: number, item: WorkItem, remoteHost?: string): void {
  const key = workItemKey(coordinatorChatId, item, remoteHost)
  if (useWorkActionsStore.getState().pending[key]?.status === 'unconfirmed') setPending(key, null)
}

/** The toast for an outcome; null where the row itself says enough. */
export function workActionMessage(
  intl: IntlShape,
  action: WorkActionRequest['action'],
  outcome: WorkActionOutcome,
): { tone: 'success' | 'error' | 'info'; text: string } | null {
  switch (outcome.kind) {
    case 'busy':
      return null
    case 'accepted':
      if (action === 'stop')
        return {
          tone: 'success',
          text: intl.formatMessage({ id: 'work.action.stopped', defaultMessage: 'Stop sent.' }),
        }
      return outcome.receipt.delivery === 'followup'
        ? {
            tone: 'success',
            text: intl.formatMessage({
              id: 'work.action.queued',
              defaultMessage: 'Queued. It goes in after the current turn.',
            }),
          }
        : { tone: 'success', text: intl.formatMessage({ id: 'work.action.sent', defaultMessage: 'Message sent.' }) }
    case 'unconfirmed':
      return outcome.offline
        ? {
            tone: 'error',
            text: intl.formatMessage({
              id: 'work.action.offline',
              defaultMessage: "The machine can't be reached. Retry when it's back; it won't be sent twice.",
            }),
          }
        : {
            tone: 'info',
            text: intl.formatMessage({
              id: 'work.action.unconfirmed',
              defaultMessage: 'Not confirmed yet. Retry checks it without sending twice.',
            }),
          }
    case 'failed':
      return { tone: 'error', text: workActionFailure(intl, action, outcome.code) }
    case 'rejected':
      return { tone: 'error', text: workActionRefusal(intl, action, outcome.error) }
  }
}

function workActionFailure(intl: IntlShape, action: WorkActionRequest['action'], code: string | undefined): string {
  if (code === 'turn_changed' || code === 'not_running') {
    return intl.formatMessage({ id: 'work.action.turnChanged', defaultMessage: 'That turn already ended.' })
  }
  return action === 'stop'
    ? intl.formatMessage({ id: 'work.action.stopFailed', defaultMessage: "It couldn't be stopped." })
    : intl.formatMessage({ id: 'work.action.sendFailed', defaultMessage: "The message couldn't be delivered." })
}

function workActionRefusal(intl: IntlShape, action: WorkActionRequest['action'], error: unknown): string {
  const status = error instanceof ApiError ? error.status : 0
  switch (status) {
    case 403:
      return intl.formatMessage({
        id: 'work.action.forbidden',
        defaultMessage: 'This chat is managed elsewhere. Open it to act on it.',
      })
    case 404:
      return intl.formatMessage({ id: 'coordinator.error.notFound', defaultMessage: 'It no longer exists.' })
    case 409:
      return action === 'stop'
        ? intl.formatMessage({ id: 'work.action.turnChanged', defaultMessage: 'That turn already ended.' })
        : intl.formatMessage({
            id: 'work.action.conflict',
            defaultMessage: 'It changed in the meantime. Check its latest state and try again.',
          })
    case 422:
      return intl.formatMessage({ id: 'work.action.unavailable', defaultMessage: "It can't take that right now." })
    default:
      return intl.formatMessage({ id: 'work.action.invalid', defaultMessage: "That request wasn't accepted." })
  }
}
