import { describe, expect, it } from 'vitest'
import { withStandingAgentInstructions } from '../ai/agent-prompts.js'
import { operonMcpApprovals } from '../mcp-approval.js'
import type { McpServersConfig } from '../mcp-config.js'
import { scopeCoordinatorTools, type CoordinatorProfile } from './runtime.js'
import {
  contextNotice,
  parseSessionState,
  planSession,
  scopedSessionOwner,
  sessionState,
  type SessionState,
} from './session.js'

const profile: CoordinatorProfile = {
  role: 'bot',
  owner: { kind: 'bot', botId: 3 },
  cwd: '/work',
  turn: { chatId: 42, providerId: 'opencode', messages: [] },
  sections: {},
}
const mounts = (port = 5111): McpServersConfig => ({
  external_agent: { type: 'http', url: 'http://127.0.0.1:' + port + '/api/external-agent-mcp?token=' + port },
  schedule: { command: 'schedule' },
  workflow: { command: 'workflow' },
  memory: { command: 'memory' },
  visual: { command: 'visual' },
})

describe('Coordinator session scope', () => {
  const memory = '<memory.md>\n- [Role](user_role.md) — what the user does\n</memory.md>'
  const state = (
    patch: Partial<{ provider: string; cwd: string; instructions: string; sections: Record<string, string> }> = {},
  ) => {
    const sections = patch.sections ?? { 'memory.md': memory }
    return sessionState({
      provider: 'claude-code',
      model: 'opus',
      cwd: '/work',
      instructions: 'Rules.\n\n' + Object.values(sections).join('\n\n'),
      sections,
      ...patch,
    })
  }
  const plan = (
    previous: SessionState | 'legacy' | undefined,
    next: SessionState,
    sessionId: string | undefined = 's1',
    texts: Record<string, string> = { 'memory.md': memory },
  ) => planSession(previous, next, sessionId, texts, 'promoted')

  it('continues the same session when nothing it saw changed', () => {
    expect(plan(state(), state())).toEqual({ kind: 'continue', restart: false })
    // Model, permission mode and effort are not part of the state at all.
    expect(
      plan(
        state(),
        sessionState({
          provider: 'claude-code',
          model: 'sonnet',
          cwd: '/work',
          instructions: 'Rules.\n\n' + memory,
          sections: { 'memory.md': memory },
        }),
      ),
    ).toEqual({ kind: 'continue', restart: false })
  })

  it('tells a resumed session once about a changed section, whole, instead of rebuilding it', () => {
    const changed = memory.replace('</memory.md>', '- [Testing](feedback_testing.md) — run the e2e suite\n</memory.md>')
    const next = state({ sections: { 'memory.md': changed } })
    const result = plan(state(), next, 's1', { 'memory.md': changed })
    expect(result).toMatchObject({ kind: 'continue', restart: false })
    expect(result.kind === 'continue' && result.notice).toContain('feedback_testing.md')
    // Once saved, the next turn carries nothing.
    expect(plan(next, state({ sections: { 'memory.md': changed } }), 's1', { 'memory.md': changed })).toEqual({
      kind: 'continue',
      restart: false,
    })
    expect(contextNotice([['project instructions', '']])).toContain('project instructions is now empty.')
  })

  it('restarts the process but keeps the session when the fixed instructions change', () => {
    expect(plan(state(), state({ instructions: 'New rules.\n\n' + memory }))).toEqual({
      kind: 'continue',
      restart: true,
    })
  })

  it('hands over when the agent changes, and starts over only when the session cannot follow', () => {
    expect(plan(state(), state({ provider: 'codex' }))).toEqual({
      kind: 'handoff',
      from: { provider: 'claude-code', model: 'opus', cwd: '/work', sessionId: 's1' },
    })
    expect(plan(state(), state({ cwd: '/elsewhere' }))).toEqual({ kind: 'fresh' })
    expect(planSession(state(), state({ provider: 'codex' }), undefined, {}, 'promoted')).toEqual({ kind: 'fresh' })
  })

  it('keeps sessions from before this format and from a promoted chat', () => {
    expect(parseSessionState('9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08')).toBe('legacy')
    expect(parseSessionState(null)).toBeUndefined()
    expect(parseSessionState(JSON.stringify(state()))).toEqual(state())
    expect(plan('legacy', state())).toEqual({ kind: 'continue', restart: true })
    // Only a promoted chat continues a session it has no state for.
    expect(planSession(undefined, state(), 'stray-fork', {})).toEqual({ kind: 'fresh' })
    expect(plan(undefined, state())).toEqual({ kind: 'continue', restart: true, notice: 'promoted' })
  })

  it('pins Bot Home to its chat and restricts tools independently for each role', () => {
    const home = mounts()
    const homeBuiltins = { ...home }
    scopeCoordinatorTools(profile, home, homeBuiltins)
    expect(Object.keys(home)).toEqual(['external_agent', 'bot_message'])
    // Kept loaded, and allowed without asking.
    expect(home.bot_message).toMatchObject({
      url: expect.stringContaining('scope=bot-message'),
      alwaysLoadTools: ['send_to_user'],
    })
    expect(home.bot_message).toMatchObject({ url: expect.stringContaining('chatId=42') })
    for (const provider of ['antigravity', 'claude-code', 'qoder']) {
      expect(operonMcpApprovals(provider, { servers: home, builtins: homeBuiltins })).toContainEqual({
        server: 'bot_message',
        tools: ['send_to_user'],
      })
    }
    expect(home.external_agent).toMatchObject({ url: expect.stringContaining('chatId=42') })
    const worker = mounts()
    scopeCoordinatorTools({ ...profile, role: 'worker' }, worker)
    expect(Object.keys(worker)).toEqual(['visual'])
    const notes = mounts()
    const builtins = { ...notes }
    scopeCoordinatorTools({ ...profile, role: 'worker', canReportProgress: true }, notes, builtins)
    expect(operonMcpApprovals('antigravity', { servers: notes, builtins })).toEqual([
      { server: 'bot_progress', tools: ['helper_report_progress', 'heartbeat_finish'] },
    ])
    expect(Object.keys(notes).sort()).toEqual(['bot_progress', 'visual'])
    expect(notes.bot_progress).toMatchObject({ url: expect.stringContaining('scope=bot-progress') })
    const thread = mounts()
    scopeCoordinatorTools({ ...profile, role: 'thread' }, thread)
    expect(thread).not.toHaveProperty('memory')
    expect(thread).toHaveProperty('external_agent')
  })

  it('gives a Project main chat on OpenCode a server of its own', () => {
    const project = {
      ...profile,
      role: 'project' as const,
      owner: { kind: 'project' as const, logicalProjectId: 'p1' },
    }
    const main = mounts()
    scopeCoordinatorTools(project, main)
    expect(main).not.toHaveProperty('external_agent')
    expect(main.project_home).toMatchObject({ url: expect.stringContaining('scope=project-home') })
    // The others name the chat in the URL, so the shared name is already right.
    const codex = mounts()
    scopeCoordinatorTools({ ...project, turn: { ...project.turn, providerId: 'codex' } }, codex)
    expect(codex).toHaveProperty('external_agent')
    expect(codex).not.toHaveProperty('project_home')
  })

  it('keeps vector memory instructions out of every session', () => {
    for (const privateMemory of [false, true]) {
      const instructions = withStandingAgentInstructions('notes', privateMemory)
      expect(instructions).not.toContain('memory_search')
      expect(instructions).toContain('notes')
    }
  })
})

describe('Scoped chat session owner', () => {
  it('reads the stored provider and directory', () => {
    const stored = sessionState({ provider: 'claude-code', model: 'opus', cwd: '/channel', sections: {} })
    expect(scopedSessionOwner(stored, { providerId: 'codex' }, '/now')).toEqual({
      provider: 'claude-code',
      model: 'opus',
      cwd: '/channel',
    })
  })

  it('falls back to the chat row for chats from before the state was kept', () => {
    expect(scopedSessionOwner(undefined, { providerId: 'codex', model: 'gpt' }, '/now')).toEqual({
      provider: 'codex',
      model: 'gpt',
      cwd: '/now',
    })
    expect(scopedSessionOwner('legacy', { providerId: 'codex' }, '/now')).toEqual({ provider: 'codex', cwd: '/now' })
  })

  it('knows nothing about a chat that names no provider', () => {
    expect(scopedSessionOwner(undefined, {}, '/now')).toBeUndefined()
    expect(scopedSessionOwner(undefined, undefined, '/now')).toBeUndefined()
  })
})
