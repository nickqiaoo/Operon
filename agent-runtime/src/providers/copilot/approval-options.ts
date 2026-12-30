import type { PermissionRequest, PermissionRequestResult } from '@github/copilot-sdk'
import { chooseApprovalOption } from '../../approval-options.js'
import type { ApprovalOption, PermissionDecision } from '../../types.js'

/**
 * What Copilot offers on a permission prompt, and the result behind each option.
 *
 * "For the rest of the session" only works when the answer says what to
 * remember: `approve-for-session` carries an `approval` shaped to the request
 * (the command identifiers, the MCP tool…) or, for a URL, its `domain`. Shell and
 * write prompts say whether they may offer it at all (`canOfferSessionApproval`;
 * `npm test .` did not, a file write did). A URL can also be allowed for good.
 */
export interface CopilotApprovalChoices {
  options: ApprovalOption[]
  resultOf: Map<string, PermissionRequestResult>
}

const ONCE = 'approve-once'
const SESSION = 'approve-for-session'
const PERMANENTLY = 'approve-permanently'
const REJECT = 'reject'

type SessionResult = Extract<PermissionRequestResult, { kind: 'approve-for-session' }>

/** The session approval for a request, and what it covers; undefined when it has none. */
function sessionApproval(request: PermissionRequest): { result: SessionResult; rule: string } | undefined {
  switch (request.kind) {
    case 'shell': {
      if (!request.canOfferSessionApproval) return undefined
      const commandIdentifiers = request.commands.map((command) => command.identifier)
      return {
        result: { kind: SESSION, approval: { kind: 'commands', commandIdentifiers } },
        rule: commandIdentifiers.join(', '),
      }
    }
    case 'write':
      if (!request.canOfferSessionApproval) return undefined
      return { result: { kind: SESSION, approval: { kind: 'write' } }, rule: 'all file writes' }
    case 'read':
      return { result: { kind: SESSION, approval: { kind: 'read' } }, rule: 'all file reads' }
    case 'mcp':
      return {
        result: {
          kind: SESSION,
          approval: { kind: 'mcp', serverName: request.serverName, toolName: request.toolName },
        },
        rule: `${request.serverName} · ${request.toolName}`,
      }
    case 'memory':
      return { result: { kind: SESSION, approval: { kind: 'memory' } }, rule: 'memory writes' }
    case 'custom-tool':
      return {
        result: { kind: SESSION, approval: { kind: 'custom-tool', toolName: request.toolName } },
        rule: request.toolName,
      }
    case 'url': {
      const domain = originOf(request.url)
      return domain ? { result: { kind: SESSION, domain }, rule: domain } : undefined
    }
    default:
      return undefined
  }
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

export function copilotApprovalChoices(request: PermissionRequest): CopilotApprovalChoices {
  const options: ApprovalOption[] = [{ id: ONCE, tone: 'allow', scope: 'once' }]
  const resultOf = new Map<string, PermissionRequestResult>([[ONCE, { kind: ONCE }]])
  const session = sessionApproval(request)
  if (session) {
    options.push({ id: SESSION, tone: 'allow', scope: 'session', rule: session.rule })
    resultOf.set(SESSION, session.result)
  }
  const domain = request.kind === 'url' ? originOf(request.url) : undefined
  if (domain) {
    options.push({ id: PERMANENTLY, tone: 'allow', scope: 'user', rule: domain })
    resultOf.set(PERMANENTLY, { kind: PERMANENTLY, domain })
  }
  options.push({ id: REJECT, tone: 'reject' })
  return { options, resultOf }
}

/** Copilot's result for an answer; a reject carries the person's reason as feedback. */
export function copilotPermissionResult(
  choices: CopilotApprovalChoices,
  decision: PermissionDecision,
): PermissionRequestResult {
  const option = chooseApprovalOption(choices.options, decision)
  if (!option || option.tone === 'reject') {
    return { kind: REJECT, feedback: (decision.type === 'deny' && decision.reason) || 'User rejected this action.' }
  }
  return choices.resultOf.get(option.id) ?? { kind: ONCE }
}
