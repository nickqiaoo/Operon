import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getApiToken } from '../api-token.js'

const findChat = vi.fn()
vi.mock('./state.js', () => ({ getSessionManager: () => ({ findChat }) }))
const holdTool = vi.fn(async () => {})
vi.mock('../rewind/index.js', () => ({ ChangeJournal: { holdTool, toolEnded: vi.fn() } }))

const { toolHookFor } = await import('./tool-hooks.js')
const { agentHookRoutes } = await import('../../routes/agent-hooks.js')

const home = mkdtempSync(path.join(tmpdir(), 'operon-home-'))
const leftBy = (pid: number) => path.join(home, 'run', `agent-hooks-${pid}`)
const DEAD_PID = 999_999_999
beforeAll(() => {
  vi.stubEnv('OPERON_HOME', home)
  vi.stubEnv('OPERON_PORT', '4321')
  for (const pid of [DEAD_PID, process.ppid]) mkdirSync(leftBy(pid), { recursive: true })
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('hook command', () => {
  it('keeps the token in a private file, off the command line', () => {
    const command = toolHookFor(1, 'codex').command!
    expect(command).not.toContain(getApiToken())
    const file = /-K "([^"]+)"/.exec(command)![1]
    expect(file.startsWith(home)).toBe(true)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readFileSync(file, 'utf8')).toContain(getApiToken())
    expect(toolHookFor(2, 'codex').command).toBe(command)
  })

  it('drops what a killed server left, and nothing a running one uses', () => {
    toolHookFor(1, 'codex')
    expect(existsSync(leftBy(DEAD_PID))).toBe(false)
    expect(existsSync(leftBy(process.ppid))).toBe(true)
  })

  it('is only offered to the agents that take one', () => {
    expect(toolHookFor(1, 'claude-code').command).toBeUndefined()
    expect(toolHookFor(1, 'grok').command).toBeUndefined()
  })
})

describe('POST /:provider', () => {
  const post = async (provider: string, body: unknown) => {
    const response = await agentHookRoutes().request(`/${provider}`, { method: 'POST', body: JSON.stringify(body) })
    return response.json()
  }

  it('holds the call for the chat whose session reported it', async () => {
    findChat.mockImplementation((provider, id) => (id === 's1' ? 7 : undefined))
    expect(
      await post('codex', { session_id: 's1', tool_use_id: 't1', tool_name: 'Bash', tool_input: { command: 'ls' } }),
    ).toEqual({})
    expect(holdTool).toHaveBeenLastCalledWith(7, { id: 't1', name: 'Bash', input: { command: 'ls' } })
    expect(
      await post('antigravity', {
        conversationId: 's1',
        toolCall: { id: 't2', name: 'write_file', args: { Path: 'a' } },
      }),
    ).toEqual({})
    expect(holdTool).toHaveBeenLastCalledWith(7, { id: 't2', name: 'write_file', input: { Path: 'a' } })
  })

  it('lets everything else through', async () => {
    holdTool.mockClear()
    expect(await post('codex', { session_id: 'unknown', tool_use_id: 't', tool_name: 'Bash' })).toEqual({})
    expect(await post('codex', 'nonsense')).toEqual({})
    expect(holdTool).not.toHaveBeenCalled()
  })
})
