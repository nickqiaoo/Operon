import type { UIMessage } from 'ai'
import type { PermissionDecision } from '@operon/agent-runtime'
import type { ApprovalResponseSnapshot } from './types.js'
import { getSessionManager } from './state.js'
import { isHostOnlyApproval, resolveHostApproval } from './host-approval-broker.js'
import { resolvePendingApproval } from './chat-pending-input.js'

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isToolLikePart = (value: unknown): value is Record<string, unknown> => {
  if (!isObjectRecord(value)) return false
  const type = value.type
  return typeof type === 'string' && (type === 'dynamic-tool' || type.startsWith('tool-'))
}

export const getApprovalResponseSnapshot = (message: UIMessage | undefined): ApprovalResponseSnapshot | null => {
  if (!message || message.role !== 'assistant') return null

  for (let index = message.parts.length - 1; index >= 0; index -= 1) {
    const part = message.parts[index]
    if (!isToolLikePart(part)) continue
    const partRecord = part as Record<string, unknown>

    const approval = isObjectRecord(partRecord.approval) ? partRecord.approval : null
    const approvalId = typeof approval?.id === 'string' ? approval.id : null
    const approved = typeof approval?.approved === 'boolean' ? approval.approved : null
    if (!approvalId || approved === null) continue

    return {
      approvalId,
      approved,
      reason: approval && typeof approval.reason === 'string' ? approval.reason : undefined,
      state: typeof partRecord.state === 'string' ? partRecord.state : 'approval-responded',
    }
  }

  return null
}

export function applyApprovalResponseToHistory(
  dbHistory: UIMessage[],
  response: ApprovalResponseSnapshot,
): { assistantIndex: number; assistantMessage: UIMessage; nextHistory: UIMessage[] } | null {
  for (let messageIndex = dbHistory.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = dbHistory[messageIndex]
    if (message.role !== 'assistant') continue

    let matched = false
    const nextParts = message.parts.map<UIMessage['parts'][number]>((part) => {
      if (!isToolLikePart(part)) return part
      const partRecord = part as Record<string, unknown>
      const approval = isObjectRecord(partRecord.approval) ? partRecord.approval : null
      if (approval?.id !== response.approvalId) return part

      matched = true
      return {
        ...part,
        state: response.state,
        approval: {
          id: response.approvalId,
          approved: response.approved,
          ...(response.reason ? { reason: response.reason } : {}),
        },
      } as typeof part
    })

    if (!matched) continue

    const assistantMessage: UIMessage = {
      ...message,
      parts: nextParts,
    }
    return {
      assistantIndex: messageIndex,
      assistantMessage,
      nextHistory: [
        ...dbHistory.slice(0, messageIndex),
        assistantMessage,
        ...dbHistory.slice(messageIndex + 1),
      ],
    }
  }

  return null
}

// Requests arrive from HTTP and integrations. An invalid reply leaves the request pending.
function parsePermissionDecision(value: unknown): PermissionDecision | null {
  const reply = typeof value === 'string' ? { outcome: value } : value
  if (!isObjectRecord(reply) || Array.isArray(reply) || !Object.hasOwn(reply, 'outcome')) return null
  const { outcome, updatedInput, reason, optionId } = reply
  if (optionId !== undefined && (typeof optionId !== 'string' || !optionId.trim())) return null
  if (reason !== undefined && typeof reason !== 'string') return null
  if (updatedInput !== undefined && (!isObjectRecord(updatedInput) || Array.isArray(updatedInput))) return null

  switch (outcome) {
    case 'allow':
      return { type: 'allow', updatedInput, ...(optionId ? { optionId } : {}) }
    case 'deny':
      return { type: 'deny', reason, ...(optionId ? { optionId } : {}) }
    case 'allowAlways':
      return { type: 'allow-always', updatedInput }
    default:
      return null
  }
}

export function handlePermissionResponse(id: string, outcome: unknown, chatId: number): boolean {
  if (typeof id !== 'string' || !id.trim() || !Number.isSafeInteger(chatId)) return false
  const decision = parsePermissionDecision(outcome)
  if (!decision) return false
  // Providers may queue unknown IDs. Never forward a rejected or stale host-only reply.
  const resolved = isHostOnlyApproval(id)
    ? resolveHostApproval(chatId, id, decision)
    : getSessionManager().resolvePermission(chatId, id, decision)
  if (resolved) resolvePendingApproval(chatId, id)
  return resolved
}
