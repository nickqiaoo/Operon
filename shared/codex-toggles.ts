/**
 * Codex switches Operon owns (Settings → Codex). Off means Operon does nothing
 * of its own: no extra request, nothing passed to Codex.
 */
export interface CodexToggles {
  /** Predict the next prompt after each turn, with an extra request on the user's Codex usage. */
  promptSuggestions: boolean
}

/** Until the user changes a switch. Off: predictions spend the user's usage. */
export const DEFAULT_CODEX_TOGGLES: CodexToggles = {
  promptSuggestions: false,
}
