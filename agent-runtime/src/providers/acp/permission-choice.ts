import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { ApprovalOption, PermissionDecision } from '../../types.js'

/**
 * `session/request_permission` used as a multiple-choice question.
 *
 * The protocol gives each option a `kind` (allow/reject × once/always), which is
 * all an approval prompt can render: Allow, Always allow, Deny. That covers the
 * usual request, where each kind appears at most once. But nothing stops an agent
 * from offering several options of the same kind — Antigravity asks the user
 * questions this way, one `allow_once` per answer — and then Allow/Deny cannot
 * say *which* one the user meant. Collapsing it to the first `allow_once` quietly
 * picked an answer on the user's behalf.
 *
 * So the rule is structural, not per agent: when two options share a kind, the
 * request is shown as a question listing every option by name, and the answer
 * maps back to that option's id.
 */

/** The tool the UI renders as a questionnaire (shared with Claude Code / Codex). */
export const CHOICE_TOOL_NAME = 'AskUserQuestion'
/** Key of the one question we ask, in the answers the UI sends back. */
export const CHOICE_QUESTION_ID = 'choice'

/** True when Allow/Deny cannot express every option (some kind appears twice). */
export function isChoiceRequest(options: readonly acp.PermissionOption[]): boolean {
  const seen = new Set<string>()
  for (const option of options) {
    if (seen.has(option.kind)) return true
    seen.add(option.kind)
  }
  return false
}

/** The questionnaire input for a choice request. */
export function choiceQuestionInput(
  toolCall: Pick<acp.ToolCallUpdate, 'title' | 'kind'>,
  options: readonly acp.PermissionOption[],
): Record<string, unknown> {
  const question = toolCall.title?.trim() || 'Choose an option'
  return {
    questions: [
      {
        id: CHOICE_QUESTION_ID,
        question,
        header: question,
        options: options.map((option) => ({ label: option.name })),
        multiSelect: false,
        // The agent only accepts one of its own options.
        allowOther: false,
      },
    ],
  }
}

/** The answer label the UI sent for a choice request, if any. */
export function choiceAnswer(decision: PermissionDecision): string | undefined {
  if (decision.type === 'deny') return undefined
  const answers = decision.updatedInput?.answers
  if (!answers || typeof answers !== 'object') return undefined
  const value = (answers as Record<string, unknown>)[CHOICE_QUESTION_ID]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * The optionId for a choice request's decision. An answer picks the option of
 * that name; Cancel (or an answer that names nothing) picks a reject option when
 * the agent offered one, and otherwise cancels.
 */
export function selectChoiceOption(
  options: readonly acp.PermissionOption[],
  decision: PermissionDecision,
): string | undefined {
  const answer = choiceAnswer(decision)
  const picked = answer ? options.find((option) => option.name.trim() === answer) : undefined
  if (picked) return picked.optionId
  return (
    options.find((option) => option.kind === 'reject_once')?.optionId ??
    options.find((option) => option.kind === 'reject_always')?.optionId
  )
}

/**
 * The agent's own options, as the approval card shows them. Only a request that
 * is not a choice (see `isChoiceRequest`) gets here, so each kind appears once.
 * The protocol says an `allow_always` is remembered but not for how long or
 * where, so it carries the agent's name for it and no scope.
 */
export function acpApprovalOptions(options: readonly acp.PermissionOption[]): ApprovalOption[] {
  return options.map((option): ApprovalOption => {
    switch (option.kind) {
      case 'allow_once':
        return { id: option.optionId, tone: 'allow', scope: 'once', label: option.name }
      case 'allow_always':
        return { id: option.optionId, tone: 'allow', label: option.name }
      default:
        return { id: option.optionId, tone: 'reject', label: option.name }
    }
  })
}
