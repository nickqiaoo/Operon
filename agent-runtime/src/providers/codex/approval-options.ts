import type { ApprovalOption } from '../../types.js'
import type { CommandExecutionApprovalDecision, FileChangeApprovalDecision } from './sdk/protocol/messages.js'
import type { CommandApprovalRequestParams, FileChangeApprovalRequestParams } from './sdk/types/index.js'

/**
 * What Codex offers on an approval, and the native decision behind each option.
 *
 * A command prompt lists its answers in `availableDecisions` (seen on 0.177: a
 * sandboxed `curl` offered accept, an execpolicy amendment `["curl","-sI"]` and
 * cancel — no acceptForSession). Older servers leave it out; then the classic
 * set applies. A file-change prompt has no such list: accept, acceptForSession
 * and decline are always valid there.
 *
 * Reject is always `decline` — the agent is told no and carries on — even when
 * the list only names `cancel`, which would end the turn: Codex takes `decline`
 * on those prompts too, and that is the reject people expect from the card.
 */
export interface CodexApprovalChoices<Decision> {
  options: ApprovalOption[]
  decisionOf: Map<string, Decision>
}

/** Codex keeps the rules an execpolicy amendment adds here. */
const EXECPOLICY_RULES_FILE = '~/.codex/rules/default.rules'
const REJECT: ApprovalOption = { id: 'decline', tone: 'reject' }

/** The command as the user typed it, without the `/bin/zsh -lc '…'` Codex wraps it in. */
function displayedCommand(params: CommandApprovalRequestParams): string {
  const actions = params.commandActions ?? []
  if (actions.length === 1 && actions[0].command) return actions[0].command
  return params.command
}

export function codexCommandApproval(
  params: CommandApprovalRequestParams,
): CodexApprovalChoices<CommandExecutionApprovalDecision> {
  const amendment = params.proposedExecpolicyAmendment
  const offered: CommandExecutionApprovalDecision[] = params.availableDecisions ?? [
    'accept',
    'acceptForSession',
    ...(amendment?.length ? [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } }] : []),
    'decline',
  ]
  const options: ApprovalOption[] = []
  const decisionOf = new Map<string, CommandExecutionApprovalDecision>()
  const add = (option: ApprovalOption, decision: CommandExecutionApprovalDecision) => {
    if (decisionOf.has(option.id)) return
    options.push(option)
    decisionOf.set(option.id, decision)
  }
  for (const decision of offered) {
    if (decision === 'accept') {
      add({ id: 'accept', tone: 'allow', scope: 'once' }, decision)
    } else if (decision === 'acceptForSession') {
      add({ id: 'acceptForSession', tone: 'allow', scope: 'session', rule: displayedCommand(params) }, decision)
    } else if (typeof decision === 'object' && 'acceptWithExecpolicyAmendment' in decision) {
      const prefix = decision.acceptWithExecpolicyAmendment.execpolicy_amendment
      add(
        {
          id: 'execpolicy',
          tone: 'allow',
          scope: 'user',
          rule: `${prefix.join(' ')} *`,
          savedTo: EXECPOLICY_RULES_FILE,
        },
        decision,
      )
    } else if (typeof decision === 'object' && 'applyNetworkPolicyAmendment' in decision) {
      const { host, action } = decision.applyNetworkPolicyAmendment.network_policy_amendment
      add(
        { id: `network:${action}:${host}`, tone: action === 'deny' ? 'reject' : 'allow', rule: `${action} ${host}` },
        decision,
      )
    }
  }
  add(REJECT, 'decline')
  return { options, decisionOf }
}

export function codexFileChangeApproval(
  params: FileChangeApprovalRequestParams,
): CodexApprovalChoices<FileChangeApprovalDecision> {
  const options: ApprovalOption[] = [
    { id: 'accept', tone: 'allow', scope: 'once' },
    {
      id: 'acceptForSession',
      tone: 'allow',
      scope: 'session',
      ...(params.grantRoot ? { rule: params.grantRoot } : {}),
    },
    REJECT,
  ]
  const decisionOf = new Map<string, FileChangeApprovalDecision>([
    ['accept', 'accept'],
    ['acceptForSession', 'acceptForSession'],
    ['decline', 'decline'],
  ])
  return { options, decisionOf }
}
