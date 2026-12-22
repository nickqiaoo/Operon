import { afterEach, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/client'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { callToolWithInput, handleServerElicitation } from 'operon-agents/mcp-apps'
import { collectForm } from './forms.js'
import { requestHostElicitation } from '../ai/host-approval-broker.js'

vi.mock('../ai/host-approval-broker.js', () => ({ requestHostElicitation: vi.fn() }))
const field = {
  type: 'object',
  properties: {
    diagram: {
      type: 'string',
      'x-openai-input': { type: 'resource', options: [{ uri: 'drawio://1', name: 'First' }] },
    },
  },
}
const params = {
  mode: 'form',
  message: 'Choose a diagram',
  requestedSchema: { type: 'object', properties: { diagram: { type: 'string' } } },
  _meta: { 'openai/elicitation': { requestedSchema: field } },
}
afterEach(() => vi.resetAllMocks())
it.each(['legacy', 'multi-round'])(
  'collects %s forms for the calling chat and preserves the selected URI',
  async (mode) => {
    const server = new Server({ name: 'upstream', version: '1' }, { capabilities: { tools: {} } })
    const client = new Client({ name: 'gateway', version: '1' }, { capabilities: { elicitation: { form: {} } } })
    handleServerElicitation(client, (p) => collectForm(41, p))
    const schema = CallToolRequestSchema.extend({
      params: CallToolRequestSchema.shape.params.extend({
        requestState: z.string().optional(),
        inputResponses: z.record(z.string(), z.unknown()).optional(),
      }),
    })
    server.setRequestHandler(schema, async (req) => {
      if (mode === 'multi-round' && !req.params.inputResponses)
        return {
          resultType: 'input_required',
          requestState: 'r1',
          inputRequests: { pick: { method: 'elicitation/create', params } },
        }
      const result =
        mode === 'legacy'
          ? await server.request(
              { method: 'openai/elicitation/create', params },
              z.object({ action: z.string(), content: z.unknown() }),
            )
          : req.params.inputResponses?.pick
      if (mode === 'multi-round') expect(req.params.requestState).toBe('r1')
      return { content: [{ type: 'text', text: JSON.stringify(result) }] }
    })
    const [up, down] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(up), client.connect(down)])
    // Match connectMcpClient's negotiated response types on this in-memory connection.
    client.acceptResultType('tools/call', 'input_required')
    try {
      vi.mocked(requestHostElicitation).mockResolvedValue({
        action: 'accept',
        content: { answers: { diagram: 'First' } },
      })
      const result = await callToolWithInput(client, 'open', {}, (p) => collectForm(41, p))
      expect(requestHostElicitation).toHaveBeenCalledWith(41, expect.objectContaining({ form: true }))
      expect(result.content).toEqual([
        { type: 'text', text: JSON.stringify({ action: 'accept', content: { diagram: 'drawio://1' } }) },
      ])
    } finally {
      await client.close()
      await server.close()
    }
  },
)
