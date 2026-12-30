import { randomUUID } from 'node:crypto'
import type * as acp from '@agentclientprotocol/sdk/unstable'
import { buildStreamMessageMetadata } from '../../stream-message-metadata.js'
import type { RuntimeStreamPart, RuntimeTextStreamPart } from '../../types.js'
import { UNMEASURED_STEP_PERFORMANCE } from '../../stream-utils.js'
import { addUsage } from '../../utils/add-usage.js'
import {
  CHOICE_QUESTION_ID,
  CHOICE_TOOL_NAME,
  acpApprovalOptions,
  choiceQuestionInput,
  isChoiceRequest,
} from './permission-choice.js'

type FinishReason = Extract<RuntimeTextStreamPart, { type: 'finish-step' }>['finishReason']
type RuntimeUsage = Extract<RuntimeTextStreamPart, { type: 'finish-step' }>['usage']
type RuntimeToolCall = Extract<RuntimeTextStreamPart, { type: 'tool-call' }>
type TextEndMetadata = NonNullable<Extract<RuntimeTextStreamPart, { type: 'text-end' }>['providerMetadata']>

const SUPERSEDED_METADATA: TextEndMetadata = { runtime: { superseded: true } }

type SessionUpdate = acp.SessionNotification['update']
type StopReason = acp.PromptResponse['stopReason']

/** providerMetadata must be plain JSON. */
interface JsonSchemaObject {
  [key: string]: JsonSchemaValue | undefined
}
type JsonSchemaValue = string | number | boolean | null | JsonSchemaObject | JsonSchemaValue[]

interface ToolState {
  toolName: string
  input: string
  inputStarted: boolean
  /** A non-empty input delta has been emitted, so we never send `{}` first. */
  deltaSent: boolean
  inputClosed: boolean
  callEmitted: boolean
  resultEmitted: boolean
  /** Kept off the stream for now: a form elicitation is expected to take its place. */
  held: boolean
}

function zeroUsage(): RuntimeUsage {
  return {
    inputTokens: 0,
    inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    outputTokens: 0,
    outputTokenDetails: { textTokens: 0, reasoningTokens: 0 },
    totalTokens: 0,
    raw: undefined,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toJsonString(value: unknown): string {
  try {
    return JSON.stringify(value ?? {})
  } catch {
    return '{}'
  }
}

/** Extract displayable text from a single ACP content block. */
function blockToText(block: acp.ContentBlock | undefined): string {
  if (!block) return ''
  switch (block.type) {
    case 'text':
      return block.text
    case 'image':
      return '[image]'
    case 'audio':
      return '[audio]'
    case 'resource_link':
      return block.uri
    case 'resource':
      return ''
    default:
      return ''
  }
}

/** Keys a relayed failure hides its message under. `Error` is grok's; the rest are convention. */
const RAW_ERROR_KEYS = ['Error', 'error', 'message'] as const

/**
 * The message a failed tool call actually carries, when `content` does not carry it.
 *
 * `content` is the documented place and stays first. But a provider relaying an MCP tool sends
 * the failure through `rawOutput` and leaves `content` empty — grok's node_repl does exactly
 * that, putting the whole thing, stack and all, under `output.Error`. Falling straight through
 * to "Tool execution failed" there drops the only copy of the error on the floor.
 */
function rawOutputToErrorText(rawOutput: unknown): string {
  if (!isRecord(rawOutput)) return ''
  const output = rawOutput.output
  if (typeof output === 'string' && output.trim() !== '') return output
  for (const candidate of [output, rawOutput]) {
    if (!isRecord(candidate)) continue
    for (const key of RAW_ERROR_KEYS) {
      const value = candidate[key]
      if (typeof value === 'string' && value.trim() !== '') return value
    }
  }
  return ''
}

/** Keys a relayed success hides its payload under. `OkayOutput` is grok's; the rest are convention. */
const RAW_OUTPUT_KEYS = ['OkayOutput', 'Ok', 'output', 'result', 'text'] as const

/**
 * The text a completed tool call actually carries, when `content` does not carry it.
 *
 * The success-path mirror of `rawOutputToErrorText`. grok relays a completed MCP call with
 * empty `content` and the real payload under `rawOutput.output.OkayOutput`, which left the
 * UI rendering a bare `{"output": ""}` envelope with the actual result buried inside `raw`.
 */
function rawOutputToText(rawOutput: unknown): string {
  if (!isRecord(rawOutput)) return ''
  const output = rawOutput.output
  if (typeof output === 'string' && output.trim() !== '') return output
  for (const candidate of [output, rawOutput]) {
    if (!isRecord(candidate)) continue
    for (const key of RAW_OUTPUT_KEYS) {
      const value = candidate[key]
      if (typeof value === 'string' && value.trim() !== '') return value
    }
  }
  return ''
}

/** Flatten ACP tool-call content items into a text summary. */
function toolContentToText(content: acp.ToolCallContent[] | null | undefined): string {
  if (!content || content.length === 0) return ''
  const parts: string[] = []
  for (const item of content) {
    if (!isRecord(item)) continue
    if (item.type === 'content' && isRecord(item.content)) {
      parts.push(blockToText(item.content as acp.ContentBlock))
    } else if (item.type === 'diff') {
      parts.push(toJsonString(item))
    } else {
      parts.push(toJsonString(item))
    }
  }
  return parts.filter(Boolean).join('\n')
}

/**
 * ACP `PromptResponse.usage` → the AI-SDK usage shape.
 *
 * The protocol says only "total input tokens", and agents read that two ways:
 * some count cache reads inside `inputTokens`, others (Antigravity) report the
 * uncached remainder and the cache beside it. Likewise for whether
 * `outputTokens` already includes `thoughtTokens`. `totalTokens` settles both:
 * whichever reading adds up to it is the one the agent meant. AI SDK wants
 * `inputTokens` to include the cache and `outputTokens` the reasoning.
 */
export function acpUsageToRuntime(usage: NonNullable<acp.PromptResponse['usage']>): RuntimeUsage {
  const cacheRead = usage.cachedReadTokens ?? 0
  const cacheWrite = usage.cachedWriteTokens ?? 0
  const thought = usage.thoughtTokens ?? 0
  const cache = cacheRead + cacheWrite
  const total = usage.totalTokens
  const inputExcludesCache =
    cache > 0 &&
    (usage.inputTokens + cache + usage.outputTokens === total ||
      usage.inputTokens + cache + usage.outputTokens + thought === total)
  const outputExcludesThought =
    thought > 0 && usage.inputTokens + (inputExcludesCache ? cache : 0) + usage.outputTokens + thought === total
  const inputTokens = inputExcludesCache ? usage.inputTokens + cache : usage.inputTokens
  const outputTokens = outputExcludesThought ? usage.outputTokens + thought : usage.outputTokens
  return {
    inputTokens,
    outputTokens,
    totalTokens: total,
    inputTokenDetails: {
      noCacheTokens: cache > 0 ? Math.max(0, inputTokens - cache) : undefined,
      cacheReadTokens: usage.cachedReadTokens ?? undefined,
      cacheWriteTokens: usage.cachedWriteTokens ?? undefined,
    },
    outputTokenDetails: {
      textTokens: usage.thoughtTokens != null ? Math.max(0, outputTokens - thought) : undefined,
      reasoningTokens: usage.thoughtTokens ?? undefined,
    },
  }
}

/**
 * Maps a single ACP session's `session/update` notifications and permission
 * requests into the AI-SDK `RuntimeStreamPart` shapes the UI already renders,
 * mirroring the output contract of the other runtime providers.
 */
export class AcpEventMapper {
  private stepStarted = false
  private textId = randomUUID()
  private textStarted = false
  private reasoningId = randomUUID()
  private reasoningStarted = false
  private activeMessageId: string | undefined
  private activeMessageSettled = false
  private stripNextTextPrefix = false
  private readonly toolStates = new Map<string, ToolState>()
  private currentModeId: string | undefined
  private latestUsage: RuntimeUsage = zeroUsage()
  private hasRecordedUsage = false
  /** Live context size from the last `session/update` that carried one. */
  private latestContextTokens: number | undefined
  /** Cumulative session cost from the last `usage_update` that carried one. */
  private latestCost: acp.Cost | undefined

  constructor(
    private readonly sessionId: string,
    private readonly modelId: string,
    private readonly initialWarnings: string[],
    private readonly parseUsage?: (meta: Record<string, unknown> | undefined) => RuntimeUsage | undefined,
    private readonly parseContextTokens?: (meta: Record<string, unknown> | undefined) => number | undefined,
    /** The current model's advertised context window, when the agent reports one. */
    private contextWindow?: number,
    /** Mark unfinished text/reasoning superseded when a new messageId arrives before settlement. */
    private readonly supersedeUnsettledMessage = false,
    /** Title of the agent's own question tool, whose calls come back as a form elicitation. */
    private readonly questionToolTitle?: string,
  ) {}

  getCurrentModeId(): string | undefined {
    return this.currentModeId
  }

  private buildProviderMetadata(): Extract<RuntimeTextStreamPart, { type: 'finish-step' }>['providerMetadata'] {
    const acpMeta: JsonSchemaObject = { sessionId: this.sessionId }
    if (this.currentModeId) acpMeta.modeId = this.currentModeId
    // Context occupancy — deliberately the live gauge, never the turn's usage.
    // See `parseContextTokens` in ./types.ts for why inputTokens is unusable here.
    if (this.latestContextTokens != null && this.latestContextTokens >= 0) {
      const contextUsage: Record<string, number> = { promptTokens: this.latestContextTokens }
      if (this.contextWindow != null && this.contextWindow > 0) {
        contextUsage.contextWindow = this.contextWindow
        contextUsage.percentUsed = this.latestContextTokens / this.contextWindow
      }
      acpMeta.contextUsage = contextUsage
    }
    if (this.latestCost) {
      acpMeta.cost = { amount: this.latestCost.amount, currency: this.latestCost.currency }
    }
    return { acp: acpMeta }
  }

  private emitMessageMetadata(parts: RuntimeStreamPart[]): void {
    const metadata: Record<string, unknown> = {
      ...buildStreamMessageMetadata({ providerMetadata: this.buildProviderMetadata(), usage: this.latestUsage }),
      sessionId: this.sessionId,
      ...(this.currentModeId ? { modeId: this.currentModeId } : {}),
    }
    parts.push({ type: 'message-metadata', metadata })
  }

  private closeOpenContent(parts: RuntimeStreamPart[], providerMetadata?: TextEndMetadata): void {
    if (this.textStarted) {
      parts.push({
        type: 'text-end',
        id: this.textId,
        ...(providerMetadata ? { providerMetadata } : {}),
      })
      this.textStarted = false
      this.textId = randomUUID()
    }
    if (this.reasoningStarted) {
      parts.push({
        type: 'reasoning-end',
        id: this.reasoningId,
        ...(providerMetadata ? { providerMetadata } : {}),
      })
      this.reasoningStarted = false
      this.reasoningId = randomUUID()
    }
    this.activeMessageId = undefined
    this.activeMessageSettled = false
    if (!providerMetadata) this.stripNextTextPrefix = false
  }

  private handleMessageId(parts: RuntimeStreamPart[], messageId: string | null | undefined): void {
    if (!this.supersedeUnsettledMessage || !messageId) return
    if (this.activeMessageId === messageId) return
    if (this.activeMessageId !== undefined) {
      if (!this.activeMessageSettled && (this.textStarted || this.reasoningStarted)) {
        const hadOpenText = this.textStarted
        this.closeOpenContent(parts, SUPERSEDED_METADATA)
        if (hadOpenText) this.stripNextTextPrefix = true
      } else {
        this.closeOpenContent(parts)
      }
    }
    this.activeMessageId = messageId
    this.activeMessageSettled = false
  }

  startStep(): RuntimeStreamPart[] {
    if (this.stepStarted) return []
    this.stepStarted = true
    return [
      {
        type: 'start-step',
        request: {},
        warnings: this.initialWarnings.map((message) => ({ type: 'other' as const, message })),
      },
    ]
  }

  private appendText(parts: RuntimeStreamPart[], text: string): void {
    if (!text) return
    if (!this.textStarted) {
      parts.push({ type: 'text-start', id: this.textId })
      this.textStarted = true
    }
    parts.push({ type: 'text-delta', id: this.textId, text })
  }

  private appendReasoning(parts: RuntimeStreamPart[], text: string): void {
    if (!text) return
    if (!this.reasoningStarted) {
      parts.push({ type: 'reasoning-start', id: this.reasoningId })
      this.reasoningStarted = true
    }
    parts.push({ type: 'reasoning-delta', id: this.reasoningId, text })
  }

  private getOrCreateToolState(toolCallId: string, toolName: string): ToolState {
    const existing = this.toolStates.get(toolCallId)
    if (existing) {
      // A call turned into a question stays one; the agent's later updates name it by its title.
      if (toolName && existing.toolName !== CHOICE_TOOL_NAME) existing.toolName = toolName
      return existing
    }
    const created: ToolState = {
      toolName: toolName || 'tool',
      input: '',
      inputStarted: false,
      deltaSent: false,
      inputClosed: false,
      callEmitted: false,
      resultEmitted: false,
      held: false,
    }
    this.toolStates.set(toolCallId, created)
    return created
  }

  /**
   * Hold back the agent's question tool until its elicitation arrives and takes
   * over the call, so the question shows once. A call that settles without one
   * (an unsupported form) is shown by its result, like any other tool.
   */
  private holdQuestion(toolCallId: string, title: string | null | undefined, rawInput: unknown): boolean {
    const known = this.toolStates.get(toolCallId)
    if (known ? !known.held : !title || title !== this.questionToolTitle) return false
    const state = known ?? this.getOrCreateToolState(toolCallId, title ?? '')
    state.held = true
    if (rawInput !== undefined) state.input = toJsonString(rawInput)
    return true
  }

  private ensureToolCall(
    parts: RuntimeStreamPart[],
    toolCallId: string,
    toolName: string,
    /** This event's rawInput as JSON, or undefined when it carried none. */
    input: string | undefined,
    /**
     * Close the input stream and emit the `tool-call` part.
     *
     * ACP lets an agent announce `tool_call` before it knows the arguments and
     * send them later in `tool_call_update`. Finalizing on that first, empty
     * notification froze the call at `{}` — the real arguments arrived after
     * `tool-input-end`, and the `tool-call` part had already shipped, so the UI
     * rendered "No parameters." for every grep/find that grok issued.
     */
    finalize: boolean,
  ): RuntimeToolCall {
    const state = this.getOrCreateToolState(toolCallId, toolName)
    state.held = false
    // The agent's later updates for a call turned into a question repeat its own arguments.
    const ownArguments = state.toolName === CHOICE_TOOL_NAME && toolName !== CHOICE_TOOL_NAME
    if (input !== undefined && input !== '{}' && !ownArguments) {
      state.input = input
    }
    const finalInput = state.input || '{}'

    if (!state.inputStarted) {
      // Close any open text/reasoning before starting a new tool call. Text
      // deltas that share one id collapse into a single UI part anchored at
      // its first delta, so reusing the same id across a tool boundary would
      // pull post-tool text in front of the tool call. Splitting the id here
      // preserves the real interleaving order (text → tool → text).
      this.closeOpenContent(parts)
      parts.push({
        type: 'tool-input-start',
        id: toolCallId,
        toolName: state.toolName,
        providerExecuted: true,
        dynamic: true,
      })
      state.inputStarted = true
    }
    if (!state.deltaSent && finalInput !== '{}') {
      parts.push({ type: 'tool-input-delta', id: toolCallId, delta: finalInput })
      state.deltaSent = true
    }
    // Both of these are one-way doors, so they wait until the arguments are
    // actually known (or until the result forces our hand).
    if (finalize && !state.inputClosed) {
      if (!state.deltaSent) {
        parts.push({ type: 'tool-input-delta', id: toolCallId, delta: finalInput })
        state.deltaSent = true
      }
      parts.push({ type: 'tool-input-end', id: toolCallId })
      state.inputClosed = true
    }

    const toolCall: RuntimeToolCall = {
      type: 'tool-call',
      toolCallId,
      toolName: state.toolName,
      input: finalInput,
      providerExecuted: true,
      dynamic: true,
    }
    if (finalize && !state.callEmitted) {
      parts.push(toolCall)
      state.callEmitted = true
    }
    return toolCall
  }

  private emitToolResult(
    parts: RuntimeStreamPart[],
    toolCallId: string,
    toolName: string,
    status: acp.ToolCallStatus | null | undefined,
    content: acp.ToolCallContent[] | null | undefined,
    rawOutput: unknown,
  ): void {
    const state = this.getOrCreateToolState(toolCallId, toolName)
    if (state.resultEmitted) return
    if (status !== 'completed' && status !== 'failed') return

    // The result settles it: finalize with whatever arguments we ended up with.
    const toolCall = this.ensureToolCall(parts, toolCallId, toolName, undefined, true)
    const text = toolContentToText(content)

    if (status === 'failed') {
      parts.push({
        type: 'tool-error',
        toolCallId: toolCall.toolCallId,
        toolName: toolCall.toolName,
        input: toolCall.input,
        error: new Error(text || rawOutputToErrorText(rawOutput) || 'Tool execution failed'),
        providerExecuted: true,
        dynamic: true,
      })
    } else {
      parts.push({
        type: 'tool-result',
        toolCallId: toolCall.toolCallId,
        toolName: toolCall.toolName,
        input: toolCall.input,
        output: {
          output: text || rawOutputToText(rawOutput),
          ...(rawOutput != null ? { raw: rawOutput } : {}),
        },
        providerExecuted: true,
        dynamic: true,
      })
    }
    state.resultEmitted = true
  }

  handleUpdate(update: SessionUpdate, notificationMeta?: Record<string, unknown>): RuntimeStreamPart[] {
    const parts: RuntimeStreamPart[] = []
    // The context gauge rides on the notification envelope's `_meta`, not on the
    // update itself, and only some updates carry it — keep the last one seen.
    const contextTokens = this.parseContextTokens?.(notificationMeta)
    if (contextTokens != null) this.latestContextTokens = contextTokens
    switch (update.sessionUpdate) {
      case 'usage_update':
        if (this.activeMessageId !== undefined) this.activeMessageSettled = true
        this.latestContextTokens = update.used
        this.contextWindow = update.size
        if (update.cost) this.latestCost = update.cost
        this.emitMessageMetadata(parts)
        return parts
      case 'agent_message_chunk': {
        this.handleMessageId(parts, update.messageId)
        let text = blockToText(update.content)
        if (this.stripNextTextPrefix && text) {
          this.stripNextTextPrefix = false
          if (text.startsWith('\n\n')) text = text.slice(2)
        }
        this.appendText(parts, text)
        return parts
      }
      case 'agent_thought_chunk':
        this.handleMessageId(parts, update.messageId)
        this.appendReasoning(parts, blockToText(update.content))
        return parts
      case 'user_message_chunk':
        return parts
      case 'tool_call': {
        const toolName = update.title || update.kind || 'tool'
        const input = update.rawInput !== undefined ? toJsonString(update.rawInput) : undefined
        // An empty `{}` says as little as no input at all: the arguments (or a
        // permission request that turns this call into a question) may still
        // follow, so don't freeze the call on it. The result finalizes it anyway.
        if (!this.holdQuestion(update.toolCallId, update.title, update.rawInput)) {
          this.ensureToolCall(parts, update.toolCallId, toolName, input, input !== undefined && input !== '{}')
        }
        this.emitToolResult(parts, update.toolCallId, toolName, update.status, update.content, update.rawOutput)
        return parts
      }
      case 'tool_call_update': {
        const toolName = update.title || 'tool'
        if (!this.holdQuestion(update.toolCallId, update.title, update.rawInput) && update.rawInput !== undefined) {
          this.ensureToolCall(parts, update.toolCallId, toolName, toJsonString(update.rawInput), true)
        }
        this.emitToolResult(
          parts,
          update.toolCallId,
          toolName,
          update.status,
          update.content ?? undefined,
          update.rawOutput,
        )
        return parts
      }
      case 'current_mode_update':
        this.currentModeId = update.currentModeId
        this.emitMessageMetadata(parts)
        return parts
      case 'plan':
        parts.push({
          type: 'message-metadata',
          metadata: { sessionId: this.sessionId, plan: update.entries },
        })
        return parts
      case 'available_commands_update':
        return parts
      default:
        return parts
    }
  }

  /** Synthesize a tool-call for a permission request and emit the approval part. */
  handlePermissionRequest(
    approvalId: string,
    toolCall: acp.ToolCallUpdate,
    options: readonly acp.PermissionOption[] = [],
  ): RuntimeStreamPart[] {
    const parts: RuntimeStreamPart[] = []
    if (isChoiceRequest(options)) {
      // Asked as a question (see ./permission-choice.ts). Reuse the agent's own
      // tool call when it hasn't been committed yet, so the question takes its
      // place; otherwise ask beside it — a shipped call keeps its name and input.
      const committed = this.toolStates.get(toolCall.toolCallId)?.callEmitted === true
      const questionId = committed ? `${toolCall.toolCallId}:${CHOICE_QUESTION_ID}` : toolCall.toolCallId
      const input = toJsonString(choiceQuestionInput(toolCall, options))
      const synthesized = this.ensureToolCall(parts, questionId, CHOICE_TOOL_NAME, input, true)
      parts.push({ type: 'tool-approval-request', approvalId, toolCall: synthesized })
      return parts
    }
    const toolName = toolCall.title || toolCall.kind || 'Permission'
    const input = toJsonString(toolCall.rawInput ?? { title: toolCall.title, kind: toolCall.kind })
    const synthesized = this.ensureToolCall(parts, toolCall.toolCallId, toolName, input, true)
    parts.push({
      type: 'tool-approval-request',
      approvalId,
      toolCall: synthesized,
      options: acpApprovalOptions(options),
    })
    return parts
  }

  /**
   * Settle a question asked through `handlePermissionRequest` with the answer
   * the user picked (undefined when they cancelled). The agent's own update for
   * the call usually follows, but carries no answer — this one does, and the
   * first result wins.
   */
  resolveChoice(toolCallId: string, answer: string | undefined): RuntimeStreamPart[] {
    const parts: RuntimeStreamPart[] = []
    const questionId = this.toolStates.get(`${toolCallId}:${CHOICE_QUESTION_ID}`)
      ? `${toolCallId}:${CHOICE_QUESTION_ID}`
      : toolCallId
    const state = this.toolStates.get(questionId)
    if (!state || state.toolName !== CHOICE_TOOL_NAME || state.resultEmitted) return parts
    const toolCall = this.ensureToolCall(parts, questionId, CHOICE_TOOL_NAME, undefined, true)
    // Same shape as Codex's question results: a cancel is an empty answer set.
    parts.push({
      type: 'tool-result',
      toolCallId: questionId,
      toolName: CHOICE_TOOL_NAME,
      input: toolCall.input,
      output: { answers: answer === undefined ? {} : { [CHOICE_QUESTION_ID]: answer } },
      providerExecuted: true,
      dynamic: true,
    })
    state.resultEmitted = true
    return parts
  }

  /**
   * Synthesize an `AskUserQuestion` tool-call and approval request for an ACP
   * form elicitation (`elicitation/create`). Reuses `toolCallId` when the agent
   * has not already committed that call; otherwise allocates a sibling id so a
   * shipped tool call keeps its own name and input.
   */
  handleElicitationRequest(
    approvalId: string,
    toolCallId: string | null | undefined,
    input: Record<string, unknown>,
  ): { toolCallId: string; parts: RuntimeStreamPart[] } {
    const parts: RuntimeStreamPart[] = []
    let questionId: string
    if (toolCallId) {
      const committed = this.toolStates.get(toolCallId)?.callEmitted === true
      if (!committed) {
        questionId = toolCallId
      } else {
        const sibling = `${toolCallId}:elicitation`
        questionId = this.toolStates.has(sibling) ? `${sibling}:${approvalId}` : sibling
      }
    } else {
      questionId = `elicitation:${approvalId}`
    }
    const synthesized = this.ensureToolCall(parts, questionId, CHOICE_TOOL_NAME, toJsonString(input), true)
    parts.push({ type: 'tool-approval-request', approvalId, toolCall: synthesized })
    return { toolCallId: questionId, parts }
  }

  /** Settle a form elicitation with the user's answers (empty object on cancel). */
  resolveElicitation(toolCallId: string, answers: Record<string, string>): RuntimeStreamPart[] {
    const parts: RuntimeStreamPart[] = []
    const state = this.toolStates.get(toolCallId)
    if (!state || state.toolName !== CHOICE_TOOL_NAME || state.resultEmitted) return parts
    const toolCall = this.ensureToolCall(parts, toolCallId, CHOICE_TOOL_NAME, undefined, true)
    parts.push({
      type: 'tool-result',
      toolCallId,
      toolName: CHOICE_TOOL_NAME,
      input: toolCall.input,
      output: { answers },
      providerExecuted: true,
      dynamic: true,
    })
    state.resultEmitted = true
    return parts
  }

  /**
   * Fold usage from a settled `session/prompt` response into this turn's total.
   *
   * Mid-turn steering can settle more than one `session/prompt` inside a single
   * turn (e.g. Antigravity resolves the earlier prompt with its partial usage
   * when handing ownership to the steer prompt, then reports the remainder on
   * the final prompt). Summing each response keeps the turn's reported usage
   * accurate without changing single-prompt turns.
   */
  recordPromptUsage(resultMeta?: Record<string, unknown>, usage?: acp.PromptResponse['usage']): void {
    const resolved = usage ? acpUsageToRuntime(usage) : this.parseUsage?.(resultMeta)
    if (!resolved) return
    this.latestUsage = this.hasRecordedUsage ? addUsage(this.latestUsage, resolved) : resolved
    this.hasRecordedUsage = true
  }

  /** The model read a steered message here: what streamed before it was written without it. */
  injectedInput(id: string, text: string): RuntimeStreamPart[] {
    const parts: RuntimeStreamPart[] = []
    this.closeOpenContent(parts)
    parts.push({ type: 'injected-input', id, text })
    return parts
  }

  /** A tool call that has not come back yet. */
  hasRunningTools(): boolean {
    for (const state of this.toolStates.values()) {
      if ((state.inputStarted || state.held) && !state.resultEmitted) return true
    }
    return false
  }

  finalize(
    stopReason: StopReason | undefined,
    resultMeta?: Record<string, unknown>,
    usage?: acp.PromptResponse['usage'],
  ): RuntimeStreamPart[] {
    const parts: RuntimeStreamPart[] = []
    const finishReason = mapStopReason(stopReason)
    this.closeOpenContent(parts)

    // The prompt has returned, so no result is coming for a call that never got
    // one. Settle it rather than leave the UI spinning on it forever — whatever
    // the agent's reason for not reporting (a malformed update, a cancel).
    for (const [toolCallId, state] of this.toolStates) {
      if (state.resultEmitted || !state.inputStarted) continue
      const toolCall = this.ensureToolCall(parts, toolCallId, state.toolName, undefined, true)
      parts.push({
        type: 'tool-error',
        toolCallId,
        toolName: toolCall.toolName,
        input: toolCall.input,
        error: new Error(stopReason === 'cancelled' ? 'Tool call cancelled' : 'Tool call ended without a result'),
        providerExecuted: true,
        dynamic: true,
      })
      state.resultEmitted = true
    }

    this.recordPromptUsage(resultMeta, usage)

    if (this.stepStarted) {
      this.emitMessageMetadata(parts)
      parts.push({
        type: 'finish-step',
        response: { id: randomUUID(), timestamp: new Date(), modelId: this.modelId },
        usage: this.latestUsage,
        performance: UNMEASURED_STEP_PERFORMANCE,
        finishReason: finishReason.unified,
        rawFinishReason: finishReason.raw,
        providerMetadata: this.buildProviderMetadata(),
      })
      this.stepStarted = false
    }

    parts.push({
      type: 'finish',
      finishReason: finishReason.unified,
      rawFinishReason: finishReason.raw,
      totalUsage: this.latestUsage,
    })
    return parts
  }
}

function mapStopReason(stopReason: StopReason | undefined): { unified: FinishReason; raw: string | undefined } {
  switch (stopReason) {
    case 'end_turn':
      return { unified: 'stop', raw: stopReason }
    case 'max_tokens':
    case 'max_turn_requests':
      return { unified: 'length', raw: stopReason }
    case 'refusal':
      return { unified: 'content-filter', raw: stopReason }
    case 'cancelled':
      return { unified: 'stop', raw: stopReason }
    default:
      return { unified: 'stop', raw: stopReason }
  }
}
