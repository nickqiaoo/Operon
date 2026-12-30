import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRuntimeContext } from '../../context.js'
import type { AgentInput, RuntimeStreamPart } from '../../types.js'
import { RuntimeInjectionUnavailableError } from '../../types.js'
import { ANTIGRAVITY_CONFIG } from '../antigravity/config.js'
import { CURSOR_CONFIG } from '../cursor/config.js'
import { GROK_CONFIG } from '../grok/config.js'
import { KIMI_CONFIG } from '../kimi/config.js'
import { disposeAllAcpConnections } from './connection-registry.js'
import { buildAcpDescriptor } from './discovery.js'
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
  let activePromptId = null
  let activeSessionId = null
  let steerMode = null
  let steeredTexts = []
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
      clientCapabilities: params?.clientCapabilities,
      systemPrompt: params?.systemPrompt,
      modeId: params?.modeId,
      meta: params?._meta,
      text: params?.prompt?.map((block) => block.text).join(''),
    })
    if (method === 'initialize') {
      const sessionCapabilities = {
        ...(process.env.ACP_RESUME ? { resume: {} } : {}),
        ...(process.env.ACP_CLOSE ? { close: {} } : {}),
        ...(process.env.ACP_SYSTEM_PROMPT ? { systemPrompt: {} } : {}),
      }
      send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities } } })
    } else if (method === 'session/new' && process.env.ACP_AUTH_FILE && !fs.existsSync(process.env.ACP_AUTH_FILE)) {
      send({ id, error: { code: -32000, message: 'Authentication required' } })
    } else if (method === '_test/context') {
      send({ id, result: { used: 42, sessionId: params.sessionId } })
    } else if (method === 'session/close') {
      send({ id, result: {} })
    } else if (method === 'session/set_mode') {
      send({ id, result: {} })
    } else if (method === 'session/new') {
      send({ id, result: { sessionId: 'session-' + ++sessions } })
    } else if (method === 'session/load' || method === 'session/resume') {
      send({ id, result: {} })
    } else if (method === 'session/cancel') {
      if (activePromptId != null) {
        const cancelledId = activePromptId
        activePromptId = null
        send({ id: cancelledId, result: { stopReason: 'cancelled' } })
      }
    } else if (method === '_test/interject') {
      // Vendor steering: the running prompt goes on and reads the message itself.
      if (steerMode === 'interject-refused') {
        send({ id, error: { code: -32601, message: 'Method not found' } })
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ':finished' } })
        send({ id: activePromptId, result: { stopReason: 'end_turn' } })
      } else if (steerMode === 'interject') {
        send({ id, result: {} })
        update(params.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Run sleep', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'tool-ok' } }] })
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after:' + params.text } })
        send({ id: activePromptId, result: { stopReason: 'end_turn', usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 } } })
      } else if (steerMode === 'interject-late') {
        // The prompt ends before the agent even answers; the message gets a turn of its own.
        send({ id: activePromptId, result: { stopReason: 'end_turn', usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 } } })
        setTimeout(() => {
          send({ id, result: {} })
          setTimeout(() => {
            send({ method: '_test/own-turn', params: { sessionId: params.sessionId, type: 'started', id: 'own-1' } })
            update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'own:' + params.text } })
            send({ method: '_test/own-turn', params: { sessionId: params.sessionId, type: 'ended', id: 'own-1', stopReason: 'end_turn' } })
          }, 20)
        }, 20)
      }
      activePromptId = null
    } else if (method === 'session/prompt') {
      const text = params.prompt.map((block) => block.text).join('')
      if (activePromptId != null) {
        if (steerMode === 'handoff') {
          const prev = activePromptId
          activePromptId = id
          steeredTexts.push(text)
          const partialUsage = steeredTexts.length === 1
            ? { inputTokens: 80, outputTokens: 20, totalTokens: 100 }
            : undefined
          send({ id: prev, result: { stopReason: 'end_turn', ...(partialUsage ? { usage: partialUsage } : {}) } })
          if (steeredTexts.length >= Number(process.env.ACP_STEER_FINISH_AFTER || '2')) {
            setTimeout(() => {
              if (activePromptId !== id) return
              update(activeSessionId, { sessionUpdate: 'tool_call_update', toolCallId: 't1', title: 'Run sleep', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'tool-ok' } }] })
              update(activeSessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after:' + steeredTexts.join('+') } })
              activePromptId = null
              send({ id, result: { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } } })
            }, 10)
          }
          return
        }
        if (steerMode === 'early-ack') {
          steeredTexts.push(text)
          // Acknowledge the steer prompt immediately while prompt #1 keeps owning the turn.
          send({ id, result: { stopReason: 'end_turn' } })
          setTimeout(() => {
            if (activePromptId == null) return
            update(activeSessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ack:' + steeredTexts.join('+') } })
            const owner = activePromptId
            activePromptId = null
            send({ id: owner, result: { stopReason: 'end_turn', usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 } } })
          }, 15)
          return
        }
        if (steerMode === 'late-reject') {
          const owner = activePromptId
          setTimeout(() => {
            send({ id, error: { code: -32000, message: 'too busy' } })
            setTimeout(() => {
              activePromptId = null
              steerMode = null
              send({ id: owner, result: { stopReason: 'end_turn' } })
            }, 20)
          }, 1100)
          return
        }
        if (steerMode === 'reject') {
          send({ id, error: { code: -32000, message: 'turn.agent_busy' } })
          setTimeout(() => {
            if (activePromptId == null) return
            update(activeSessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ':finished' } })
            const owner = activePromptId
            activePromptId = null
            send({ id: owner, result: { stopReason: 'end_turn' } })
          }, 15)
          return
        }
      }
      if (text.startsWith('steer:')) {
        steerMode = text.slice('steer:'.length)
        steeredTexts = []
        activePromptId = id
        activeSessionId = params.sessionId
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'before' } })
        if (steerMode === 'handoff' || steerMode === 'interject') {
          update(params.sessionId, { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run sleep', status: 'in_progress', rawInput: { cmd: 'sleep 3' } })
        }
        return
      }
      if (text === 'retry') {
        const retry = (state) => send({ method: '_test/retry', params: { sessionId: params.sessionId, ...state } })
        // Retries are seconds apart in practice; the SDK does not keep vendor
        // notifications in line with session/update ones sent back to back.
        retry({ attempt: 1, max: 5, reason: 'tls handshake eof' })
        setTimeout(() => retry({ attempt: 2, max: 5 }), 15)
        setTimeout(() => {
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answered' } })
          send({ id, result: { stopReason: 'end_turn' } })
        }, 30)
        return
      }
      if (text === 'elicit') {
        update(params.sessionId, {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_ask',
          title: 'Run ask_question',
          status: 'in_progress',
          rawInput: { questions: [{ question: 'Scope?' }] },
        })
        const requestId = nextRequest++
        waiting.set(requestId, (result) => {
          update(params.sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'call_ask', title: 'Run ask_question', status: 'completed' })
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'elicit:' + JSON.stringify(result) } })
          send({ id, result: { stopReason: 'end_turn' } })
        })
        send({
          id: requestId,
          method: 'elicitation/create',
          params: {
            sessionId: params.sessionId,
            toolCallId: 'call_ask',
            mode: 'form',
            message: 'The agent has 2 questions.',
            requestedSchema: {
              type: 'object',
              properties: {
                q1: { type: 'string', title: 'Scope?', oneOf: [{ const: '1', title: 'New 14' }, { const: '2', title: 'All 18' }] },
                q1_other: { type: 'string', title: 'Other' },
                q2: { type: 'array', title: 'Tags?', items: { anyOf: [{ const: 'a', title: 'Tech' }, { const: 'b', title: 'Casual' }] } },
                q2_other: { type: 'string', title: 'Other' },
              },
            },
          },
        })
        return
      }
      if (text === 'ask') {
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
    readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as LoggedCall)
  return { ctx, methods, cwd: dir }
}

interface LoggedCall {
  method: string
  sessionId?: string
  clientCapabilities?: Record<string, unknown>
  systemPrompt?: unknown
  modeId?: string
  meta?: unknown
  text?: string
}

const textOf = (parts: RuntimeStreamPart[]) =>
  parts
    .filter((part) => part.type === 'text-delta')
    .map((part) => part.text)
    .join('')

afterEach(() => {
  disposeAllAcpConnections()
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
      questions: [
        {
          id: 'choice',
          question: 'Pick a color',
          header: 'Pick a color',
          options: [{ label: 'Red' }, { label: 'Blue' }, { label: 'Neither' }],
          multiSelect: false,
          allowOther: false,
        },
      ],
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

describe('form elicitations (elicitation/create)', () => {
  async function elicit(
    answer: (approvalId: string, session: AcpRuntimeSession) => void,
    overrides: Partial<AcpProviderConfig> = {},
    sessionMode?: string,
  ) {
    const { ctx, methods, cwd } = setup()
    const session = new AcpRuntimeSession(
      { cwd, ...(sessionMode ? { mode: sessionMode } : {}) },
      config(overrides),
      ctx,
    )
    const parts: RuntimeStreamPart[] = []
    try {
      for await (const part of session.send('elicit')) {
        parts.push(part)
        if (part.type === 'tool-approval-request') answer(part.approvalId, session)
      }
    } finally {
      await session.close()
    }
    return { parts, methods }
  }

  it('advertises form elicitation support and round-trips structured answers (even in Bypass mode)', async () => {
    const { parts, methods } = await elicit(
      (approvalId, session) => {
        session.respond(approvalId, {
          type: 'allow',
          updatedInput: { answers: { q1: 'Custom scope', q2: 'Tech, Casual' } },
        })
      },
      { hostBypassMode: { id: 'bypassPermissions', name: 'Bypass', description: 'Bypass' } },
      'bypassPermissions',
    )

    const init = methods().find((entry) => entry.method === 'initialize')
    expect(init?.clientCapabilities).toMatchObject({ elicitation: { form: {} } })

    const askCall = parts.find((part) => part.type === 'tool-call' && part.toolName === 'AskUserQuestion')
    expect(askCall).toMatchObject({ toolCallId: 'call_ask:elicitation', toolName: 'AskUserQuestion' })
    expect(JSON.parse(askCall?.type === 'tool-call' ? String(askCall.input) : '{}')).toEqual({
      questions: [
        {
          id: 'q1',
          question: 'Scope?',
          header: 'Scope?',
          type: 'choice',
          options: [{ label: 'New 14' }, { label: 'All 18' }],
          multiSelect: false,
          allowOther: true,
        },
        {
          id: 'q2',
          question: 'Tags?',
          header: 'Tags?',
          type: 'choice',
          options: [{ label: 'Tech' }, { label: 'Casual' }],
          multiSelect: true,
          allowOther: true,
        },
      ],
    })
    expect(textOf(parts)).toBe('elicit:{"action":"accept","content":{"q1_other":"Custom scope","q2":["a","b"]}}')
    expect(parts.find((part) => part.type === 'tool-result' && part.toolName === 'AskUserQuestion')).toMatchObject({
      output: { answers: { q1: 'Custom scope', q2: 'Tech, Casual' } },
    })
  })

  it('lists the question once when the agent also reports its question tool', async () => {
    const { parts } = await elicit(
      (approvalId, session) => {
        session.respond(approvalId, { type: 'allow', updatedInput: { answers: { q1: 'New 14' } } })
      },
      { questionToolTitle: 'Run ask_question' },
    )
    const calls = parts.filter((part) => part.type === 'tool-call')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ toolCallId: 'call_ask', toolName: 'AskUserQuestion' })
    expect(parts.filter((part) => part.type === 'tool-input-start')).toHaveLength(1)
    const results = parts.filter((part) => part.type === 'tool-result')
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ toolCallId: 'call_ask', output: { answers: { q1: 'New 14' } } })
  })

  it('maps Cancel to action: cancel', async () => {
    const { parts } = await elicit((approvalId, session) => session.respond(approvalId, { type: 'deny' }))
    expect(textOf(parts)).toBe('elicit:{"action":"cancel"}')
    expect(parts.find((part) => part.type === 'tool-result' && part.toolName === 'AskUserQuestion')).toMatchObject({
      output: { answers: {} },
    })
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

describe('signing in between messages', () => {
  it('says so, and works once signed in without a new session object', async () => {
    const authFile = join(mkdtempSync(join(tmpdir(), 'acp-auth-')), 'signed-in')
    const { ctx, cwd } = setup({ ACP_AUTH_FILE: authFile })
    const session = new AcpRuntimeSession({ cwd }, config(), ctx)
    const send = async () => {
      for await (const part of session.send('hello')) void part
    }
    try {
      await expect(send()).rejects.toThrow('Scripted is not signed in')
      writeFileSync(authFile, '')
      await expect(send()).resolves.toBeUndefined()
    } finally {
      await session.close()
    }
  })
})

describe('closing a conversation', () => {
  // A second conversation keeps the shared process alive to read the close.
  async function closeOne(env: Record<string, string>) {
    const { ctx, methods, cwd } = setup(env)
    const [first, second] = [0, 1].map(() => new AcpRuntimeSession({ cwd }, config(), ctx))
    for await (const part of first.send('hello')) void part
    for await (const part of second.send('hello')) void part
    await first.close()
    // Round trip on the same pipe: the close was written before it.
    for await (const part of second.send('again')) void part
    await second.close()
    return methods()
      .filter((entry) => entry.method === 'session/close')
      .map((entry) => entry.sessionId)
  }

  it('closes its session when the agent can', async () => {
    expect(await closeOne({ ACP_CLOSE: '1' })).toEqual(['session-1'])
  })

  it('sends nothing to an agent that cannot', async () => {
    expect(await closeOne({})).toEqual([])
  })
})

describe('mode ids the agent has renamed', () => {
  it('maps a saved id, at connect and on a later switch', async () => {
    const { ctx, methods, cwd } = setup()
    const session = new AcpRuntimeSession(
      { cwd, mode: 'old-edit' },
      config({ modeAliases: { 'old-edit': 'edit', 'old-all': 'all' } }),
      ctx,
    )
    try {
      for await (const part of session.send('hello')) void part
      await session.set({ mode: 'old-all' })
      expect(
        methods()
          .filter((entry) => entry.method === 'session/set_mode')
          .map((entry) => entry.modeId),
      ).toEqual(['edit', 'all'])
    } finally {
      await session.close()
    }
  })
})

describe('acpUsageToRuntime', () => {
  it('reads an agent that reports uncached input beside the cache (Antigravity, live numbers)', async () => {
    const { acpUsageToRuntime } = await import('./event-mapper.js')
    expect(
      acpUsageToRuntime({
        totalTokens: 29844,
        inputTokens: 4428,
        outputTokens: 130,
        thoughtTokens: 61,
        cachedReadTokens: 25286,
        cachedWriteTokens: 0,
      }),
    ).toEqual({
      inputTokens: 29714,
      outputTokens: 130,
      totalTokens: 29844,
      inputTokenDetails: { noCacheTokens: 4428, cacheReadTokens: 25286, cacheWriteTokens: 0 },
      outputTokenDetails: { textTokens: 69, reasoningTokens: 61 },
    })
  })

  it('reads an agent whose input already includes the cache', async () => {
    const { acpUsageToRuntime } = await import('./event-mapper.js')
    expect(
      acpUsageToRuntime({ totalTokens: 3100, inputTokens: 3000, outputTokens: 100, cachedReadTokens: 2500 }),
    ).toMatchObject({
      inputTokens: 3000,
      outputTokens: 100,
      inputTokenDetails: { noCacheTokens: 500, cacheReadTokens: 2500 },
    })
  })

  it('adds thought tokens the agent kept out of output', async () => {
    const { acpUsageToRuntime } = await import('./event-mapper.js')
    expect(
      acpUsageToRuntime({ totalTokens: 160, inputTokens: 100, outputTokens: 40, thoughtTokens: 20 }),
    ).toMatchObject({
      outputTokens: 60,
      outputTokenDetails: { textTokens: 40, reasoningTokens: 20 },
    })
  })
})

describe('session instructions', () => {
  async function run(env: Record<string, string>, overrides: Partial<AcpProviderConfig> = {}, resume?: string) {
    const { ctx, methods, cwd } = setup(env)
    const session = new AcpRuntimeSession(
      { cwd, instructions: 'You are Luna.', ...(resume ? { resume } : {}) },
      config(overrides),
      ctx,
    )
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
    const session = new AcpRuntimeSession(
      {
        cwd,
        mcpServers: {
          operon: { command: 'node', args: ['mcp.js'] },
          docs: { type: 'http', url: 'http://localhost/mcp' },
        },
      },
      config(),
      ctx,
    )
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

describe('mid-turn steering over ACP', () => {
  const steerConfig = (overrides: Partial<AcpProviderConfig> = {}) =>
    config({
      features: { permissions: true, attachments: true, injection: true, steer: true, sessionResume: true },
      steering: {},
      ...overrides,
    })

  const interjecting = () =>
    steerConfig({
      steering: {
        deliver: async (request, message) => {
          await request('_test/interject', message)
        },
        ownTurn: (method, params) =>
          method !== '_test/own-turn' || typeof params.id !== 'string'
            ? undefined
            : params.type === 'started'
              ? { type: 'started', id: params.id }
              : { type: 'ended', id: params.id, stopReason: 'end_turn' },
      },
    })

  /** Run a turn, steering once when its first 'before' text shows up. */
  async function steerOnce(cfg: AcpProviderConfig, prompt: string, input: AgentInput, env?: Record<string, string>) {
    const { ctx, methods, cwd } = setup(env)
    const session = new AcpRuntimeSession({ cwd }, cfg, ctx)
    const parts: RuntimeStreamPart[] = []
    let steered = false
    let receipt: Awaited<ReturnType<NonNullable<typeof session.steer>>> | undefined
    let steerError: unknown
    try {
      for await (const part of session.send(prompt)) {
        parts.push(part)
        if (steered || part.type !== 'text-delta' || !part.text.includes('before')) continue
        steered = true
        await session.steer!(input, { id: 's-1' }).then(
          (r) => {
            receipt = r
          },
          (error: unknown) => {
            steerError = error
          },
        )
      }
    } finally {
      await session.close()
    }
    return { parts, methods, receipt, steerError }
  }
  const injected = (parts: RuntimeStreamPart[]) => parts.filter((part) => part.type === 'injected-input')

  it('omits steer on providers that do not declare steer support', () => {
    const { ctx, cwd } = setup()
    const plain = new AcpRuntimeSession({ cwd }, config(), ctx)
    expect(plain.steer).toBeUndefined()
    expect(plain.inject).toBeUndefined()

    const steerable = new AcpRuntimeSession({ cwd }, steerConfig(), ctx)
    expect(typeof steerable.steer).toBe('function')
    expect(typeof steerable.inject).toBe('function')
  })

  it('rejects steering when no turn is active', async () => {
    const { ctx, cwd } = setup()
    const session = new AcpRuntimeSession({ cwd }, steerConfig(), ctx)
    try {
      await expect(session.steer!('too early')).rejects.toBeInstanceOf(RuntimeInjectionUnavailableError)
      for await (const part of session.send('hello')) void part
      await expect(session.steer!('too late')).rejects.toBeInstanceOf(RuntimeInjectionUnavailableError)
    } finally {
      await session.close()
    }
  })

  it('keeps the stream open across Antigravity-style prompt handoffs and sums usage', async () => {
    const { ctx, cwd } = setup({ ACP_STEER_FINISH_AFTER: '2' })
    const session = new AcpRuntimeSession({ cwd }, steerConfig(), ctx)
    const parts: RuntimeStreamPart[] = []
    let steered = false
    let receipts: Array<Awaited<ReturnType<NonNullable<typeof session.steer>>>> = []
    try {
      for await (const part of session.send('steer:handoff')) {
        parts.push(part)
        if (!steered && part.type === 'text-delta' && part.text === 'before') {
          steered = true
          const r1 = await session.steer!('MANGO', { id: 's-1' })
          const r2 = await session.steer!('KIWI', { id: 's-2' })
          receipts = [r1, r2]
        }
      }
    } finally {
      await session.close()
    }

    expect(receipts).toEqual([
      { delivery: 'accepted', mode: 'steer', id: 's-1' },
      { delivery: 'accepted', mode: 'steer', id: 's-2' },
    ])
    expect(textOf(parts)).toBe('beforeafter:MANGO+KIWI')
    // Ongoing tool call from before the steer finishes cleanly rather than cancelling.
    expect(parts.filter((part) => part.type === 'tool-result')).toHaveLength(1)
    expect(parts.filter((part) => part.type === 'tool-error')).toHaveLength(0)
    expect(parts.filter((part) => part.type === 'finish-step')).toHaveLength(1)
    expect(parts.filter((part) => part.type === 'finish')).toHaveLength(1)
    expect(parts.find((part) => part.type === 'finish-step')).toMatchObject({
      usage: { inputTokens: 180, outputTokens: 70, totalTokens: 250 },
    })
  })

  it('handles an agent that answers the steer prompt at once', async () => {
    const { parts, receipt } = await steerOnce(steerConfig(), 'steer:early-ack', 'Focus on tests')
    expect(receipt).toEqual({ delivery: 'accepted', mode: 'steer', id: 's-1' })
    expect(textOf(parts)).toBe('beforeack:Focus on tests')
    expect(parts.filter((part) => part.type === 'finish')).toHaveLength(1)
  })

  it('marks where the model read the message, after the tool it was running', async () => {
    for (const [cfg, prompt, env] of [
      [steerConfig(), 'steer:handoff', { ACP_STEER_FINISH_AFTER: '1' }],
      [interjecting(), 'steer:interject', {}],
    ] as const) {
      const { parts, receipt } = await steerOnce(cfg, prompt, 'MANGO', env)
      expect(receipt).toEqual({ delivery: 'accepted', mode: 'steer', id: 's-1' })
      expect(injected(parts)).toEqual([{ type: 'injected-input', id: 's-1', text: 'MANGO' }])
      const at = (type: string) => parts.findIndex((part) => part.type === type)
      expect(at('tool-result')).toBeGreaterThan(-1)
      expect(at('injected-input')).toBeGreaterThan(at('tool-result'))
      expect(textOf(parts.slice(at('injected-input')))).toBe('after:MANGO')
      expect(parts.filter((part) => part.type === 'finish')).toHaveLength(1)
    }
  })

  it('steers through the agent’s own method without a second prompt', async () => {
    const { methods, parts } = await steerOnce(interjecting(), 'steer:interject', 'MANGO')
    expect(methods().filter((entry) => entry.method === 'session/prompt')).toHaveLength(1)
    expect(parts.filter((part) => part.type === 'tool-error')).toHaveLength(0)
  })

  it('stays open for the turn an agent starts itself when the message came too late', async () => {
    const { parts, receipt } = await steerOnce(interjecting(), 'steer:interject-late', 'MANGO')
    expect(receipt?.mode).toBe('steer')
    expect(textOf(parts)).toBe('beforeown:MANGO')
    expect(parts.filter((part) => part.type === 'finish')).toHaveLength(1)
    expect(parts.find((part) => part.type === 'finish')).toMatchObject({ totalUsage: { totalTokens: 50 } })
  })

  it('an agent without its steering method refuses, and the turn goes on', async () => {
    const { parts, steerError } = await steerOnce(interjecting(), 'steer:interject-refused', 'MANGO')
    expect(steerError).toBeInstanceOf(RuntimeInjectionUnavailableError)
    expect(textOf(parts)).toBe('before:finished')
    expect(injected(parts)).toEqual([])
  })

  it('queues images behind a turn the agent can only steer with text', async () => {
    const { ctx, methods, cwd } = setup()
    const session = new AcpRuntimeSession({ cwd }, interjecting(), ctx)
    const image: AgentInput = [
      { type: 'text', text: 'look' },
      { type: 'image', image: 'aGk=', mediaType: 'image/png' },
    ]
    let receipt: Awaited<ReturnType<NonNullable<typeof session.steer>>> | undefined
    try {
      for await (const part of session.send('steer:interject')) {
        if (receipt || part.type !== 'text-delta' || part.text !== 'before') continue
        receipt = await session.steer!(image, { id: 's-1' })
        session.abort()
      }
    } finally {
      await session.close()
    }
    expect(receipt).toEqual({ delivery: 'accepted', mode: 'followup', id: 's-1' })
    expect(methods().some((entry) => entry.method === '_test/interject')).toBe(false)
  })

  it('runs a steer refused late after the turn instead of losing it', async () => {
    const { parts, receipt, methods } = await steerOnce(steerConfig(), 'steer:late-reject', 'hello')
    expect(receipt?.mode).toBe('steer')
    expect(
      methods()
        .filter((entry) => entry.method === 'session/prompt')
        .map((entry) => entry.text),
    ).toEqual(['steer:late-reject', 'hello', 'hello'])
    expect(injected(parts)).toEqual([{ type: 'injected-input', id: 's-1', text: 'hello' }])
    expect(parts.filter((part) => part.type === 'error')).toHaveLength(0)
    expect(parts.filter((part) => part.type === 'finish')).toHaveLength(1)
  })

  it('surfaces an immediate steer rejection without breaking the running turn', async () => {
    const { ctx, cwd } = setup()
    const session = new AcpRuntimeSession({ cwd }, steerConfig(), ctx)
    const parts: RuntimeStreamPart[] = []
    let steered = false
    let steerError: unknown
    try {
      for await (const part of session.send('steer:reject')) {
        parts.push(part)
        if (!steered && part.type === 'text-delta' && part.text === 'before') {
          steered = true
          try {
            await session.steer!('rejected')
          } catch (error) {
            steerError = error
          }
        }
      }
    } finally {
      await session.close()
    }

    // A definite refusal: the host may retry it, or queue it behind the turn.
    expect(steerError).toBeInstanceOf(RuntimeInjectionUnavailableError)
    expect((steerError as Error).message).toContain('turn.agent_busy')
    expect(textOf(parts)).toBe('before:finished')
    expect(parts.filter((part) => part.type === 'error')).toHaveLength(0)
    expect(parts.filter((part) => part.type === 'finish')).toHaveLength(1)
  })

  it('aborts cleanly after a mid-turn steer handoff', async () => {
    const { ctx, methods, cwd } = setup({ ACP_STEER_FINISH_AFTER: '99' })
    const session = new AcpRuntimeSession({ cwd }, steerConfig(), ctx)
    const parts: RuntimeStreamPart[] = []
    let steered = false
    try {
      for await (const part of session.send('steer:handoff')) {
        parts.push(part)
        if (!steered && part.type === 'text-delta' && part.text === 'before') {
          steered = true
          await session.steer!('keep going')
          session.abort()
          await expect(session.steer!('after abort')).rejects.toBeInstanceOf(RuntimeInjectionUnavailableError)
        }
      }
    } finally {
      await session.close()
    }

    expect(methods().some((entry) => entry.method === 'session/cancel')).toBe(true)
    expect(parts.find((part) => part.type === 'finish')).toMatchObject({ rawFinishReason: 'cancelled' })
  })

  it('publishes steer feature flags only for Antigravity and Grok descriptors', () => {
    const descriptorOf = (cfg: AcpProviderConfig) =>
      buildAcpDescriptor(cfg, { models: [], currentModelId: cfg.defaultModelId, currentModeId: cfg.defaultModeId })

    expect(descriptorOf(ANTIGRAVITY_CONFIG).features).toMatchObject({ injection: true, steer: true, followup: true })
    expect(descriptorOf(GROK_CONFIG).features).toMatchObject({ injection: true, steer: true, followup: true })
    expect(descriptorOf(CURSOR_CONFIG).features).toMatchObject({ injection: false, steer: false, followup: true })
    expect(descriptorOf(KIMI_CONFIG).features).toMatchObject({ injection: false, steer: false, followup: true })
  })
})

describe('the agent retrying a model request', () => {
  const retryConfig = config({
    retryState: (method, params) =>
      method === '_test/retry'
        ? {
            attempt: params.attempt as number,
            maxAttempts: params.max as number,
            ...(typeof params.reason === 'string' ? { reason: params.reason } : {}),
          }
        : undefined,
  })

  it('shows each attempt as the live retry status, and clears it once the model answers', async () => {
    const { ctx, cwd } = setup()
    const session = new AcpRuntimeSession({ cwd, mcpServers: {} }, retryConfig, ctx)
    const parts: RuntimeStreamPart[] = []
    for await (const part of session.send('retry')) parts.push(part)

    const retries = parts.flatMap((part) =>
      part.type === 'message-metadata' && part.metadata && typeof part.metadata === 'object' && 'retry' in part.metadata
        ? [(part.metadata as { retry: unknown }).retry]
        : [],
    )
    expect(retries).toEqual([
      expect.objectContaining({ attempt: 1, maxAttempts: 5, reason: 'tls handshake eof', retryAt: expect.any(Number) }),
      expect.objectContaining({ attempt: 2, maxAttempts: 5 }),
      null,
    ])
    // Cleared before the answer streams, not after it.
    const cleared = parts.findIndex(
      (part) => part.type === 'message-metadata' && (part.metadata as { retry?: unknown }).retry === null,
    )
    expect(cleared).toBeLessThan(parts.findIndex((part) => part.type === 'text-delta'))
    expect(textOf(parts)).toBe('answered')
    await session.close()
  })
})

describe('context usage from the agent', () => {
  it('asks through the provider hook on the live session, and declares the feature', async () => {
    const { ctx, cwd } = setup()
    const withContext = config({
      async contextUsage(request, { sessionId, modelId }) {
        const reply = (await request('_test/context', { sessionId })) as { used: number; sessionId: string }
        return {
          categories: [{ name: reply.sessionId, tokens: reply.used, color: '', kind: 'used' }],
          totalTokens: reply.used,
          maxTokens: 100,
          rawMaxTokens: 100,
          percentage: reply.used,
          model: modelId,
          memoryFiles: [],
          isAutoCompactEnabled: false,
          apiUsage: null,
        }
      },
    })
    expect(
      buildAcpDescriptor(withContext, { models: [], currentModelId: 'model', currentModeId: 'default' }).features
        .contextUsage,
    ).toBe(true)
    expect(
      buildAcpDescriptor(config(), { models: [], currentModelId: 'model', currentModeId: 'default' }).features
        .contextUsage,
    ).toBeUndefined()

    const session = new AcpRuntimeSession({ cwd, mcpServers: {} }, withContext, ctx)
    // Nothing to ask before the session exists.
    expect(await session.contextUsage()).toBeNull()
    for await (const _ of session.send('hello')) {
      /* drain */
    }
    const usage = await session.contextUsage()
    expect(usage?.totalTokens).toBe(42)
    expect(usage?.categories[0]?.name).toBe('session-1')
    expect(usage?.model).toBe('model')
    await session.close()
  })
})
