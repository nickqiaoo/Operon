import { chooseApprovalOption } from '../../approval-options.js'
import type { PermissionDecision } from '../../types.js'
import type { CodexApprovalChoices } from './approval-options.js'
import type { ToolRequestUserInputResponse } from './sdk/protocol/messages.js'

/**
 * The native decision for an answer to a command or file-change prompt: the one
 * behind the option the answer picks (see ./approval-options.ts). Every choice
 * set holds a `decline`, so a deny always has somewhere to go.
 */
export function nativeApprovalDecision<Decision>(
  choices: CodexApprovalChoices<Decision>,
  decision: PermissionDecision,
): Decision {
  const option = chooseApprovalOption(choices.options, decision)
  const native = option && choices.decisionOf.get(option.id)
  return native ?? choices.decisionOf.get('decline')!
}

/** The answers to an `item/tool/requestUserInput` question, from the card's `updatedInput`. */
export function createUserInputResponse(decision: PermissionDecision): ToolRequestUserInputResponse {
  return {
    answers:
      decision.type === 'deny'
        ? {}
        : Object.fromEntries(
            Object.entries(
              (decision.updatedInput as { answers?: Record<string, string> } | undefined)?.answers ?? {},
            ).map(([key, value]) => [key, { answers: [value] }]),
          ),
  }
}
