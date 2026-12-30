import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { PermissionDecision } from '../../types.js'

/**
 * ACP `elicitation/create` (`mode: "form"`) mapped to Operon's `AskUserQuestion`
 * questionnaire card, and back to a typed `CreateElicitationResponse`.
 *
 * Agents such as Antigravity (`agy acp`) represent `ask_question` as a form
 * elicitation with titled enums (`oneOf` for single-select, `items.anyOf` for
 * multi-select) plus an optional companion `<key>_other` string field for
 * write-in answers. Folding `<key>_other` into its parent choice question keeps
 * the questionnaire at one step per question with the built-in free-text input,
 * and routes a custom answer back to `<key>_other` on the wire.
 */

export interface ElicitationOption {
  /** Wire value returned in `content` (`const` for titled enums, or the enum string itself). */
  value: string
  /** Label shown in the questionnaire UI (`title` for titled enums). */
  label: string
  description?: string
}

type ElicitationFieldKind =
  | { kind: 'single'; options: ElicitationOption[]; otherKey?: string }
  | { kind: 'multi'; options: ElicitationOption[]; otherKey?: string }
  | { kind: 'boolean' }
  | { kind: 'number'; integer: boolean }
  | { kind: 'text' }

export type ElicitationField = ElicitationFieldKind & {
  key: string
  question: string
}

export interface ElicitationQuestionInput {
  id: string
  question: string
  header: string
  type?: 'choice' | 'text' | 'yesno'
  options?: Array<{ label: string; description?: string }>
  multiSelect?: boolean
  allowOther?: boolean
}

export interface ElicitationForm {
  fields: ElicitationField[]
  input: { questions: ElicitationQuestionInput[] }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isEnumOption(value: unknown): value is acp.EnumOption {
  return isRecord(value) && typeof value.const === 'string' && typeof value.title === 'string'
}

function isPlainTextProperty(schema: acp.ElicitationPropertySchema | undefined): boolean {
  if (!schema || schema.type !== 'string') return false
  const hasOneOf = Array.isArray(schema.oneOf) && schema.oneOf.length > 0
  const hasEnum = Array.isArray(schema.enum) && schema.enum.length > 0
  return !hasOneOf && !hasEnum
}

function extractTitledOptions(options: readonly unknown[]): ElicitationOption[] {
  return options.filter(isEnumOption).map((opt) => ({
    value: opt.const,
    label: opt.title,
    ...(typeof opt.description === 'string' && opt.description.trim() ? { description: opt.description.trim() } : {}),
  }))
}

function extractSingleOptions(schema: acp.ElicitationPropertySchema): ElicitationOption[] {
  if (schema.type !== 'string') return []
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    return extractTitledOptions(schema.oneOf)
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum
      .filter((value): value is string => typeof value === 'string')
      .map((value) => ({ value, label: value }))
  }
  return []
}

function extractMultiOptions(schema: acp.ElicitationPropertySchema): ElicitationOption[] {
  if (schema.type !== 'array') return []
  const items = 'items' in schema ? schema.items : undefined
  if (!isRecord(items)) return []
  if (Array.isArray(items.anyOf) && items.anyOf.length > 0) {
    return extractTitledOptions(items.anyOf)
  }
  if (Array.isArray(items.enum) && items.enum.length > 0) {
    return items.enum.map((value) => ({ value: String(value), label: String(value) }))
  }
  return []
}

function isChoiceProperty(schema: acp.ElicitationPropertySchema): boolean {
  if (schema.type === 'string') return extractSingleOptions(schema).length > 0
  if (schema.type === 'array') return extractMultiOptions(schema).length > 0
  return false
}

function extractRequestedSchema(params: acp.CreateElicitationRequest): acp.ElicitationSchema | null {
  if (params.mode !== 'form' || !('requestedSchema' in params) || !isRecord(params.requestedSchema)) return null
  return params.requestedSchema as acp.ElicitationSchema
}

/**
 * Convert a form `elicitation/create` request into an `AskUserQuestion` plan.
 * Returns `null` for unsupported modes (e.g. `url`) or schemas with no fields.
 */
export function parseElicitationForm(params: acp.CreateElicitationRequest): ElicitationForm | null {
  const requestedSchema = extractRequestedSchema(params)
  const properties = requestedSchema?.properties
  if (!properties || !isRecord(properties)) return null
  const entries = Object.entries(properties)
  if (entries.length === 0) return null

  const required = new Set(requestedSchema.required ?? [])

  // Detect optional `<key>_other` plain-string companions paired with choice fields.
  const foldedOtherKeys = new Set<string>()
  const companionByKey = new Map<string, string>()
  for (const [key, schema] of entries) {
    if (!isChoiceProperty(schema)) continue
    const otherKey = `${key}_other`
    if (otherKey in properties && !required.has(otherKey) && isPlainTextProperty(properties[otherKey])) {
      foldedOtherKeys.add(otherKey)
      companionByKey.set(key, otherKey)
    }
  }

  const visibleEntries = entries.filter(([key]) => !foldedOtherKeys.has(key))
  if (visibleEntries.length === 0) return null

  const singleMessageFallback = visibleEntries.length === 1 ? params.message?.trim() || undefined : undefined
  const fields: ElicitationField[] = []
  const questions: ElicitationQuestionInput[] = []

  for (const [key, schema] of visibleEntries) {
    const title = typeof schema.title === 'string' ? schema.title.trim() : ''
    const description = typeof schema.description === 'string' ? schema.description.trim() : ''
    const question = title || description || singleMessageFallback || key
    const header = description && description !== question ? description : question
    const otherKey = companionByKey.get(key)

    if (schema.type === 'string') {
      const options = extractSingleOptions(schema)
      if (options.length > 0) {
        fields.push({ kind: 'single', key, question, options, ...(otherKey ? { otherKey } : {}) })
        questions.push({
          id: key,
          question,
          header,
          type: 'choice',
          options: options.map(({ label, description: optDesc }) => ({
            label,
            ...(optDesc ? { description: optDesc } : {}),
          })),
          multiSelect: false,
          allowOther: Boolean(otherKey),
        })
      } else {
        fields.push({ kind: 'text', key, question })
        questions.push({ id: key, question, header, type: 'text' })
      }
      continue
    }

    if (schema.type === 'array') {
      const options = extractMultiOptions(schema)
      if (options.length > 0) {
        fields.push({ kind: 'multi', key, question, options, ...(otherKey ? { otherKey } : {}) })
        questions.push({
          id: key,
          question,
          header,
          type: 'choice',
          options: options.map(({ label, description: optDesc }) => ({
            label,
            ...(optDesc ? { description: optDesc } : {}),
          })),
          multiSelect: true,
          allowOther: Boolean(otherKey),
        })
      } else {
        fields.push({ kind: 'text', key, question })
        questions.push({ id: key, question, header, type: 'text' })
      }
      continue
    }

    if (schema.type === 'boolean') {
      fields.push({ kind: 'boolean', key, question })
      questions.push({ id: key, question, header, type: 'yesno', allowOther: false })
      continue
    }

    if (schema.type === 'number' || schema.type === 'integer') {
      fields.push({ kind: 'number', key, question, integer: schema.type === 'integer' })
      questions.push({ id: key, question, header, type: 'text' })
      continue
    }

    // Unknown or future primitive schema variant — fall back to a text field.
    fields.push({ kind: 'text', key, question })
    questions.push({ id: key, question, header, type: 'text' })
  }

  return { fields, input: { questions } }
}

/**
 * Parse a comma-joined multi-select answer from `AskUserQuestionRenderer` back
 * into matched option values plus any free-form write-in text. Matches known
 * option labels longest-first so labels containing `, ` are not split apart.
 */
function parseMultiSelectAnswer(
  raw: string,
  options: readonly ElicitationOption[],
): { selected: string[]; other?: string } {
  const byLength = [...options].sort((a, b) => b.label.length - a.label.length)
  const selected: string[] = []
  const otherParts: string[] = []
  let rest = raw.trim()

  while (rest.length > 0) {
    const matched = byLength.find((opt) => {
      const label = opt.label.trim()
      if (!label || !rest.startsWith(label)) return false
      const after = rest.slice(label.length)
      return after.length === 0 || /^,\s*/.test(after)
    })
    if (matched) {
      selected.push(matched.value)
      rest = rest.slice(matched.label.trim().length).replace(/^,\s*/, '')
      continue
    }
    const comma = rest.indexOf(',')
    if (comma === -1) {
      otherParts.push(rest.trim())
      break
    }
    const token = rest.slice(0, comma).trim()
    if (token) {
      const exactValue = options.find((opt) => opt.value === token)
      if (exactValue) selected.push(exactValue.value)
      else otherParts.push(token)
    }
    rest = rest.slice(comma + 1).trimStart()
  }

  const other = otherParts.join(', ').trim()
  return { selected, ...(other ? { other } : {}) }
}

function parseBooleanAnswer(raw: string): boolean | undefined {
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'yes' || normalized === 'true' || normalized === '1' || normalized === '是') return true
  if (normalized === 'no' || normalized === 'false' || normalized === '0' || normalized === '否') return false
  return undefined
}

/**
 * Map a UI `PermissionDecision` for an elicitation back to the ACP
 * `CreateElicitationResponse` and the human-readable `answers` map for the tool result.
 */
export function elicitationResponse(
  form: ElicitationForm,
  decision: PermissionDecision,
): { response: acp.CreateElicitationResponse; answers: Record<string, string> } {
  if (decision.type === 'deny') {
    return { response: { action: 'cancel' }, answers: {} }
  }

  const rawAnswers =
    decision.updatedInput?.answers && typeof decision.updatedInput.answers === 'object'
      ? (decision.updatedInput.answers as Record<string, unknown>)
      : {}

  const content: Record<string, acp.ElicitationContentValue> = {}
  const answers: Record<string, string> = {}

  for (const field of form.fields) {
    const rawValue = rawAnswers[field.key] ?? rawAnswers[field.question]
    if (typeof rawValue !== 'string') continue
    const trimmed = rawValue.trim()
    if (!trimmed) continue
    answers[field.key] = trimmed

    switch (field.kind) {
      case 'single': {
        const picked =
          field.options.find((opt) => opt.label.trim() === trimmed) ??
          field.options.find((opt) => opt.value === trimmed)
        if (picked) {
          content[field.key] = picked.value
        } else if (field.otherKey) {
          content[field.otherKey] = trimmed
        }
        break
      }
      case 'multi': {
        const { selected, other } = parseMultiSelectAnswer(trimmed, field.options)
        if (selected.length > 0) content[field.key] = selected
        if (other && field.otherKey) content[field.otherKey] = other
        break
      }
      case 'boolean': {
        const parsed = parseBooleanAnswer(trimmed)
        if (parsed !== undefined) content[field.key] = parsed
        break
      }
      case 'number': {
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed)) {
          content[field.key] = field.integer ? Math.trunc(parsed) : parsed
        }
        break
      }
      case 'text': {
        content[field.key] = trimmed
        break
      }
    }
  }

  return { response: { action: 'accept', content }, answers }
}
