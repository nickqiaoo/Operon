import type {
  DispatchConfirmAnswer,
  DispatchConfirmInput,
  DispatchConfirmRow,
  DispatchProvider,
} from '@shared/coordinators'
import { dispatchMode } from '@shared/permission-modes'
import type { ToolPartLike } from './toolName'

/**
 * The Operon form a Project / Bot / Assistant main chat raises before it starts
 * threads whose runner the user hasn't named (PROJECTS-TECH 5.3.3). The server
 * stands it up as a `dispatch_confirm` tool call; the answer goes back as
 * `updatedInput.answers.runs`, one entry per row, nothing else.
 */
export const DISPATCH_CONFIRM_TOOL = 'dispatch_confirm'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

const isRow = (row: unknown): row is DispatchConfirmRow =>
  isRecord(row) &&
  typeof row.operationId === 'string' &&
  row.operationId !== '' &&
  typeof row.description === 'string' &&
  typeof row.prompt === 'string' &&
  typeof row.workspace === 'string' &&
  isRecord(row.locked) &&
  isRecord(row.suggested)

/** The form's input when it is one; anything else (an older shape, a stray tool) is not. */
export function dispatchConfirmInput(input: unknown): DispatchConfirmInput | null {
  if (!isRecord(input) || !Array.isArray(input.runs) || input.runs.length === 0) return null
  if (!input.runs.every(isRow)) return null
  if (!Array.isArray(input.providers) || !Array.isArray(input.bots)) return null
  return input as unknown as DispatchConfirmInput
}

/**
 * Exactly the name the server gives it, and the form's shape. An agent's own
 * MCP tool (`mcp__…__dispatch_confirm`) or the earlier yes/no confirm with
 * other params keeps the ordinary tool rendering.
 */
export function isDispatchConfirmForm(part: ToolPartLike): boolean {
  const named = part.toolName === DISPATCH_CONFIRM_TOOL || part.type === `tool-${DISPATCH_CONFIRM_TOOL}`
  return named && dispatchConfirmInput(part.input ?? part.args) !== null
}

/**
 * Surfaces that answer an approval with a plain Allow (inbox, child-chat card,
 * Assistant's coding list, workflow prompt) must not answer this one: an Allow
 * without the form's answers would authorize nobody in particular. They offer
 * to open the conversation instead.
 */
export function needsDispatchForm(toolName: string | undefined): boolean {
  return toolName === DISPATCH_CONFIRM_TOOL
}

export interface RowChoice {
  selected: boolean
  executor: 'provider' | 'bot'
  botId?: number
  providerId?: string
  model?: string
  effort?: string
  /** The permission mode picked; without one the row shows and sends the agent's auto-approval tier. */
  modeId?: string
}

export function isLocked(row: DispatchConfirmRow): boolean {
  return row.locked.providerId != null || row.locked.model != null || row.locked.effort != null
}

export function effortsFor(provider: DispatchProvider | undefined, modelId: string | undefined): string[] {
  if (!provider) return []
  const model = provider.models.find((m) => m.id === modelId)
  return model?.efforts ?? provider.efforts ?? []
}

/** The permission modes this agent and model can run in, and the one the row stands at. */
export function modesFor(
  provider: DispatchProvider | undefined,
  modelId: string | undefined,
  wanted: string | undefined,
) {
  if (!provider?.modes?.length) return { modes: [] }
  const noAuto = provider.models.find((m) => m.id === modelId)?.supportsAutoMode === false
  const modes = provider.modes.filter((mode) => !(noAuto && mode.id === 'auto'))
  return { modes, modeId: dispatchMode(provider.providerId, modes, { wanted }) }
}

/** Prefill from what was named or suggested, keeping only what this machine offers. */
export function initialChoice(row: DispatchConfirmRow, input: DispatchConfirmInput): RowChoice {
  const { locked, suggested } = row
  if (!isLocked(row) && suggested.botId != null && input.bots.some((b) => b.botId === suggested.botId)) {
    return { selected: true, executor: 'bot', botId: suggested.botId }
  }
  const providerId = locked.providerId ?? suggested.providerId
  const provider = input.providers.find((p) => p.providerId === providerId)
  const modelId = locked.model ?? (provider?.models.some((m) => m.id === suggested.model) ? suggested.model : undefined)
  const efforts = effortsFor(provider, modelId)
  const effort =
    locked.effort ?? (suggested.effort && efforts.includes(suggested.effort) ? suggested.effort : undefined)
  return {
    selected: true,
    executor: 'provider',
    ...(provider || locked.providerId ? { providerId } : {}),
    ...(modelId ? { model: modelId } : {}),
    ...(effort ? { effort } : {}),
    ...(provider?.modes?.some((m) => m.id === suggested.modeId) ? { modeId: suggested.modeId } : {}),
  }
}

export type RowProblem = 'missing-runner' | 'unavailable'

/** Why a selected row can't be submitted yet; null when it can. */
export function rowProblem(row: DispatchConfirmRow, choice: RowChoice, input: DispatchConfirmInput): RowProblem | null {
  if (!choice.selected) return null
  if (choice.executor === 'bot') {
    if (isLocked(row)) return 'unavailable'
    return choice.botId != null && input.bots.some((b) => b.botId === choice.botId) ? null : 'missing-runner'
  }
  const provider = input.providers.find((p) => p.providerId === choice.providerId)
  // A runner the request named that this machine doesn't offer: it can't be swapped here.
  if (row.locked.providerId != null && !provider) return 'unavailable'
  if (row.locked.model != null) {
    const eligible = provider ? [provider] : input.providers
    if (!eligible.some((p) => p.models.some((m) => m.id === row.locked.model))) return 'unavailable'
  }
  if (provider && choice.model && choice.effort && !effortsFor(provider, choice.model).includes(choice.effort))
    return 'unavailable'
  if (!provider || !choice.model || !provider.models.some((m) => m.id === choice.model)) return 'missing-runner'
  return null
}

/** The answer, one entry per row in the order given, carrying nothing beyond the contract. */
export function buildAnswers(
  input: DispatchConfirmInput,
  choices: Readonly<Record<string, RowChoice>>,
): DispatchConfirmAnswer[] {
  return input.runs.map((row): DispatchConfirmAnswer => {
    const choice = choices[row.operationId]
    if (!choice?.selected) return { operationId: row.operationId, selected: false }
    if (choice.executor === 'bot') return { operationId: row.operationId, selected: true, botId: choice.botId! }
    const { modeId } = modesFor(
      input.providers.find((p) => p.providerId === choice.providerId),
      choice.model,
      choice.modeId,
    )
    return {
      operationId: row.operationId,
      selected: true,
      providerId: choice.providerId!,
      model: choice.model!,
      ...(choice.effort ? { effort: choice.effort } : {}),
      ...(modeId ? { modeId } : {}),
    }
  })
}

/** Submittable: at least one row chosen, and every chosen row has a runner this machine offers. */
export function canSubmit(input: DispatchConfirmInput, choices: Readonly<Record<string, RowChoice>>): boolean {
  const chosen = input.runs.filter((row) => choices[row.operationId]?.selected)
  return chosen.length > 0 && chosen.every((row) => rowProblem(row, choices[row.operationId], input) === null)
}
