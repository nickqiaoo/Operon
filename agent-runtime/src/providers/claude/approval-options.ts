import type { ApprovalOption } from '../../types.js'

/**
 * What Claude Code (and Qoder, which speaks the same protocol) offers on a tool
 * approval: allow once, its "don't ask again" — the `suggestions` the CLI hands
 * `canUseTool`, applied as `updatedPermissions` — and reject.
 *
 * The CLI decides the rule and where it goes: a Bash prompt typically suggests
 * `Bash(npm test *)` in `localSettings` (this project, for good), an edit prompt
 * `setMode acceptEdits` for the session. No suggestions means the CLI has no
 * "don't ask again" for this call, and then neither do we.
 */

/** The shape both SDKs give a suggestion, kept structural so either one's type fits. */
type Destination = 'userSettings' | 'projectSettings' | 'localSettings' | 'session' | 'cliArg'
export type ClaudePermissionUpdate =
  | {
      type: 'addRules' | 'replaceRules' | 'removeRules'
      rules: { toolName: string; ruleContent?: string }[]
      destination: Destination
    }
  | { type: 'setMode'; mode: string; destination: Destination }
  | { type: 'addDirectories' | 'removeDirectories'; directories: string[]; destination: Destination }

export const CLAUDE_ALLOW_ONCE = 'allow-once'
export const CLAUDE_DONT_ASK_AGAIN = 'dont-ask-again'
export const CLAUDE_REJECT = 'reject'

const SCOPE_OF: Record<Destination, NonNullable<ApprovalOption['scope']>> = {
  session: 'session',
  cliArg: 'session',
  localSettings: 'project',
  projectSettings: 'project',
  userSettings: 'user',
}
const SCOPE_RANK = { once: 0, session: 1, project: 2, user: 3 } as const

function settingsFile(destination: Destination, configDir: string): string | undefined {
  switch (destination) {
    case 'localSettings':
      return `${configDir}/settings.local.json`
    case 'projectSettings':
      return `${configDir}/settings.json`
    case 'userSettings':
      return `~/${configDir}/settings.json`
    default:
      return undefined
  }
}

function describe(update: ClaudePermissionUpdate): string[] {
  switch (update.type) {
    case 'addRules':
    case 'replaceRules':
      return update.rules.map((rule) => (rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName))
    case 'setMode':
      return [`${update.mode} mode`]
    case 'addDirectories':
      return update.directories
    default:
      return []
  }
}

/** `configDir` is where the agent keeps its settings: `.claude`, or `.qoder` for Qoder. */
export function claudeApprovalOptions(
  suggestions: readonly ClaudePermissionUpdate[] | undefined,
  configDir: string,
): ApprovalOption[] {
  const options: ApprovalOption[] = [{ id: CLAUDE_ALLOW_ONCE, tone: 'allow', scope: 'once' }]
  if (suggestions && suggestions.length > 0) {
    let scope: NonNullable<ApprovalOption['scope']> = 'session'
    for (const update of suggestions) {
      const next = SCOPE_OF[update.destination]
      if (SCOPE_RANK[next] > SCOPE_RANK[scope]) scope = next
    }
    const rules = suggestions.flatMap(describe)
    const files = [...new Set(suggestions.map((update) => settingsFile(update.destination, configDir)).filter(Boolean))]
    options.push({
      id: CLAUDE_DONT_ASK_AGAIN,
      tone: 'allow',
      scope,
      ...(rules.length > 0 ? { rule: rules.join(', ') } : {}),
      ...(files.length > 0 ? { savedTo: files.join(', ') } : {}),
    })
  }
  options.push({ id: CLAUDE_REJECT, tone: 'reject' })
  return options
}
