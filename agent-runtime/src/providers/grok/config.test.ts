import { describe, expect, it } from 'vitest'
import { GROK_CONFIG, grokRetryState, parseGrokContextUsage } from './config.js'

describe('GROK_CONFIG.parseUsage', () => {
  // The real `_meta` shape captured from a grok ACP `prompt` response.
  const promptMeta = {
    sessionId: 'abc',
    totalTokens: 16035,
    inputTokens: 16006,
    outputTokens: 28,
    cachedReadTokens: 11264,
    reasoningTokens: 23,
    usage: {
      inputTokens: 16006,
      outputTokens: 28,
      totalTokens: 16034,
      cachedReadTokens: 11264,
      reasoningTokens: 23,
      modelCalls: 1,
      numTurns: 1,
    },
  }

  it('maps the nested usage object onto the AI-SDK usage shape', () => {
    const usage = GROK_CONFIG.parseUsage?.(promptMeta)
    expect(usage).toBeDefined()
    expect(usage?.inputTokens).toBe(16006)
    expect(usage?.outputTokens).toBe(28)
    expect(usage?.totalTokens).toBe(16034)
    expect(usage?.inputTokenDetails.cacheReadTokens).toBe(11264)
    expect(usage?.inputTokenDetails.noCacheTokens).toBe(16006 - 11264)
    expect(usage?.outputTokenDetails.reasoningTokens).toBe(23)
  })

  it('falls back to flat _meta counters when there is no nested usage', () => {
    const usage = GROK_CONFIG.parseUsage?.({ totalTokens: 500, inputTokens: 480, outputTokens: 20 })
    expect(usage?.inputTokens).toBe(480)
    expect(usage?.outputTokens).toBe(20)
    expect(usage?.totalTokens).toBe(500)
  })

  it('derives totalTokens from input+output when the counter is absent', () => {
    const usage = GROK_CONFIG.parseUsage?.({ usage: { inputTokens: 480, outputTokens: 20 } })
    expect(usage?.totalTokens).toBe(500)
  })

  it('returns undefined when _meta carries no usage', () => {
    expect(GROK_CONFIG.parseUsage?.(undefined)).toBeUndefined()
    expect(GROK_CONFIG.parseUsage?.({ sessionId: 'x' })).toBeUndefined()
  })

  it('reads the context gauge, and only from a real reading', () => {
    expect(GROK_CONFIG.parseContextTokens?.({ totalTokens: 14_986 })).toBe(14_986)
    expect(GROK_CONFIG.parseContextTokens?.(undefined)).toBeUndefined()
    expect(GROK_CONFIG.parseContextTokens?.({ eventId: 'x' })).toBeUndefined()
    expect(GROK_CONFIG.parseContextTokens?.({ totalTokens: 0 })).toBeUndefined()
  })

  it('reads each model context window off the entry _meta', () => {
    const { models } = GROK_CONFIG.extractModels({
      initialize: {
        _meta: {
          modelState: {
            currentModelId: 'grok-4.5',
            availableModels: [
              { modelId: 'grok-4.5', name: 'Grok 4.5', _meta: { totalContextTokens: 500_000 } },
              { modelId: 'grok-composer-2.5-fast', name: 'Composer 2.5', _meta: { totalContextTokens: 200_000 } },
              { modelId: 'grok-no-window', name: 'No Window' },
            ],
          },
        },
      },
      session: null,
    } as never)

    expect(models.map((m) => [m.id, m.contextWindow])).toEqual([
      ['grok-4.5', 500_000],
      ['grok-composer-2.5-fast', 200_000],
      ['grok-no-window', undefined],
    ])
  })

  it('reads per-model effort limits from the session response', () => {
    const result = GROK_CONFIG.extractModels({
      initialize: null,
      session: {
        sessionId: 's',
        models: {
          currentModelId: 'grok-4.7',
          availableModels: [
            {
              modelId: 'grok-4.7',
              name: 'Grok 4.7',
              _meta: { reasoningEfforts: [{ value: 'xhigh' }, { value: 'high' }] },
            },
            {
              modelId: 'grok-4.5',
              name: 'Grok 4.5',
              _meta: { reasoningEfforts: [{ value: 'high' }, { value: 'low' }] },
            },
          ],
        },
      },
      commands: null,
    })
    expect(result.models.map((model) => model.supportedEffortLevels)).toEqual([
      ['xhigh', 'high'],
      ['high', 'low'],
    ])
  })

  it('probes commands, since Grok only pushes them after newSession', () => {
    // Guards the cost/benefit decision: commands arrive as a post-session push,
    // so dropping this flag silently empties the `/` menu until the first reply.
    expect(GROK_CONFIG.probeCommands).toBe(true)
  })

  it('classifies commands as skills only when _meta.path points at a SKILL.md', () => {
    const classify = (command: unknown) => GROK_CONFIG.classifyCommand?.(command as never)
    expect(
      classify({
        name: 'code-review',
        description: 'Strict review',
        _meta: { scope: 'user', path: '/Users/x/.grok/skills/code-review/SKILL.md' },
      }),
    ).toBe('skill')
    // Builtins carry no _meta at all.
    expect(classify({ name: 'compact', description: 'Compress history' })).toBe('command')
    expect(classify({ name: 'weird', description: '', _meta: { scope: 'user' } })).toBe('command')
    expect(classify({ name: 'blank-path', description: '', _meta: { path: '  ' } })).toBe('command')
  })
})

describe('grokRetryState', () => {
  const notification = (update: Record<string, unknown>) => ({ sessionId: 's', update })

  it('reads an attempt from retry_state', () => {
    expect(
      grokRetryState(
        '_x.ai/session_notification',
        notification({
          sessionUpdate: 'retry_state',
          type: 'retrying',
          attempt: 2,
          max_retries: 50,
          reason: 'request error: client error (Connect): tls handshake eof',
          error_type: 'http',
        }),
      ),
    ).toEqual({ attempt: 2, maxAttempts: 50, reason: 'request error: client error (Connect): tls handshake eof' })
  })

  it('ends the retries on any other retry_state', () => {
    expect(
      grokRetryState(
        '_x.ai/session_notification',
        notification({
          sessionUpdate: 'retry_state',
          type: 'failed',
          error_type: 'api',
          message: 'API error (status 402 Payment Required)',
        }),
      ),
    ).toBeNull()
  })

  it('ignores every other notification', () => {
    expect(
      grokRetryState('_x.ai/session_notification', notification({ sessionUpdate: 'turn_completed' })),
    ).toBeUndefined()
    expect(grokRetryState('_x.ai/queue/changed', { sessionId: 's' })).toBeUndefined()
  })
})

describe('parseGrokContextUsage', () => {
  // `x.ai/session/info` from a resumed grok 1.0.106 session.
  const info = {
    result: {
      sessionId: 's',
      model: 'grok-4.7',
      context: {
        used: 16964,
        total: 256000,
        systemPromptTokens: 1798,
        toolDefinitionsCount: 26,
        toolDefinitionsTokens: 9391,
        messageTokens: 15698,
        freeTokens: 239036,
        usagePct: 7,
        autoCompactThresholdPercent: 80,
        usageCategories: [
          { label: 'Skills', tokens: 8497, detail: '79 skills' },
          { label: 'Workflows', tokens: 184, detail: '2 workflows' },
          { label: 'AGENTS.md', tokens: 6411, detail: '3 files' },
        ],
      },
    },
  }

  it("reports Grok's own fill, split into its parts scaled to add up to it", () => {
    const usage = parseGrokContextUsage(info, 'fallback')
    expect(usage).not.toBeNull()
    expect(usage!.totalTokens).toBe(16964)
    expect(usage!.maxTokens).toBe(256000)
    expect(usage!.percentage).toBeCloseTo((16964 / 256000) * 100)
    expect(usage!.model).toBe('grok-4.7')
    expect(usage!.autoCompactThreshold).toBe(80)

    const used = usage!.categories.filter((category) => category.kind === 'used')
    expect(used.map((category) => category.name)).toEqual([
      'Tool definitions',
      'Skills',
      'AGENTS.md',
      'System prompt',
      'Messages',
      'Workflows',
    ])
    // Rows add up to the header (give or take rounding), not to Grok's overlapping estimates.
    expect(Math.abs(used.reduce((sum, category) => sum + category.tokens, 0) - 16964)).toBeLessThanOrEqual(used.length)
    expect(usage!.categories.at(-1)).toMatchObject({ kind: 'free', tokens: 256000 - 16964 })
  })

  it('has nothing to show before anything is measured', () => {
    expect(parseGrokContextUsage({ result: { context: { used: 0, total: 256000 } } }, 'm')).toBeNull()
    expect(parseGrokContextUsage({ result: {} }, 'm')).toBeNull()
  })
})
