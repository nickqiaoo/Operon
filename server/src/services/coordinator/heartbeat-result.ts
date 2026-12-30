import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import type { UIMessage } from 'ai'
import { z } from 'zod'

const text = z.string().trim().min(1).max(2000)
export const heartbeatResult = z
  .object({
    findings: z.array(z.object({ text, urgent: z.boolean() }).strict()).max(100),
    unchecked: z
      .array(z.object({ check: text, reason: text }).strict())
      .max(100)
      .optional(),
  })
  .strict()
export type HeartbeatResult = z.infer<typeof heartbeatResult>

export const heartbeatFinishTool: Tool = {
  name: 'heartbeat_finish',
  description:
    'Finish the current check once. Only reportable findings go in findings. List every skipped or unavailable check separately in unchecked.',
  inputSchema: z.toJSONSchema(heartbeatResult, { target: 'draft-7' }) as Tool['inputSchema'],
}

export function heartbeatMessage(message: UIMessage, report: HeartbeatResult): UIMessage {
  const summary =
    [
      ...report.findings.map((item) => item.text),
      ...(report.unchecked ?? []).map((item) => `${item.check} (${item.reason})`),
    ].join('\n') || 'NO_CHANGE'
  return {
    ...message,
    metadata: { ...(message.metadata ?? {}), heartbeatResult: report },
    parts: [...message.parts.filter((p) => p.type !== 'text'), { type: 'text', text: summary }],
  }
}

export function readHeartbeatResult(message?: UIMessage): HeartbeatResult | undefined {
  return (message?.metadata as { heartbeatResult?: HeartbeatResult } | undefined)?.heartbeatResult
}
