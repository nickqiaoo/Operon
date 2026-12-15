import type { RuntimeApprovalRequestPart } from '@operon/agent-runtime'
import type { PermissionHandler } from './permission-handler.js'
import type { ChannelRef, IMProvider } from './types.js'

type ApprovalRequestEvent = RuntimeApprovalRequestPart

export interface ForwardApprovalEventArgs {
  event: ApprovalRequestEvent
  handler: PermissionHandler
  provider: IMProvider
  ref: ChannelRef
  channelKey: string
  internalChatId: number
}

/** Bridge the approval for this turn to native buttons in the originating conversation. */
export async function forwardApprovalEvent(args: ForwardApprovalEventArgs): Promise<void> {
  const { event, handler, provider, ref, channelKey, internalChatId } = args
  const approvalId = event.approvalId
  const toolName = event.toolCall.toolName
  const input = toInputRecord(event.toolCall.input)

  handler.addPending({
    approvalId,
    chatId: internalChatId,
    channelKey,
    ref,
    toolName,
    input,
  })

  if (toolName === 'AskUserQuestion' || toolName === 'ask_user') {
    await handler.sendAskUserQuestion(provider, ref, approvalId, input)
  } else {
    await handler.sendPermissionRequest(provider, ref, approvalId, toolName, input, event.options)
  }
}

function toInputRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null) return value as Record<string, unknown>
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>
    } catch { /* not JSON */ }
  }
  return {}
}
