import { create } from 'zustand'
import type { DispatchInput, LogicalProject, WireChatRef } from '@shared/coordinators'
import { apiOn } from './chat-api-context'
import { ApiError } from './api-client'
import { invalidateCoordinatorWork, invalidateLogicalProjects, newOperationId } from './coordinator-queries'
import { useProjectStore } from '@/stores/project-store'

interface Attempt {
  projectId: string
  remoteHost?: string
  targetNode?: string
  host: WireChatRef
  input: DispatchInput
  busy: boolean
}

// Keep unresolved requests across dialog and page changes, but never persist prompts to disk.
export const useThreadAttempts = create<{ attempts: Attempt[] }>(() => ({ attempts: [] }))

function update(attempt: Attempt, keep: boolean) {
  useThreadAttempts.setState((state) => ({
    attempts: keep
      ? state.attempts.map((a) => (a === attempt ? { ...a, busy: false } : a))
      : state.attempts.filter((a) => a !== attempt),
  }))
}

export async function dispatchThread(
  project: LogicalProject,
  body: Omit<DispatchInput, 'operationId'>,
  remoteHost?: string,
  targetNode?: string,
) {
  const { logicalProjectId: projectId, coordinatorRef: host } = project
  const previous = useThreadAttempts
    .getState()
    .attempts.find(
      (a) =>
        a.projectId === projectId &&
        a.remoteHost === remoteHost &&
        a.host.nodeId === host.nodeId &&
        JSON.stringify(a.input) === JSON.stringify({ ...body, operationId: a.input.operationId }),
    )
  if (previous) return recheckThread(previous)
  const attempt = {
    projectId,
    host,
    remoteHost,
    targetNode,
    input: { ...body, operationId: newOperationId() },
    busy: true,
  }
  useThreadAttempts.setState((state) => ({ attempts: [...state.attempts, attempt] }))
  return deliver(attempt, false)
}

export async function recheckThread(attempt: Attempt) {
  if (attempt.busy || !useThreadAttempts.getState().attempts.includes(attempt)) return
  const busy = { ...attempt, busy: true }
  useThreadAttempts.setState((state) => ({ attempts: state.attempts.map((a) => (a === attempt ? busy : a)) }))
  return deliver(busy, true)
}

async function deliver(attempt: Attempt, check: boolean): Promise<WireChatRef | undefined> {
  const { host, projectId, input, remoteHost, targetNode } = attempt
  const api = apiOn(remoteHost)
  let unresolved = true
  try {
    const receipt = check
      ? await api.coordinatorOperation(host.chatId, input.operationId).catch((error) => {
          if (!(error instanceof ApiError && error.status === 404 && error.code === 'operation_not_found')) throw error
          // The original request may never have reached the host. Retry only that exact operation.
          return api.coordinatorDispatch(host.chatId, input)
        })
      : await api.coordinatorDispatch(host.chatId, input)
    if (receipt.operationId !== input.operationId) return
    if (receipt.state === 'failed') throw new ApiError(422, receipt.code ?? 'dispatch_failed')
    if (receipt.state !== 'accepted' || receipt.chat.nodeId !== input.place.nodeId) return
    unresolved = false
    if (input.worktree === 'new') {
      const store = useProjectStore.getState()
      if (!targetNode) void store.loadProjects().catch(() => undefined)
      else void store.loadRemoteProjects(targetNode)
    }
    return receipt.chat
  } catch (error) {
    // A host too old to take a permission mode refuses the whole request.
    if (
      remoteHost &&
      error instanceof ApiError &&
      error.status === 400 &&
      input.assignee.kind === 'provider' &&
      input.assignee.modeId
    ) {
      unresolved = false
      throw new ApiError(422, error.message, 'peer_upgrade_required')
    }
    if (error instanceof ApiError && [400, 403, 409, 422].includes(error.status)) unresolved = false
    throw error
  } finally {
    update(attempt, unresolved)
    void invalidateCoordinatorWork(host.chatId, remoteHost)
    void invalidateLogicalProjects(projectId, remoteHost)
  }
}
