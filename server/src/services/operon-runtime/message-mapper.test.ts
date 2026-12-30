import { describe, it, expect, vi } from 'vitest'
import { readUIMessageStream } from 'ai'
import { toUIMessageStream } from '@operon/agent-runtime/ai-sdk'
import type { AgentEvent } from 'operon-agents'
import { OperonStreamMapper, planReviewToolCallPart } from './message-mapper.js'
import { toUiMessageMetadata } from '../ai/ui-metadata.js'

// --- minimal AgentEvent builders -------------------------------------------

function ev(address: string, body: Record<string, unknown>): AgentEvent {
  return { address, sessionId: 's1', ...body } as unknown as AgentEvent
}

// A tool call surfaces via the `tool.call.started` AgentEvent — the framework's authoritative
// per-call signal (carries name + full args). The mapper emits the tool-call part from it.
function toolCall(address: string, id: string, name: string, args: unknown = {}): AgentEvent {
  return ev(address, { type: 'tool.call.started', toolCallId: id, toolName: name, args })
}

function toolResult(
  address: string,
  r: { toolCallId: string; toolName: string; text: string; isError?: boolean },
): AgentEvent {
  return ev(address, {
    type: 'tool.result',
    toolCallId: r.toolCallId,
    toolName: r.toolName,
    result: { content: [{ type: 'text', text: r.text }] },
    isError: r.isError ?? false,
  })
}

function toolProgress(address: string, r: { toolCallId: string; toolName: string; text: string }): AgentEvent {
  return ev(address, {
    type: 'tool.progress',
    toolCallId: r.toolCallId,
    toolName: r.toolName,
    args: {},
    update: { kind: 'custom', text: r.text },
  })
}

// The real framework's `agent.started` carries the id of the tool call that spawned the
// sub-agent; omit it to model an unbound spawn (workflow fan-out / background agent).
function agentStart(address: string, agent: string, parentToolCallId?: string): AgentEvent {
  return ev(address, { type: 'agent.started', agent, ...(parentToolCallId ? { parentToolCallId } : {}) })
}

function parentTag(part: unknown): string | undefined {
  const meta = (part as { providerMetadata?: { operon?: { parentToolCallId?: string } } }).providerMetadata
  return meta?.operon?.parentToolCallId
}

// ---------------------------------------------------------------------------

describe('Operon question delivery', () => {
  it.each(['request-first', 'start-first'])('keeps the form answerable until a reply (%s)', async (order) => {
    const mapper = new OperonStreamMapper()
    const questions = [
      {
        question: 'Release now?',
        header: 'Release',
        multiSelect: false,
        options: [
          { label: 'Release', description: '' },
          { label: 'Wait', description: '' },
        ],
      },
    ]
    const request = { toolCallId: 'q1', turnId: 'turn', questions }
    const start = () => mapper.map(toolCall('main', 'q1', 'AskUserQuestion', { questions }))
    const ask = () => mapper.mapQuestion(request, 'approval-1')
    const parts = [
      ...mapper.map(ev('main', { type: 'turn.step.started' })),
      ...(order === 'request-first' ? [...ask(), ...start()] : [...start(), ...ask()]),
    ]
    expect(parts.filter((part) => part.type === 'tool-call')).toHaveLength(1)
    async function* stream() {
      yield* parts
    }
    let last
    for await (const message of readUIMessageStream({
      stream: toUIMessageStream(stream(), { messageId: 'reply' }),
      terminateOnError: true,
    }))
      last = message
    expect(last?.parts.at(-1)).toMatchObject({
      toolName: 'AskUserQuestion',
      state: 'approval-requested',
      approval: { id: 'approval-1' },
      input: { questions },
    })
  })
})

describe('OperonStreamMapper retry status', () => {
  const retry = {
    type: 'turn.step.retrying',
    attempt: 1,
    maxAttempts: 10,
    delayMs: 5000,
    reason: '429 Too Many Requests',
  }

  it('forwards retry details and updates them on subsequent retries', () => {
    const m = new OperonStreamMapper()
    m.map(ev('main', { type: 'turn.step.started' }))
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const parts = m.map(ev('main', retry))
    clock.mockRestore()
    expect(parts).toEqual([
      {
        type: 'message-metadata',
        metadata: { retry: { attempt: 1, maxAttempts: 10, retryAt: 6000, reason: retry.reason } },
      },
    ])
    expect(m.map(ev('main', { ...retry, attempt: 2 }))[0]).toMatchObject({ metadata: { retry: { attempt: 2 } } })
  })

  it.each(['assistant.delta', 'thinking.delta', 'turn.step.completed', 'turn.ended', 'agent.ended', 'error'])(
    'clears retry status when %s arrives',
    (type) => {
      const m = new OperonStreamMapper()
      m.map(ev('main', retry))
      expect(m.map(ev('main', { type, delta: 'Recovered', message: 'Failed' }))[0]).toEqual({
        type: 'message-metadata',
        metadata: { retry: null },
      })
      expect(m.map(ev('main', { type: 'assistant.delta', delta: 'More' }))).not.toContainEqual({
        type: 'message-metadata',
        metadata: { retry: null },
      })
    },
  )

  it('does not mistake a nested agent retry for the main model retry', () => {
    const m = new OperonStreamMapper()
    expect(m.map(ev('main/child', retry))).toEqual([])
  })
})

describe('OperonStreamMapper automated notices', () => {
  // The first event a mapper sees also opens the message.
  const mapped = (m: OperonStreamMapper, event: AgentEvent) => m.map(event).filter((part) => part.type !== 'start')
  const settled =
    '<background-task-done taskId="bash-1" toolCallId="call_1">\n[system: automated event, NOT a message from the user.]\nbash: npm run ios:sync completed (exit code 0).\n</background-task-done>'

  it('places a background task settling mid-turn where the agent read it', () => {
    const m = new OperonStreamMapper()
    const parts = mapped(
      m,
      ev('main', {
        type: 'message.appended',
        origin: { kind: 'background_task', taskId: 'bash-1', steerId: 'steer_1' },
        message: { role: 'user', content: [{ type: 'text', text: settled }] },
      }),
    )
    expect(parts).toEqual([{ type: 'injected-input', id: expect.any(String), text: settled, notice: true }])
  })

  it("leaves the person's own messages and plumbing alone", () => {
    const m = new OperonStreamMapper()
    const user = { role: 'user', content: [{ type: 'text', text: 'hello' }] }
    expect(mapped(m, ev('main', { type: 'message.appended', origin: { kind: 'user' }, message: user }))).toEqual([])
    expect(
      mapped(m, ev('main', { type: 'message.appended', origin: { kind: 'user_follow_up' }, message: user })),
    ).toEqual([])
    expect(
      mapped(
        m,
        ev('main', {
          type: 'message.appended',
          origin: { kind: 'injection', variant: 'todos' },
          message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>\nThe task list…' }] },
        }),
      ),
    ).toEqual([])
    expect(
      mapped(
        m,
        ev('main', {
          type: 'message.appended',
          origin: { kind: 'external', source: 'peer', steerId: 'pm_1', actor: 'dba' },
          message: { role: 'user', content: [{ type: 'text', text: 'done' }] },
        }),
      ),
    ).toEqual([])
  })
})

describe('OperonStreamMapper injected input boundaries', () => {
  // The framework only drains steers between steps, so `turn.step.completed` has already closed
  // the open blocks by the time the steer's `message.appended` arrives.
  it('emits the receipt between steps and starts fresh blocks afterwards', () => {
    const m = new OperonStreamMapper(() => ({ id: 'client-1', text: 'adjust' }))
    m.map(ev('main', { type: 'assistant.delta', delta: 'Before' }))
    m.map(ev('main', { type: 'thinking.delta', delta: 'Before thinking' }))
    expect(m.map(ev('main', { type: 'turn.step.completed' }))).toEqual([
      { type: 'text-end', id: 't0' },
      { type: 'reasoning-end', id: 'r0' },
      { type: 'finish-step' },
    ])
    expect(
      m.map(
        ev('main', {
          type: 'message.appended',
          origin: { kind: 'user', steerId: 'framework-1' },
          message: { role: 'user', content: [], timestamp: 0 },
        }),
      ),
    ).toEqual([{ type: 'injected-input', id: 'client-1', text: 'adjust' }])
    expect(m.map(ev('main', { type: 'assistant.delta', delta: 'After' }))).toEqual([
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', text: 'After' },
    ])
    expect(m.map(ev('main', { type: 'thinking.delta', delta: 'After thinking' }))).toEqual([
      { type: 'reasoning-start', id: 'r1' },
      { type: 'reasoning-delta', id: 'r1', text: 'After thinking' },
    ])
  })
})

describe('OperonStreamMapper tool inputs', () => {
  it("keeps a call's arguments for its approval request until the result arrives", () => {
    const m = new OperonStreamMapper()
    m.map(toolCall('main', 'call-1', 'Bash', { command: 'git push' }))
    expect(m.toolInput('call-1')).toEqual({ command: 'git push' })

    m.map(toolResult('main', { toolCallId: 'call-1', toolName: 'Bash', text: 'done' }))
    expect(m.toolInput('call-1')).toBeUndefined()
  })
})

describe('OperonStreamMapper sub-agent correlation', () => {
  it('tags a sub-agent tool step with the spawning Agent tool call id', () => {
    const m = new OperonStreamMapper()
    // Top-level Agent spawn.
    m.map(toolCall('main', 'agent-call-1', 'Agent', { subagent_type: 'coder', description: 'investigate' }))
    // Sub-agent begins; its `agent.started` names the spawning Agent tool call.
    m.map(agentStart('main/coder-abc', 'coder', 'agent-call-1'))
    // Sub-agent runs a tool.
    const childCallParts = m.map(toolCall('main/coder-abc', 'child-read-1', 'Read', { file_path: '/x' }))
    const childResultParts = m.map(
      toolResult('main/coder-abc', { toolCallId: 'child-read-1', toolName: 'Read', text: 'file body' }),
    )

    const childCall = childCallParts.find((p) => (p as { type?: string }).type === 'tool-call')
    expect(childCall).toBeDefined()
    expect(parentTag(childCall)).toBe('agent-call-1')
    // The result is tagged with the same parent so it nests under the Agent task.
    const childResult = childResultParts.find((p) => (p as { type?: string }).type === 'tool-result')
    expect(childResult).toBeDefined()
    expect(parentTag(childResult)).toBe('agent-call-1')
  })

  it.each([false, true])('preserves MCP metadata and content on tool results (isError=%s)', (isError) => {
    const mapper = new OperonStreamMapper()
    const result = {
      content: [{ type: 'text', text: 'diagram' }],
      structuredContent: { count: 2 },
      _meta: { trace: 'app' },
      isError,
    }
    const parts = mapper.map(
      ev('main', {
        type: 'tool.result',
        toolCallId: 'm1',
        toolName: 'mcp__plugin__show',
        isError,
        result: { content: result.content, structured: result.structuredContent, details: { mcpResult: result } },
      }),
    )
    expect(parts).toContainEqual(
      expect.objectContaining({
        ...(isError ? { type: 'tool-error', error: 'diagram' } : { type: 'tool-result', output: 'diagram' }),
        providerMetadata: { operon: { mcpAppResult: result } },
      }),
    )
  })

  it('keeps a plain structured MCP result as the original text', () => {
    const parts = new OperonStreamMapper().map(
      ev('main', {
        type: 'tool.result',
        toolCallId: 'plain',
        toolName: 'mcp__plugin__search',
        isError: false,
        result: { content: [{ type: 'text', text: 'matches' }], structured: { items: [1] } },
      }),
    )
    expect(parts).toContainEqual(expect.objectContaining({ type: 'tool-result', output: 'matches' }))
  })

  it('emits a top-level tool-result from tool.result (the spinner fix)', () => {
    // Regression: results used to ride turn.ended.toolResults (trailing-only), so a turn
    // ending on assistant text reported none → every tool spun forever. tool.result
    // fires per result, keyed by toolCallId.
    const m = new OperonStreamMapper()
    m.map(toolCall('main', 'bash-1', 'Bash', { command: 'ls' }))
    const parts = m.map(toolResult('main', { toolCallId: 'bash-1', toolName: 'Bash', text: 'a.txt\nb.txt' }))
    const result = parts.find((p) => (p as { type?: string }).type === 'tool-result') as
      { toolCallId?: string; toolName?: string; output?: string } | undefined
    expect(result).toBeDefined()
    expect(result!.toolCallId).toBe('bash-1')
    expect(result!.toolName).toBe('Bash')
    expect(result!.output).toBe('a.txt\nb.txt')
    // Top-level results carry no parent tag (they are not nested under an Agent task).
    expect(parentTag(result)).toBeUndefined()
  })

  it('accumulates tool.progress into live progress output (workflow card not empty)', () => {
    const m = new OperonStreamMapper()
    m.map(toolCall('main', 'wf-1', 'Workflow', {}))
    const p1 = m.map(toolProgress('main', { toolCallId: 'wf-1', toolName: 'Workflow', text: 'Phase: Greet' }))
    const p2 = m.map(toolProgress('main', { toolCallId: 'wf-1', toolName: 'Workflow', text: 'agent sum done' }))
    const out = (parts: unknown[]) =>
      (parts.find((p) => (p as { type?: string }).type === 'tool-result') as { output?: string } | undefined)?.output
    expect(out(p1)).toBe('Phase: Greet')
    expect(out(p2)).toBe('Phase: Greet\nagent sum done') // accumulates across updates
    // The real result replaces the accumulated progress.
    const fin = m.map(toolResult('main', { toolCallId: 'wf-1', toolName: 'Workflow', text: 'workflow done' }))
    expect(out(fin)).toBe('workflow done')
  })

  it('maps workflow progress to an isSubagentProgress activity list (rich card)', () => {
    const m = new OperonStreamMapper()
    m.map(toolCall('main', 'wf-1', 'Workflow', {}))
    const wf = (data: unknown): AgentEvent =>
      ev('main', {
        type: 'tool.progress',
        toolCallId: 'wf-1',
        toolName: 'Workflow',
        args: {},
        update: { kind: 'custom', customKind: 'workflow', customData: data, text: 'x' },
      })
    type Prog = {
      isSubagentProgress?: boolean
      state?: string
      recentActivity?: Array<{ type: string; content: string; status: string }>
    }
    const prog = (parts: unknown[]): Prog | undefined =>
      (parts.find((p) => (p as { type?: string }).type === 'tool-result') as { output?: Prog } | undefined)?.output

    m.map(wf({ type: 'phase', index: 0, title: 'Greet' }))
    const p1 = prog(m.map(wf({ type: 'agent', record: { index: 0, label: 'sum', state: 'running' } })))
    expect(p1?.isSubagentProgress).toBe(true)
    expect(p1?.state).toBe('running')
    expect(p1?.recentActivity?.some((a) => a.content.includes('Greet'))).toBe(true)
    expect(p1?.recentActivity?.some((a) => a.type === 'tool_call' && a.status === 'running')).toBe(true)

    // Same agent index updates in place (no duplicate), running → completed.
    const p2 = prog(
      m.map(wf({ type: 'agent', record: { index: 0, label: 'sum', state: 'done', resultPreview: 'OK' } })),
    )
    const agents = p2?.recentActivity?.filter((a) => a.type === 'tool_call') ?? []
    expect(agents.length).toBe(1)
    expect(agents[0]?.status).toBe('completed')

    // End keeps the activity list, marks completed, appends the final result.
    const fin = prog(m.map(toolResult('main', { toolCallId: 'wf-1', toolName: 'Workflow', text: 'workflow done' })))
    expect(fin?.isSubagentProgress).toBe(true)
    expect(fin?.state).toBe('completed')
    expect(fin?.recentActivity?.some((a) => a.content.includes('workflow done'))).toBe(true)
  })

  it('maps a failed tool to tool-error', () => {
    const m = new OperonStreamMapper()
    m.map(toolCall('main', 'w-1', 'Write', {}))
    const parts = m.map(toolResult('main', { toolCallId: 'w-1', toolName: 'Write', text: 'ENOENT', isError: true }))
    const err = parts.find((p) => (p as { type?: string }).type === 'tool-error') as { toolCallId?: string } | undefined
    expect(err).toBeDefined()
    expect(err!.toolCallId).toBe('w-1')
  })

  it('binds each sub-agent to the Agent call named on its agent.started (parallel-safe)', () => {
    const m = new OperonStreamMapper()
    m.map(toolCall('main', 'agent-call-1', 'Agent'))
    m.map(toolCall('main', 'agent-call-2', 'Agent'))

    // Each sub-agent's agent.started names its own spawning call — no ordering guess.
    m.map(agentStart('main/sub-1', 'coder', 'agent-call-1'))
    const a = m.map(toolCall('main/sub-1', 'c1', 'Bash')).find((p) => (p as { type?: string }).type === 'tool-call')
    expect(parentTag(a)).toBe('agent-call-1')

    m.map(agentStart('main/sub-2', 'coder', 'agent-call-2'))
    const b = m.map(toolCall('main/sub-2', 'c2', 'Bash')).find((p) => (p as { type?: string }).type === 'tool-call')
    expect(parentTag(b)).toBe('agent-call-2')
  })

  it('keeps all events of one sub-agent (incl. deeper descendants) under the same parent', () => {
    const m = new OperonStreamMapper()
    m.map(toolCall('main', 'agent-call-1', 'Agent'))
    m.map(agentStart('main/sub-1', 'coder', 'agent-call-1'))

    const direct = m
      .map(toolCall('main/sub-1', 'c1', 'Read'))
      .find((p) => (p as { type?: string }).type === 'tool-call')
    // A grandchild (sub-agent spawned by the sub-agent) shares the root segment.
    const deep = m
      .map(toolCall('main/sub-1/grandchild', 'c2', 'Bash'))
      .find((p) => (p as { type?: string }).type === 'tool-call')

    expect(parentTag(direct)).toBe('agent-call-1')
    expect(parentTag(deep)).toBe('agent-call-1')
  })

  it('drops unbound sub-agent events (no pending Agent spawn) instead of mis-attributing', () => {
    const m = new OperonStreamMapper()
    // No Agent toolcall queued (e.g. Workflow fan-out or background agent).
    m.map(agentStart('main/worker-1', 'coder'))
    const parts = m.map(toolCall('main/worker-1', 'c1', 'Bash'))
    expect(parts).toEqual([])
  })

  it('does not treat top-level Agent tool calls as their own children', () => {
    const m = new OperonStreamMapper()
    const parts = m.map(toolCall('main', 'agent-call-1', 'Agent'))
    const call = parts.find((p) => (p as { type?: string }).type === 'tool-call')
    expect(call).toBeDefined()
    // The parent Agent task carries no parentToolCallId of its own.
    expect(parentTag(call)).toBeUndefined()
  })
})

describe('OperonStreamMapper Code Mode nested calls', () => {
  it("surfaces a program's nested call as a top-level part tagged with the program, not as a child", () => {
    const mapper = new OperonStreamMapper()
    mapper.map(toolCall('main', 'run-1', 'RunCode', { code: 'await tools.Bash({ command: "ls" })' }))
    const parts = mapper.map(
      ev('main', {
        type: 'tool.call.started',
        toolCallId: 'run-1:code:1',
        toolName: 'Bash',
        args: { command: 'ls' },
        parentToolCallId: 'run-1',
      }),
    )
    const call = parts.find((part) => part.type === 'tool-call') as
      { toolCallId: string; toolName: string; providerMetadata?: { operon?: Record<string, unknown> } } | undefined
    expect(call).toMatchObject({
      toolCallId: 'run-1:code:1',
      toolName: 'Bash',
      providerMetadata: { operon: { programToolCallId: 'run-1' } },
    })
    // `parentToolCallId` would fold it into the program's row, where no card or approval renders.
    expect(parentTag(call)).toBeUndefined()
  })
})

describe('OperonStreamMapper goal mapping', () => {
  it('maps goal_updated to the runtime goal message-metadata the banner consumes', () => {
    const m = new OperonStreamMapper()
    const parts = m.map(
      ev('main', {
        type: 'goal.updated',
        snapshot: {
          objective: 'ship the feature',
          status: 'active',
          tokensUsed: 1200,
          wallClockMs: 90_000,
          budget: { tokenBudget: 50_000 },
        },
      }),
    )
    const meta = parts.find((p) => (p as { type?: string }).type === 'message-metadata') as
      { metadata?: { goal?: Record<string, unknown> } } | undefined
    expect(meta?.metadata?.goal).toEqual({
      objective: 'ship the feature',
      status: 'active',
      tokenBudget: 50_000,
      tokensUsed: 1200,
      timeUsedSeconds: 90,
    })
  })
})

describe('OperonStreamMapper todo bridging', () => {
  const findCall = (parts: unknown[]) =>
    parts.find((p) => (p as { type?: string }).type === 'tool-call') as
      { toolName?: string; input?: { todos?: Array<{ content: string; status: string }> } } | undefined

  it('remaps TodoList → TodoWrite with content/completed item shape the UI renderer reads', () => {
    const m = new OperonStreamMapper()
    const parts = m.map(
      toolCall('main', 'todo-1', 'TodoList', {
        todos: [
          { title: 'wire mapper', status: 'done' },
          { title: 'add tests', status: 'in_progress' },
          { title: 'ship it', status: 'pending' },
        ],
      }),
    )
    const call = findCall(parts)
    expect(call?.toolName).toBe('TodoWrite')
    expect(call?.input?.todos).toEqual([
      { content: 'wire mapper', status: 'completed' },
      { content: 'add tests', status: 'in_progress' },
      { content: 'ship it', status: 'pending' },
    ])
  })

  it('remaps the tool name even on a no-arg read (todos absent)', () => {
    const m = new OperonStreamMapper()
    const call = findCall(m.map(toolCall('main', 'todo-2', 'TodoList', {})))
    expect(call?.toolName).toBe('TodoWrite')
  })

  it('leaves non-todo tools untouched', () => {
    const m = new OperonStreamMapper()
    const call = findCall(m.map(toolCall('main', 'b-1', 'Bash', { command: 'ls' })))
    expect(call?.toolName).toBe('Bash')
  })
})

describe('planReviewToolCallPart', () => {
  it('re-emits the ExitPlanMode tool-call with plan markdown from the approval display', () => {
    const part = planReviewToolCallPart({
      toolName: 'ExitPlanMode',
      toolCallId: 'plan-1',
      display: { kind: 'plan_review', plan: '# Plan\n- step', path: '/p/plan.md' },
    }) as { type: string; toolCallId: string; toolName: string; input: Record<string, unknown> } | null
    expect(part).not.toBeNull()
    expect(part!.type).toBe('tool-call')
    expect(part!.toolCallId).toBe('plan-1')
    expect(part!.toolName).toBe('ExitPlanMode')
    expect(part!.input.plan).toBe('# Plan\n- step')
    expect(part!.input.path).toBe('/p/plan.md')
  })

  it('carries options through only when there are at least two', () => {
    const opts = [
      { label: 'A', description: 'first' },
      { label: 'B', description: 'second' },
    ]
    const withOpts = planReviewToolCallPart({
      toolName: 'ExitPlanMode',
      toolCallId: 'p',
      display: { kind: 'plan_review', plan: 'x', options: opts },
    }) as { input: Record<string, unknown> }
    expect(withOpts.input.options).toEqual(opts)

    const oneOpt = planReviewToolCallPart({
      toolName: 'ExitPlanMode',
      toolCallId: 'p',
      display: { kind: 'plan_review', plan: 'x', options: [opts[0]] },
    }) as { input: Record<string, unknown> }
    expect(oneOpt.input.options).toBeUndefined()
  })

  it('returns null for non-plan approvals', () => {
    expect(planReviewToolCallPart({ toolName: 'Bash', toolCallId: 'b', display: {} })).toBeNull()
    expect(
      planReviewToolCallPart({ toolName: 'ExitPlanMode', toolCallId: 'e', display: { title: 'Exit plan mode' } }),
    ).toBeNull()
  })
})

describe('OperonStreamMapper model errors', () => {
  it("surfaces a failed model call's error from the assistant message, once", () => {
    const mapper = new OperonStreamMapper()
    const parts = [
      ...mapper.map(
        ev('main', {
          type: 'message.appended',
          message: {
            role: 'assistant',
            content: [],
            stopReason: 'error',
            errorMessage: '402 {"error":{"message":"needs more credits"}}',
          },
        }),
      ),
      ...mapper.map(ev('main', { type: 'turn.ended', reason: 'failed', error: '402 again' })),
    ]
    expect(parts.filter((p) => p.type === 'error')).toEqual([
      { type: 'error', error: '402 {"error":{"message":"needs more credits"}}' },
    ])
  })

  it('falls back to the failed turn when no message carried the reason', () => {
    const mapper = new OperonStreamMapper()
    const parts = mapper.map(ev('main', { type: 'turn.ended', reason: 'failed', error: 'model unreachable' }))
    expect(parts.filter((p) => p.type === 'error')).toEqual([{ type: 'error', error: 'model unreachable' }])
  })

  it('says nothing for an ordinary reply', () => {
    const mapper = new OperonStreamMapper()
    const parts = [
      ...mapper.map(
        ev('main', {
          type: 'message.appended',
          message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], stopReason: 'stop' },
        }),
      ),
      ...mapper.map(ev('main', { type: 'turn.ended', reason: 'completed' })),
    ]
    expect(parts.some((p) => p.type === 'error')).toBe(false)
  })
})

describe('OperonStreamMapper move to background', () => {
  const offered = (id: string, toolName = 'Bash') =>
    ev('main', { type: 'tool.detachable', toolCallId: id, toolName, executionId: `run-${id}` })
  const result = (id: string) =>
    ev('main', { type: 'tool.result', toolCallId: id, toolName: 'Bash', isError: false, result: { content: [] } })
  const detachable = (...ids: string[]) => ({ type: 'message-metadata', metadata: { detachable: ids } })

  it('preserves exact stream chunks and replaces the preview with the receipt', () => {
    const m = new OperonStreamMapper()
    const write = (text: string) =>
      m.map(
        ev('main', {
          type: 'tool.progress',
          toolCallId: 'a',
          toolName: 'RunCode',
          args: {},
          update: { kind: 'stdout', text },
        }),
      )
    write('abc')
    write('def\n')
    expect(write('ghi\n')).toContainEqual(expect.objectContaining({ output: 'abcdef\nghi\n' }))
    expect(
      m.map(toolResult('main', { toolCallId: 'a', toolName: 'RunCode', text: 'Moved to background task c-1.' })),
    ).toContainEqual(expect.objectContaining({ output: 'Moved to background task c-1.' }))
  })

  it('lists a call from when it can be moved until it answers', () => {
    const m = new OperonStreamMapper()
    expect(m.map(offered('a'))).toContainEqual(detachable('a'))
    expect(m.map(offered('b', 'Agent'))).toEqual([detachable('a', 'b')])
    expect(m.map(result('a'))).toContainEqual(detachable('b'))
    expect(m.map(ev('main', { type: 'tool.suspended', toolCallId: 'b', toolName: 'Agent' }))).toEqual([detachable()])
    expect(m.map(result('b'))).not.toContainEqual(detachable())
  })

  it('leaves out a call a Code Mode program waits on', () => {
    const m = new OperonStreamMapper()
    m.map(
      ev('main', {
        type: 'tool.call.started',
        toolCallId: 'p:code:1',
        toolName: 'Bash',
        args: {},
        parentToolCallId: 'p',
      }),
    )
    expect(m.map(offered('p:code:1'))).toEqual([])
    expect(m.map(offered('p', 'RunCode'))).toEqual([detachable('p')])
  })

  it('clears what the turn ended with', () => {
    const m = new OperonStreamMapper()
    m.map(offered('a'))
    expect(m.map(ev('main', { type: 'turn.ended' }))).toContainEqual(detachable())
  })
})

describe('OperonStreamMapper Auto review', () => {
  const review = (address: string, phase: 'started' | 'ended', id: string) =>
    ev(address, { type: `tool.review.${phase}`, toolCallId: id, toolName: 'Bash' })
  const reviewing = (...ids: string[]) => ({ type: 'message-metadata', metadata: { reviewing: ids } })

  it('names the calls under review, sub-agents included, until each is decided', () => {
    const m = new OperonStreamMapper()
    expect(m.map(review('main', 'started', 'a'))).toContainEqual(reviewing('a'))
    m.map(agentStart('main/agent-1', 'coder', 'task'))
    expect(m.map(review('main/agent-1', 'started', 'b'))).toEqual([reviewing('a', 'b')])
    expect(m.map(review('main', 'ended', 'a'))).toEqual([reviewing('b')])
    expect(m.map(review('main/agent-1', 'ended', 'b'))).toEqual([reviewing()])
  })

  it('reaches the message as the current list, not a merge of every list sent', async () => {
    const m = new OperonStreamMapper()
    const parts = ['a', 'b']
      .flatMap((id) => m.map(review('main', 'started', id)))
      .concat(['a', 'b'].flatMap((id) => m.map(review('main', 'ended', id))))
    const chunks = parts
      .filter((part) => part.type === 'message-metadata')
      .map((part) => ({ type: 'message-metadata' as const, messageMetadata: toUiMessageMetadata(part.metadata) }))
    const seen: unknown[] = []
    for await (const message of readUIMessageStream({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'start', messageId: 'reply' })
          for (const chunk of chunks) controller.enqueue(chunk)
          controller.close()
        },
      }),
      terminateOnError: true,
    }))
      seen.push((message.metadata as { reviewing?: string[] } | undefined)?.reviewing)
    expect(seen.slice(-4)).toEqual([['a'], ['a', 'b'], ['b'], []])
  })

  it('clears a review the turn ended in the middle of, once', () => {
    const m = new OperonStreamMapper()
    m.map(review('main', 'started', 'a'))
    expect(m.map(ev('main', { type: 'turn.ended' }))).toEqual([reviewing()])
    expect(m.map(review('main', 'ended', 'a'))).toEqual([])
  })

  it('ignores a background sub-agent, whose calls this reply does not show', () => {
    expect(new OperonStreamMapper().map(review('main/agent-9', 'started', 'x'))).toEqual([])
  })
})
