import { describe, expect, it } from 'vitest'
import { RequestError } from '@agentclientprotocol/sdk/unstable'
import { createRuntimeContext } from '../../context.js'
import type { RuntimeStreamPart } from '../../types.js'
import { AcpRuntimeSession, normalizeAcpError } from './session.js'

describe('normalizeAcpError', () => {
  it('preserves the message from a JSON-RPC error response', () => {
    const message = 'Rate limited: "API error (status 429 Too Many Requests): subscription:free-usage-exhausted"'

    const error = normalizeAcpError({
      code: -32000,
      message,
      data: { status: 429 },
    })

    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe(message)
  })

  it('surfaces the reason an agent puts in data.message under a generic JSON-RPC message', () => {
    const reason = 'API error (status 402 Payment Required): Grok Build usage balance exhausted'
    const original = new RequestError(-32603, 'Internal error', { message: reason, http_status: 402 })

    const error = normalizeAcpError(original)

    expect(error).toBeInstanceOf(RequestError)
    expect(error.message).toBe(reason)
    expect((error as RequestError).code).toBe(-32603)
    expect(error.cause).toBe(original)
  })

  it('keeps native errors unchanged', () => {
    const original = new Error('Native failure')

    expect(normalizeAcpError(original)).toBe(original)
  })
})

it('streams ACP window updates and per-turn usage through stdio for a generic provider', async () => {
  const agent = `
    const lines = require('node:readline').createInterface({ input: process.stdin })
    const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
    function usage(used, size) {
      send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'usage_update', used, size } } })
    }
    lines.on('line', line => {
      const { id, method } = JSON.parse(line)
      if (method === 'initialize') send({ id, result: { protocolVersion: 1 } })
      if (method === 'session/new') {
        usage(0, 1000)
        send({ id, result: { sessionId: 's' } })
      }
      if (method === 'session/prompt') {
        usage(900, 1000)
        usage(200, 2000)
        send({ id, result: { stopReason: 'end_turn', usage: {
          inputTokens: 3000, outputTokens: 100, totalTokens: 3100, cachedReadTokens: 2500, thoughtTokens: 50
        } } })
      }
    })
  `
  const session = new AcpRuntimeSession(
    { cwd: process.cwd() },
    {
      providerId: 'test',
      cliId: 'test',
      label: 'Test',
      logo: '',
      fallbackCommand: process.execPath,
      agentArgs: ['-e', agent],
      defaultModelId: 'model',
      defaultModeId: 'default',
      modes: [],
      modelProbe: 'none',
      features: { permissions: false, attachments: false, injection: false, sessionResume: false },
      extractModels: () => ({ models: [], currentModelId: 'model' }),
    },
    createRuntimeContext(),
  )
  try {
    const parts: RuntimeStreamPart[] = []
    const ids: string[] = []
    session.onSessionId((id) => ids.push(id))
    for await (const part of session.send('hello')) {
      if (part.type === 'message-metadata') expect(ids).toEqual(['s'])
      parts.push(part)
    }
    const updates = parts.filter((part) => part.type === 'message-metadata')
    expect(updates.map((part) => part.metadata.contextUsage)).toEqual([
      { promptTokens: 0, contextWindow: 1000, percentUsed: 0 },
      { promptTokens: 900, contextWindow: 1000, percentUsed: 0.9 },
      { promptTokens: 200, contextWindow: 2000, percentUsed: 0.1 },
      { promptTokens: 200, contextWindow: 2000, percentUsed: 0.1 },
    ])
    expect(parts.find((part) => part.type === 'finish-step')).toMatchObject({
      usage: {
        inputTokens: 3000,
        outputTokens: 100,
        totalTokens: 3100,
        inputTokenDetails: { cacheReadTokens: 2500 },
        outputTokenDetails: { reasoningTokens: 50 },
      },
    })
  } finally {
    await session.close()
  }
})

describe('stopping a turn while the agent is still starting', () => {
  // Answers session/new only after a while, and leaves the "first" prompt open until cancelled.
  const agent = `
    const lines = require('node:readline').createInterface({ input: process.stdin })
    const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
    let open
    lines.on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize') send({ id, result: { protocolVersion: 1 } })
      if (method === 'session/new') setTimeout(() => send({ id, result: { sessionId: 's' } }), 200)
      if (method === 'session/cancel') send({ id: open, result: { stopReason: 'cancelled' } })
      if (method === 'session/prompt') {
        const { text } = params.prompt[0]
        if (text === 'first') { open = id; return }
        send({ method: 'session/update', params: { sessionId: 's', update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'got ' + text } } } })
        send({ id, result: { stopReason: 'end_turn' } })
      }
    })
  `
  const createSession = () =>
    new AcpRuntimeSession(
      { cwd: process.cwd() },
      {
        providerId: 'test',
        cliId: 'test',
        label: 'Test',
        logo: '',
        fallbackCommand: process.execPath,
        agentArgs: ['-e', agent],
        defaultModelId: 'model',
        defaultModeId: 'default',
        modes: [],
        modelProbe: 'none',
        features: { permissions: false, attachments: false, injection: false, sessionResume: false },
        extractModels: () => ({ models: [], currentModelId: 'model' }),
      },
      createRuntimeContext(),
    )
  const read = async (stream: AsyncIterable<RuntimeStreamPart>) => {
    const parts: RuntimeStreamPart[] = []
    for await (const part of stream) parts.push(part)
    return parts
  }

  it.each(['signal', 'abort()'])(
    'never sends the prompt, so the next message runs (%s)',
    async (how) => {
      const session = createSession()
      try {
        const controller = new AbortController()
        const first = read(session.send('first', { signal: controller.signal }))
        await new Promise((resolve) => setTimeout(resolve, 50))
        if (how === 'signal') controller.abort()
        else session.abort()
        const second = await read(session.send('second'))
        expect(second.flatMap((part) => (part.type === 'text-delta' ? [part.text] : []))).toEqual(['got second'])
        expect((await first).some((part) => part.type === 'error')).toBe(false)
      } finally {
        await session.close()
      }
    },
    10_000,
  )
})
