import type { UIMessage } from 'ai'
import type { PermissionDecision } from '@operon/agent-runtime'
import type { ApprovalResponseSnapshot, PermissionOutcome, PermissionOutcomeKind } from './types.js'
import { needsConversationToAnswer } from '@shared/pending-input'
import { getChatTurnStatus } from './chat-turn-lifecycle.js'
import { getChatStorage, getSessionManager } from './state.js'
import { resolveHostApproval } from './host-approval-broker.js'
import { listPendingApprovals, resolvePendingApproval } from './chat-pending-input.js'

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

const isPermissionOutcomeObject = (
  outcome: PermissionOutcome | unknown
): outcome is Exclude<PermissionOutcome, PermissionOutcomeKind> => {
  if (!outcome || typeof outcome !== 'object') return false
  const record = outcome as { outcome?: unknown }
  return record.outcome === 'allow' || record.outcome === 'deny' || record.outcome === 'allowAlways'
}

export function handlePermissionResponse(id: string, outcome: PermissionOutcome, chatId: number, decisionSource = 'human'): boolean {
  const sessionManager = getSessionManager()
  let decision: PermissionDecision
  if (outcome === 'allow' || (isPermissionOutcomeObject(outcome) && outcome.outcome === 'allow')) {
    const updatedInput = isPermissionOutcomeObject(outcome) ? outcome.updatedInput : undefined
    const optionId = isPermissionOutcomeObject(outcome) ? outcome.optionId : undefined
    decision = { type: 'allow', updatedInput, ...(optionId ? { optionId } : {}) }
  } else if (outcome === 'deny' || (isPermissionOutcomeObject(outcome) && outcome.outcome === 'deny')) {
    const reason = isPermissionOutcomeObject(outcome) ? outcome.reason : undefined
    const optionId = isPermissionOutcomeObject(outcome) ? outcome.optionId : undefined
    decision = { type: 'deny', reason, ...(optionId ? { optionId } : {}) }
  } else if (outcome === 'allowAlways' || (isPermissionOutcomeObject(outcome) && outcome.outcome === 'allowAlways')) {
    const updatedInput = isPermissionOutcomeObject(outcome) ? outcome.updatedInput : undefined
    decision = { type: 'allow-always', updatedInput }
  } else {
    decision = { type: 'allow' }
  }
  // A rejected or stale dispatch form must not fall through to a provider that
  // queues unknown approvals and reports them as successful.
  const pending = listPendingApprovals(chatId).find(item => item.approvalId === id)
  const turnId = getChatTurnStatus(chatId).turnId
  const resolved = id?.startsWith('dispatch:')
    ? resolveHostApproval(chatId, id, decision)
    : sessionManager.resolvePermission(chatId, id, decision)
  if (resolved) {
    resolvePendingApproval(chatId, id)
    if (pending && !needsConversationToAnswer(pending)) {
      // A bookkeeping failure must not cause clients to retry an accepted decision.
      try {
        getChatStorage()?.coordinators?.recordDecision(chatId, pending.toolName,
          decision.type === 'deny' ? 'denied' : decision.type === 'allow-always' ? 'always_allowed' : 'allowed_once',
          { source: decisionSource, approvalId: id, turnId })
      } catch (error) { console.error('[BotAudit] Could not persist permission decision', error) }
    }
  }
  return resolved
}
