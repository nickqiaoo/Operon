/**
 * One entry of a Claude Code session's task list — a command that ran for more
 * than a few seconds, a sub-agent, a workflow, a monitor — carried per chat on
 * the chat status stream (`GET /api/ai/chat/status`). Mirrors the runtime's
 * `RuntimeBackgroundTask`. A background `Agent`'s card finds its entry by
 * `toolUseId`, the spawning tool call.
 */
export interface BackgroundTaskSummary {
  taskId: string
  /** The tool call that started it, when one did. */
  toolUseId?: string
  /** Claude Code's task kind: `local_bash`, `local_agent`, `local_workflow`, `monitor`, `mcp_task`… */
  taskType: string
  /** Running apart from the turn (launched in the background, or moved there). */
  backgrounded: boolean
  description: string
  /** The command line, for tasks a shell command started. */
  command?: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  /** Tool calls made so far. */
  toolUses?: number
  lastToolName?: string
  /** A one-line progress summary while running; the final report once finished. */
  summary?: string
  startedAt: number
  endedAt?: number
}

/**
 * One tool call a sub-agent made, read back from its transcript
 * (`GET /api/ai/chat/:chatId/subagent/:toolUseId`). Shaped like a tool part so a
 * sub-agent card renders it the same way as a step streamed in a chat turn.
 */
export interface SubagentStep {
  toolCallId: string
  toolName: string
  input: Record<string, unknown>
  state: 'input-available' | 'output-available' | 'output-error'
  output?: unknown
  errorText?: string
}

export interface SubagentTranscript {
  steps: SubagentStep[]
  /** The sub-agent has written its final report. */
  finished: boolean
}

/**
 * A transcript as sent to a reader that has part of it. A card reads again on
 * every step the sub-agent takes, so it names (`?after=`) the last step up to
 * which nothing can change any more and is sent only what follows.
 */
export interface SubagentTranscriptUpdate extends SubagentTranscript {
  /** Set when `steps` starts after this one. Without it `steps` is all of them. */
  after?: string
}

/** The steps after `after`; all of them when it is not one of these. */
export function transcriptAfter(transcript: SubagentTranscript, after: string | undefined): SubagentTranscriptUpdate {
  const index = after ? transcript.steps.findIndex((step) => step.toolCallId === after) : -1
  return index === -1 ? transcript : { ...transcript, steps: transcript.steps.slice(index + 1), after }
}

/** The call to ask for the steps after: the last one before the first still running. */
export function lastSettledStep(steps: readonly SubagentStep[]): string | undefined {
  const running = steps.findIndex((step) => step.state === 'input-available')
  return steps[(running === -1 ? steps.length : running) - 1]?.toolCallId
}

/** Puts an update onto the steps it was asked for with. */
export function withTranscriptUpdate(
  known: readonly SubagentStep[],
  { steps, finished, after }: SubagentTranscriptUpdate,
): SubagentTranscript {
  if (after === undefined) return { steps, finished }
  const kept = known.findIndex((step) => step.toolCallId === after) + 1
  return { steps: [...known.slice(0, kept), ...steps], finished }
}
