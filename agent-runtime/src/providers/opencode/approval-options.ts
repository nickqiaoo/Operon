import { chooseApprovalOption } from '../../approval-options.js'
import type { ApprovalOption, PermissionDecision } from '../../types.js'

/**
 * What OpenCode offers on a permission prompt: once, always and reject.
 *
 * "Always" saves the request's `always` patterns (`save` on the wire) as
 * project permissions — OpenCode keeps them per project, across sessions, in
 * its own store (`permission.saved`). A shell prompt for `npm test .` saves
 * `npm test *`; an edit prompt saves `*`, every edit in the project. No
 * patterns means there is nothing to save, so no "always".
 */
export const OPENCODE_ONCE = 'once'
export const OPENCODE_ALWAYS = 'always'
export const OPENCODE_REJECT = 'reject'

export function opencodeApprovalOptions(request: { permission: string; always?: readonly string[] }): ApprovalOption[] {
  const always = request.always ?? []
  return [
    { id: OPENCODE_ONCE, tone: 'allow', scope: 'once' },
    ...(always.length > 0
      ? [
          {
            id: OPENCODE_ALWAYS,
            tone: 'allow',
            scope: 'project',
            rule: `${request.permission}: ${always.join(', ')}`,
          } satisfies ApprovalOption,
        ]
      : []),
    { id: OPENCODE_REJECT, tone: 'reject' },
  ]
}

/** OpenCode's reply for an answer: the option it picks, by id. */
export function opencodeReply(
  options: readonly ApprovalOption[],
  decision: PermissionDecision,
): 'once' | 'always' | 'reject' {
  const option = chooseApprovalOption(options, decision)
  if (!option || option.tone === 'reject') return 'reject'
  return option.id === OPENCODE_ALWAYS ? 'always' : 'once'
}
