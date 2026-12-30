import type { AccountRateLimitsReadResult } from './sdk/protocol/messages.js'

/** How long a guess may take before it is no longer worth showing. */
export const PROMPT_SUGGESTION_TIMEOUT_MS = 30_000

/** Labels the request as ours. Codex Desktop's own label is not ours to send. */
export const PROMPT_SUGGESTION_SOURCE = 'operon_prompt_suggestion'

/** Past this much of either plan window, what is left is kept for the user's own turns. */
const USAGE_CEILING_PERCENT = 80

const MAX_SUGGESTION_LENGTH = 200

export const PROMPT_SUGGESTION_PROMPT = `This is not a message from the user: do not continue the work and do not call any tool. Predict the next message the user will send in this conversation. It is offered as a suggestion in their input box, and they can edit or ignore it.

Pick the most natural next step after your last reply, such as: accepting or choosing what you offered, answering yes or no to your question, asking for the follow-up this work usually needs (tests, running it, fixing what you flagged, committing), or asking about a point you raised. Do not invent facts, preferences or requirements the user has not expressed.

Write it in the user's voice and language, as short as they usually write: one request, at most 15 words, no quotes and no explanation. Reply with that text only. Reply with exactly NONE only when the user has wrapped up, or when every plausible next message depends on information only they have.`

/** The suggestion in the model's answer, or null when it offered none. */
export function parsePromptSuggestion(text: string | null): string | null {
  const suggestion = text
    ?.trim()
    .replace(/^(["'“「])(.*)["'”」]$/s, '$2')
    .trim()
  if (!suggestion || /^none\.?$/i.test(suggestion)) return null
  // Not a message the user would type: the model answered instead of predicting.
  if (suggestion.length > MAX_SUGGESTION_LENGTH || suggestion.includes('\n')) return null
  return suggestion
}

/** Whether a plan window is too far used to spend on guesses. Unknown limits (an API key) are not. */
export function isNearUsageLimit(limits: AccountRateLimitsReadResult | null): boolean {
  const plan = limits?.rateLimits
  return [plan?.primary, plan?.secondary].some((window) => (window?.usedPercent ?? 0) >= USAGE_CEILING_PERCENT)
}
