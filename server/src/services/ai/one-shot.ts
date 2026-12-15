import { randomUUID } from 'node:crypto'
import { getSessionManager } from './state.js'
import { runAgentTurn } from './agent-turn.js'
import { extractAssistantText } from './message-utils.js'

export interface OneShotPromptOptions {
  prompt: string
  /** Working directory for the throwaway session (the repo being summarized). */
  cwd: string
  providerId: string
  modelId?: string
  signal?: AbortSignal
  /**
   * Continue this provider session instead of starting empty, with no tools
   * and nobody to ask: the prompt is answered from the conversation alone.
   */
  resume?: string
}

/**
 * Run a single prompt through a throwaway session and return the assistant's
 * text. Used by the small "ask the model to write this one string" helpers
 * (commit message, PR summary) — they share the chat turn core so provider
 * setup, tool gating and message assembly stay in one place.
 *
 * Callers are expected to forbid tool calls in the prompt itself; the assembled
 * message is then a single text block.
 */
export async function runOneShotPrompt(options: OneShotPromptOptions): Promise<string> {
  const manager = getSessionManager()
  const session = await manager.createStandaloneSession(options.providerId, {
    cwd: options.cwd,
    model: options.modelId,
    ...(options.resume && { resume: options.resume, coordinationOnly: true, interactive: false, mcpServers: {} }),
    ...(options.providerId === 'custom' ? { operon: { standingPrompts: false as const } } : {}),
  })

  try {
    const { message } = await runAgentTurn(session, {
      requestId: randomUUID(),
      input: options.prompt,
      signal: options.signal ?? new AbortController().signal,
      assistantMessageId: randomUUID(),
      originalMessages: [],
    }).done
    return extractAssistantText(message)
  } finally {
    await session.close().catch(() => {})
  }
}
