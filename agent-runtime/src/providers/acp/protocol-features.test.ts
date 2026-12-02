import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRuntimeContext } from '../../context.js'
import type { RuntimeStreamPart } from '../../types.js'
import { getAcpAccountUsage, resetAcpAccountUsageForTests } from './account-usage.js'
import { probeAcpModels } from './discovery.js'
import { disposeAllAcpConnections } from './connection-registry.js'
import { AcpRuntimeSession } from './session.js'
import type { AcpProviderConfig } from './types.js'

/**
 * Protocol-level features of the shared ACP layer, driven over real stdio
 * against a scripted agent — no provider-specific code involved, which is the
 * point: any ACP agent that behaves this way gets the same treatment.
 */

/** A scripted ACP agent. Appends every method it receives to $ACP_LOG. */
const AGENT = `
  const fs = require('node:fs')
  const lines = require('node:readline').createInterface({ input: process.stdin })
  const send = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
  const log = (entry) => fs.appendFileSync(process.env.ACP_LOG, JSON.stringify(entry) + '\\n')
  const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } })
  let sessions = 0
  let nextRequest = 1000
  const waiting = new Map()
  lines.on('line', (line) => {
    const message = JSON.parse(line)
    if (message.id != null && !message.method) {
      const resolve = waiting.get(message.id)
      waiting.delete(message.id)
      resolve?.(message.result)
      return
    }
    const { id, method, params } = message
    log({
      method,
      sessionId: params?.sessionId,
      systemPrompt: params?.systemPrompt,
      meta: params?._meta,
      text: params?.prompt?.map((block) => block.text).join(''),
    })
    if (method === 'initialize') {
      const sessionCapabilities = {
        ...(process.env.ACP_RESUME ? { resume: {} } : {}),
        ...(process.env.ACP_SYSTEM_PROMPT ? { systemPrompt: {} } : {}),
      }
      send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities } } })
    } else if (method === 'session/new') {
      send({ id, result: { sessionId: 'session-' + ++sessions } })
    } else if (method === 'session/load' || method === 'session/resume') {
      send({ id, result: {} })
    } else if (method === 'session/prompt') {
      const text = params.prompt.map((block) => block.text).join('')
      if (text === '/usage') {
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '### Quota\\n' } })
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '- 42% left' } })
        send({ id, result: { stopReason: 'end_turn' } })
      } else if (text === 'ask') {
        update(params.sessionId, { sessionUpdate: 'tool_call', toolCallId: 'q1', title: 'Pick a color', status: 'pending', rawInput: {} })
        const requestId = nextRequest++
        waiting.set(requestId, (result) => {
          const picked = result.outcome.outcome === 'selected' ? result.outcome.optionId : 'cancelled'
          update(params.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'q1', title: 'Pick a color', status: 'completed' })
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'picked:' + picked } })
          send({ id, result: { stopReason: 'end_turn' } })
        })
        send({ id: requestId, method: 'session/request_permission', params: {
          sessionId: params.sessionId,
          toolCall: { toolCallId: 'q1', title: 'Pick a color', status: 'pending', rawInput: {} },
          options: [
            { optionId: 'red', name: 'Red', kind: 'allow_once' },
            { optionId: 'blue', name: 'Blue', kind: 'allow_once' },
            { optionId: 'none', name: 'Neither', kind: 'reject_once' },
          ],
        } })
      } else {
        send({ id, result: { stopReason: 'end_turn' } })
      }
    }
  })
`

function config(overrides: Partial<AcpProviderConfig> = {}): AcpProviderConfig {
  return {
    providerId: 'scripted',
    cliId: 'scripted',
    label: 'Scripted',
    logo: '',
    fallbackCommand: process.execPath,
    agentArgs: ['-e', AGENT],
    defaultModelId: 'model',
    defaultModeId: 'default',
    modes: [],
    modelProbe: 'none',
    features: { permissions: true, attachments: false, injection: false, sessionResume: true },
    extractModels: () => ({ models: [], currentModelId: 'model' }),
    ...overrides,
  }
}

function setup(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acp-protocol-'))
  const logPath = join(dir, 'methods.jsonl')
  const ctx = createRuntimeContext({ env: () => ({ ACP_LOG: logPath, ...env }) })
  const methods = () =>
    readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line) as LoggedCall)
  return { ctx, methods, cwd: dir }
}

interface LoggedCall {
  method: string
  sessionId?: string
  systemPrompt?: unknown
  meta?: unknown
  text?: string
}

const textOf = (parts: RuntimeStreamPart[]) =>
  parts.filter((part) => part.type === 'text-delta').map((part) => part.text).join('')

afterEach(() => {
  disposeAllAcpConnections()
  resetAcpAccountUsageForTests()
})

describe('permission requests with several options of one kind', () => {
  async function ask(answer: (approvalId: string, session: AcpRuntimeSession) => void) {
    const { ctx, cwd } = setup()
    const session = new AcpRuntimeSession({ cwd }, config(), ctx)
    const parts: RuntimeStreamPart[] = []
    try {
      for await (const part of session.send('ask')) {
        parts.push(part)
        if (part.type === 'tool-approval-request') answer(part.approvalId, session)
      }
    } finally {
      await session.close()
    }
    return parts
  }

  it('asks them as a question and answers with the option the user picked', async () => {
    const parts = await ask((approvalId, session) => {
      session.respond(approvalId, { type: 'allow', updatedInput: { answers: { choice: 'Blue' } } })
    })

    const call = parts.find((part) => part.type === 'tool-call')
    expect(call).toMatchObject({ toolCallId: 'q1', toolName: 'AskUserQuestion' })
    expect(JSON.parse(call?.type === 'tool-call' ? String(call.input) : '{}')).toEqual({
      questions: [{
        id: 'choice',
        question: 'Pick a color',
        header: 'Pick a color',
        options: [{ label: 'Red' }, { label: 'Blue' }, { label: 'Neither' }],
        multiSelect: false,
        allowOther: false,
      }],
    })
    // The agent got the answer, not "the first allow_once".
    expect(textOf(parts)).toBe('picked:blue')
    const results = parts.filter((part) => part.type === 'tool-result')
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ toolName: 'AskUserQuestion', output: { answers: { choice: 'Blue' } } })
  })

  it('maps Cancel to the reject option', async () => {
    const parts = await ask((approvalId, session) => session.respond(approvalId, { type: 'deny' }))
    expect(textOf(parts)).toBe('picked:none')
    expect(parts.find((part) => part.type === 'tool-result')).toMatchObject({ output: { answers: {} } })
  })
})

describe('restoring a conversation', () => {
  async function restore(env: Record<string, string>) {
    const { ctx, methods, cwd } = setup(env)
    const session = new AcpRuntimeSession({ cwd, resume: 'saved-session' }, config(), ctx)
    try {
      for await (const part of session.send('hello')) void part
    } finally {
      await session.close()
    }
    return methods().map((entry) => entry.method)
  }

  it('uses session/resume when the agent advertises it', async () => {
    const methods = await restore({ ACP_RESUME: '1' })
    expect(methods).toContain('session/resume')
    expect(methods).not.toContain('session/load')
    expect(methods).not.toContain('session/new')
  })

  it('falls back to session/load otherwise', async () => {
    const methods = await restore({})
    expect(methods).toContain('session/load')
    expect(methods).not.toContain('session/resume')
  })
})

describe('account usage through a slash command', () => {
  const withUsage = config({
    accountUsage: {
      command: '/usage',
      parse: (reply) => {
        const match = /(\d+)% left/.exec(reply)
        return match ? [{ group: 'All', label: 'Weekly', remainingPercent: Number(match[1]) }] : null
      },
    },
  })

  it('never starts the agent just to read it', async () => {
    expect(await getAcpAccountUsage(withUsage)).toBeNull()
  })

  it('waits for the reading of a probe that is already running', async () => {
    const { ctx } = setup()
    const probe = probeAcpModels(ctx, { ...withUsage, modelProbe: 'session' })
    const usage = await getAcpAccountUsage(withUsage)
    expect(usage?.buckets).toEqual([{ group: 'All', label: 'Weekly', remainingPercent: 42 }])
    await probe
  })

  it('has nothing once a probe ends without a reading', async () => {
    const { ctx } = setup()
    const broken = { ...withUsage, modelProbe: 'session' as const, agentArgs: ['-e', 'process.exit(1)'] }
    const probe = probeAcpModels(ctx, broken)
    expect(await getAcpAccountUsage(withUsage)).toBeNull()
    await probe
  })

  it('reads it on a session of its own while a conversation holds the agent', async () => {
    const { ctx, methods, cwd } = setup({ ACP_RESUME: '1' })
    const session = new AcpRuntimeSession({ cwd }, withUsage, ctx)
    try {
      for await (const part of session.send('hello')) void part
      const usage = await getAcpAccountUsage(withUsage)
      expect(usage?.buckets).toEqual([{ group: 'All', label: 'Weekly', remainingPercent: 42 }])

      const log = methods()
      const usagePrompt = log.find((entry) => entry.method === 'session/prompt' && entry.sessionId !== 'session-1')
      // Its own session, not the conversation's.
      expect(usagePrompt?.sessionId).toBe('session-2')
      // Served from cache inside the freshness window: no second command.
      await getAcpAccountUsage(withUsage)
      expect(methods().filter((entry) => entry.sessionId === 'session-2' && entry.method === 'session/prompt')).toHaveLength(1)
    } finally {
      await session.close()
    }
  })
})

describe('acpUsageToRuntime', () => {
  it('reads an agent that reports uncached input beside the cache (Antigravity, live numbers)', async () => {
    const { acpUsageToRuntime } = await import('./event-mapper.js')
    expect(acpUsageToRuntime({
      totalTokens: 29844, inputTokens: 4428, outputTokens: 130, thoughtTokens: 61, cachedReadTokens: 25286, cachedWriteTokens: 0,
    })).toEqual({
      inputTokens: 29714,
      outputTokens: 130,
      totalTokens: 29844,
      inputTokenDetails: { noCacheTokens: 4428, cacheReadTokens: 25286, cacheWriteTokens: 0 },
      outputTokenDetails: { textTokens: 69, reasoningTokens: 61 },
    })
  })

  it('reads an agent whose input already includes the cache', async () => {
    const { acpUsageToRuntime } = await import('./event-mapper.js')
    expect(acpUsageToRuntime({ totalTokens: 3100, inputTokens: 3000, outputTokens: 100, cachedReadTokens: 2500 })).toMatchObject({
      inputTokens: 3000,
      outputTokens: 100,
      inputTokenDetails: { noCacheTokens: 500, cacheReadTokens: 2500 },
    })
  })

  it('adds thought tokens the agent kept out of output', async () => {
    const { acpUsageToRuntime } = await import('./event-mapper.js')
    expect(acpUsageToRuntime({ totalTokens: 160, inputTokens: 100, outputTokens: 40, thoughtTokens: 20 })).toMatchObject({
      outputTokens: 60,
      outputTokenDetails: { textTokens: 40, reasoningTokens: 20 },
    })
  })
})

describe('session instructions', () => {
  async function run(env: Record<string, string>, overrides: Partial<AcpProviderConfig> = {}, resume?: string) {
    const { ctx, methods, cwd } = setup(env)
    const session = new AcpRuntimeSession({ cwd, instructions: 'You are Luna.', ...(resume ? { resume } : {}) }, config(overrides), ctx)
    try {
      for await (const part of session.send('hello')) void part
      return { log: methods(), mcp: await session.native.mcp.list() }
    } finally {
      await session.close()
    }
  }

  it('sends them as the standard system prompt when the agent takes one', async () => {
    const { log } = await run({ ACP_SYSTEM_PROMPT: '1' })
    expect(log.find((entry) => entry.method === 'session/new')?.systemPrompt).toEqual({
      mode: 'append',
      content: [{ type: 'text', text: 'You are Luna.' }],
    })
    expect(log.find((entry) => entry.method === 'session/prompt')?.text).toBe('hello')
  })

  it('sends them again on resume', async () => {
    const { log } = await run({ ACP_SYSTEM_PROMPT: '1', ACP_RESUME: '1' }, {}, 'saved')
    expect(log.find((entry) => entry.method === 'session/resume')?.systemPrompt).toMatchObject({ mode: 'append' })
  })

  it('uses the provider _meta for agents that predate the standard field', async () => {
    const { log } = await run({}, { systemPromptMeta: (text) => ({ vendor: { systemPrompt: { append: text } } }) })
    const created = log.find((entry) => entry.method === 'session/new')
    expect(created?.systemPrompt).toBeUndefined()
    expect(created?.meta).toEqual({ vendor: { systemPrompt: { append: 'You are Luna.' } } })
    expect(log.find((entry) => entry.method === 'session/prompt')?.text).toBe('hello')
  })

  it('falls back to a first-prompt preamble otherwise', async () => {
    const { log } = await run({}, { systemPromptMeta: () => undefined })
    expect(log.find((entry) => entry.method === 'session/new')?.systemPrompt).toBeUndefined()
    const text = log.find((entry) => entry.method === 'session/prompt')?.text ?? ''
    expect(text).toContain('You are Luna.')
    expect(text).toContain('hello')
  })
})

describe('MCP servers in the Session panel', () => {
  it('lists what was handed to the agent, as configured', async () => {
    const { ctx, cwd } = setup()
    const session = new AcpRuntimeSession({
      cwd,
      mcpServers: { operon: { command: 'node', args: ['mcp.js'] }, docs: { type: 'http', url: 'http://localhost/mcp' } },
    }, config(), ctx)
    try {
      await expect(session.native.mcp.list()).rejects.toThrow(/No active session/)
      for await (const part of session.send('hello')) void part
      expect(await session.native.mcp.list()).toEqual([
        { name: 'operon', status: 'configured', transport: 'stdio' },
        { name: 'docs', status: 'configured', transport: 'http' },
      ])
    } finally {
      await session.close()
    }
  })
})
