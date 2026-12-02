/**
 * Claude Code switches Operon owns (Settings → Claude Code). On injects the
 * environment variable that forces the feature on in every Claude session, over
 * whatever the user's, project's or policy settings files say. Off injects
 * nothing, leaving the feature to Claude Code's own settings.
 */
export interface ClaudeToggles {
  /** Predict the next prompt after each turn. Also keeps it on near the usage limit. */
  promptSuggestions: boolean
  /** Claude Code's auto memory. */
  autoMemory: boolean
}

/** Until the user changes a switch. */
export const DEFAULT_CLAUDE_TOGGLES: ClaudeToggles = {
  promptSuggestions: true,
  autoMemory: true,
}
