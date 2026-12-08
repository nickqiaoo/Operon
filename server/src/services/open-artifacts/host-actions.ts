import { randomUUID } from 'node:crypto'
import type {
  OpenArtifactsHostAction,
  OpenArtifactsHostFrame,
  OpenArtifactsHostResult,
} from '../../../../shared/open-artifacts.js'

export const OPEN_ARTIFACTS_ACTION_TIMEOUT_MS = 15_000
export const OPEN_ARTIFACTS_NO_WINDOW = 'No Operon window is connected to receive Open Artifacts actions.'
export const OPEN_ARTIFACTS_TIMED_OUT = 'Operon window did not acknowledge the Open Artifacts action in time.'

type ActionPayload =
  | Omit<Extract<OpenArtifactsHostAction, { kind: 'wake' }>, 'id'>
  | Omit<Extract<OpenArtifactsHostAction, { kind: 'open' }>, 'id'>
  | Omit<Extract<OpenArtifactsHostAction, { kind: 'start-session' }>, 'id'>

type PendingEntry = {
  action: OpenArtifactsHostAction
  settle: (result: OpenArtifactsHostResult) => void
}

const pending = new Map<string, PendingEntry>()
const listeners = new Set<(frame: OpenArtifactsHostFrame) => void>()

export function subscribeOpenArtifactsActions(listener: (frame: OpenArtifactsHostFrame) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function pendingOpenArtifactsActions(): OpenArtifactsHostAction[] {
  return [...pending.values()].map((entry) => entry.action)
}

export function hasOpenArtifactsActionListeners(): boolean {
  return listeners.size > 0
}

export function requestOpenArtifactsAction(
  input: ActionPayload,
  timeoutMs = OPEN_ARTIFACTS_ACTION_TIMEOUT_MS,
): Promise<OpenArtifactsHostResult> {
  if (listeners.size === 0) {
    return Promise.resolve({ ok: false, error: OPEN_ARTIFACTS_NO_WINDOW })
  }
  const action: OpenArtifactsHostAction = { ...input, id: randomUUID() } as OpenArtifactsHostAction
  return new Promise<OpenArtifactsHostResult>((resolve) => {
    const finish = (result: OpenArtifactsHostResult) => {
      if (!pending.delete(action.id)) return
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => finish({ ok: false, error: OPEN_ARTIFACTS_TIMED_OUT }), timeoutMs)
    timer.unref?.()
    pending.set(action.id, { action, settle: finish })
    for (const listener of [...listeners]) {
      listener({ type: 'action', action })
    }
  })
}

export function answerOpenArtifactsAction(id: string, result: OpenArtifactsHostResult): boolean {
  const entry = pending.get(id)
  if (!entry) return false
  entry.settle(result)
  return true
}

export function resetOpenArtifactsActionsForTests(): void {
  for (const entry of [...pending.values()]) {
    entry.settle({ ok: false, error: 'Reset' })
  }
  listeners.clear()
}
