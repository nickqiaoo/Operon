/**
 * Each agent's auto-approval tier: it runs what looks safe and asks about the
 * rest. Work the user hands off runs in it by default. Someone can answer, but
 * nobody is watching turn by turn, and an agent's own default asks about nearly
 * everything. Agents without such a tier get the mode that asks, except Cursor,
 * which has none. Ids are the agent's own (its `modes` list).
 */
export const AUTO_APPROVAL_MODE: Readonly<Record<string, string>> = {
  // A model judges each action.
  custom: 'auto',
  // Claude decides per action. Not every model supports it.
  'claude-code': 'auto',
  // "Only ask for detected risky operations".
  codex: 'approveForMe',
  kimi: 'auto',
  grok: 'auto',
  qoder: 'auto',
  antigravity: 'auto',
  // No auto tier: ask, answered on the card.
  opencode: 'build',
  copilot: 'interactive',
  cursor: 'agent',
}

/**
 * The permission mode dispatched work runs in: the one asked for, else the
 * agent's auto-approval tier. The form shows it and the server falls back to
 * it, so both decide here. `modes` is empty while the agent's list is unknown.
 */
export function dispatchMode(
  providerId: string,
  modes: readonly { id: string }[],
  options: { wanted?: string; supportsAutoMode?: boolean } = {},
): string | undefined {
  const { wanted, supportsAutoMode } = options
  const offered = (id: string | undefined) =>
    id != null &&
    (modes.length === 0 || modes.some((mode) => mode.id === id)) &&
    !(id === 'auto' && supportsAutoMode === false)
  if (offered(wanted)) return wanted
  const auto = AUTO_APPROVAL_MODE[providerId]
  // Every agent lists the mode that asks first.
  return offered(auto) ? auto : modes[0]?.id
}

/** The modes that run everything without asking, whichever agent they belong to. */
const UNASKED_MODES: ReadonlySet<string> = new Set(['yolo', 'bypassPermissions', 'fullAccess', 'autopilot', 'bypass'])

/**
 * Whether a conversation about someone else's pull request may run in a mode.
 * What it reads was written by strangers and can try to talk the agent into
 * running something, so each risky step has to be judged by someone or something.
 */
export function reviewModeAllowed(providerId: string, modeId: string): boolean {
  // Cursor asks about nothing outside its read-only modes.
  return providerId === 'cursor' ? modeId === 'ask' || modeId === 'plan' : !UNASKED_MODES.has(modeId)
}

/** The mode a review turn runs in: the one picked if it is allowed, else the agent's auto-approval tier. */
export function reviewMode(providerId: string, modeId?: string): string | undefined {
  if (modeId && reviewModeAllowed(providerId, modeId)) return modeId
  return providerId === 'cursor' ? 'ask' : AUTO_APPROVAL_MODE[providerId]
}
