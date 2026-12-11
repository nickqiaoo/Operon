import type { ApprovalOption, PermissionDecision } from './types.js'

/**
 * The option a decision picks among those the agent offered.
 *
 * `optionId` wins when it names an option of the decision's own tone (an allow
 * id on a deny is ignored rather than run). Otherwise `deny` is the first
 * reject, `allow` the allow-once, and `allow-always` the allow that lasts
 * longest (an agent's own unscoped "always" counts above the session) —
 * falling back to an allow-once when the agent offers no such thing, so an old
 * caller's "always" never turns into nothing.
 */
export function chooseApprovalOption(
  options: readonly ApprovalOption[],
  decision: PermissionDecision,
): ApprovalOption | undefined {
  const tone = decision.type === 'deny' ? 'reject' : 'allow'
  if (decision.type !== 'allow-always' && decision.optionId) {
    const named = options.find((option) => option.id === decision.optionId)
    if (named?.tone === tone) return named
  }
  if (tone === 'reject') return options.find((option) => option.tone === 'reject')
  const allows = options.filter((option) => option.tone === 'allow')
  const once = allows.find((option) => option.scope === 'once') ?? allows[0]
  if (decision.type === 'allow-always') {
    let widest: ApprovalOption | undefined
    for (const option of allows) {
      if (option.scope === 'once') continue
      if (!widest || reach(option) > reach(widest)) widest = option
    }
    return widest ?? once
  }
  return once
}

const REACH = { once: 0, session: 1, project: 3, user: 4 } as const
function reach(option: ApprovalOption): number {
  return option.scope ? REACH[option.scope] : 2
}

/** True when the option lets the call run beyond this once. */
export function isLastingAllow(option: ApprovalOption | undefined): boolean {
  return option?.tone === 'allow' && option.scope !== 'once'
}
