import { randomUUID } from 'node:crypto'
import type {
  OpenArtifactsHostAction,
  OpenArtifactsHostFrame,
  OpenArtifactsHostResult,
  OpenArtifactsView,
} from '../../../../shared/open-artifacts.js'

export const OPEN_ARTIFACTS_ACTION_TIMEOUT_MS = 15_000
export const OPEN_ARTIFACTS_NO_WINDOW = 'No Operon window is connected to receive Open Artifacts actions.'
export const OPEN_ARTIFACTS_TIMED_OUT = 'Operon window did not acknowledge the Open Artifacts action in time.'

type ActionPayload =
  | Omit<Extract<OpenArtifactsHostAction, { kind: 'wake' }>, 'id'>
  | Omit<Extract<OpenArtifactsHostAction, { kind: 'open' }>, 'id'>

type PendingEntry = {
  action: OpenArtifactsHostAction
  settle: (result: OpenArtifactsHostResult) => void
}

const pending = new Map<string, PendingEntry>()
const VIEWS_KEPT = 32
const views = new Map<string, OpenArtifactsView>()
const listeners = new Set<(frame: OpenArtifactsHostFrame) => void>()

export function subscribeOpenArtifactsActions(listener: (frame: OpenArtifactsHostFrame) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Tells open windows what is selected in an artifact page; a window that connects later gets it on sync. */
export function publishOpenArtifactsView(view: OpenArtifactsView): void {
  views.delete(view.url)
  views.set(view.url, view)
  if (views.size > VIEWS_KEPT) views.delete(views.keys().next().value!)
  for (const listener of [...listeners]) listener({ type: 'view', view })
}

export function openArtifactsViews(): OpenArtifactsView[] {
  return [...views.values()]
}

export function pendingOpenArtifactsActions(): OpenArtifactsHostAction[] {
  return [...pending.values()].map((entry) => entry.action)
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
  views.clear()
}
