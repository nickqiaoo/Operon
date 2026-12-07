import { z } from 'zod'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { record } from '../../../../shared/mcp-apps.js'
import { requestHostElicitation } from '../ai/host-approval-broker.js'

export async function collectForm(chatId: number, params: Record<string, unknown>) {
  const enhanced = record(record(params._meta)?.['openai/elicitation'])
  const schema = record(enhanced?.requestedSchema ?? params.requestedSchema)
  const fields = Object.entries(record(schema?.properties) ?? {})
  if (!fields.length || fields.length > 50) return { action: 'cancel' as const }
  const questions = fields.map(([id, raw]) => {
    const prop = record(raw) ?? {}
    const choices = record(prop.items) ?? prop
    const resources = record(choices['x-openai-input'] ?? prop['x-openai-input'])?.options
    const options = resources ?? choices.oneOf ?? choices.anyOf ?? choices.enum ?? choices['x-openai-suggestions']
    return {
      id,
      header: String(prop.title ?? id),
      question: String(prop.description ?? prop.title ?? id),
      multiSelect: prop.type === 'array',
      allowOther: !resources && !choices.enum && !choices.oneOf,
      options: Array.isArray(options)
        ? options.map((v) => {
            const option = record(v)
            const thumbnail = record(option?.['x-openai-thumbnail'] ?? record(option?._meta)?.['openai/thumbnail'])?.src
            const value = option?.uri ?? option?.const ?? v
            return {
              label: String(option?.title ?? option?.name ?? value),
              value,
              thumbnail: typeof thumbnail === 'string' ? thumbnail : undefined,
            }
          })
        : [],
    }
  })
  const r = await requestHostElicitation(chatId, {
    message: String(params.message ?? 'App input'),
    form: true,
    meta: {
      tool_name: 'AskUserQuestion',
      tool_params: { questions },
    },
  })
  if (r.action !== 'accept') return { action: r.action }
  const answers = record(r.content?.answers) ?? {}
  const content: Record<string, unknown> = {}
  for (const q of questions) {
    const raw = answers[q.id]
    if (raw === undefined) continue
    const convert = (s: string) => q.options.find((o) => o.label === s)?.value ?? s
    const type = record(record(schema?.properties)?.[q.id])?.type
    content[q.id] = q.multiSelect
      ? String(raw).split(', ').map(convert)
      : type === 'integer' || type === 'number'
        ? Number(raw)
        : type === 'boolean'
          ? String(raw) === 'true'
          : convert(String(raw))
  }
  return { action: 'accept' as const, content }
}
export function bindElicitation(client: Client, chatId: number) {
  for (const method of ['elicitation/create', 'openai/elicitation/create'] as const) {
    client.setRequestHandler(
      z.object({ method: z.literal(method), params: z.record(z.string(), z.unknown()) }),
      (req) => collectForm(chatId, req.params),
    )
  }
}
const required = z.object({
  resultType: z.literal('input_required'),
  requestState: z.unknown(),
  inputRequests: z.record(
    z.string(),
    z.object({
      method: z.enum(['elicitation/create', 'openai/elicitation/create']),
      params: z.record(z.string(), z.unknown()),
    }),
  ),
})
export async function callWithForms(
  client: Client,
  chatId: number,
  name: string,
  args: Record<string, unknown>,
  options: { signal?: AbortSignal; timeout?: number },
  meta?: Record<string, unknown>,
) {
  let response: Record<string, unknown> = {}
  for (let round = 0; round < 8; round++) {
    const r = await client.request(
      { method: 'tools/call', params: { name, arguments: args, ...response, ...(meta && { _meta: meta }) } },
      z.union([required, CallToolResultSchema]),
      options,
    )
    if (r.resultType !== 'input_required') return CallToolResultSchema.parse(r)
    const pending = required.parse(r)
    const inputResponses: Record<string, unknown> = {}
    for (const [id, input] of Object.entries(pending.inputRequests)) {
      options.signal?.throwIfAborted()
      inputResponses[id] = await collectForm(chatId, input.params)
    }
    response = { inputResponses, requestState: pending.requestState }
  }
  throw Error('Too many app input requests')
}
