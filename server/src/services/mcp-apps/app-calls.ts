import { randomUUID } from 'node:crypto'
import type { AppCallFrame, AppCallOutcome, AppCallRequest } from '../../../../shared/mcp-apps.js'

/**
 * Calls the server asks an open app panel to answer. The renderer hears about them on the
 * `app-calls` event channel, hands each to the panel of the same chat, and posts the outcome to
 * `POST /api/mcp-apps/app-calls/:id`. Every open window hears a call, so one takes it first
 * (`POST /api/mcp-apps/app-calls/:id/claim`) and only that one carries it out.
 */
export const APP_CALL_TIMEOUT_MS = 30_000
export const APP_CALL_NO_WINDOW =
  'No Operon window is open to show the workflow canvas. Use workflow_get and workflow_update instead.'
export const APP_CALL_TIMED_OUT =
  "The workflow canvas didn't respond. Ask the user to open this chat and its workflow panel, then try again."
export const APP_CALL_CANCELLED = 'Cancelled.'

type Pending = { call: AppCallRequest; settle: (outcome: AppCallOutcome) => void; claimed?: boolean }
const pending = new Map<string, Pending>()
const listeners = new Set<(frame: AppCallFrame) => void>()

export function subscribeAppCalls(listener: (frame: AppCallFrame) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function pendingAppCalls(): AppCallRequest[] {
  return [...pending.values()].map((p) => p.call)
}

export function notifyAppCatalogChanged(appId: string) {
  for (const listener of listeners) listener({ type: 'catalog', appId })
}

export function requestAppCall(
  input: Omit<AppCallRequest, 'id'>,
  signal?: AbortSignal,
  timeoutMs = APP_CALL_TIMEOUT_MS,
): Promise<AppCallOutcome> {
  const unavailable = input.preview ? 'Open this conversation in Operon desktop and retry the preview.' : undefined
  if (listeners.size === 0) return Promise.resolve({ ok: false, error: unavailable ?? APP_CALL_NO_WINDOW })
  if (signal?.aborted) return Promise.resolve({ ok: false, error: APP_CALL_CANCELLED })
  const call: AppCallRequest = { ...input, id: randomUUID() }
  return new Promise<AppCallOutcome>((resolve) => {
    const finish = (outcome: AppCallOutcome) => {
      if (!pending.delete(call.id)) return
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(outcome)
    }
    const onAbort = () => finish({ ok: false, error: APP_CALL_CANCELLED })
    const timer = setTimeout(() => finish({ ok: false, error: unavailable ?? APP_CALL_TIMED_OUT }), timeoutMs)
    signal?.addEventListener('abort', onAbort)
    pending.set(call.id, { call, settle: finish })
    for (const listener of [...listeners]) listener({ type: 'call', call })
  })
}

/** True for the first window to ask; false when another took the call or it already finished. */
export function claimAppCall(id: string): boolean {
  const entry = pending.get(id)
  if (!entry || entry.claimed) return false
  entry.claimed = true
  return true
}

/** False when the call is unknown or already answered / timed out. */
export function answerAppCall(id: string, outcome: AppCallOutcome): boolean {
  const entry = pending.get(id)
  if (!entry) return false
  entry.settle(outcome)
  return true
}

/** Test seam. */
export function resetAppCallsForTests(): void {
  for (const entry of [...pending.values()]) entry.settle({ ok: false, error: APP_CALL_CANCELLED })
  listeners.clear()
}
