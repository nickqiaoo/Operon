import { describe, expect, it } from 'vitest'
import type { ExternalAgentBinding } from '@shared/external-agent'
import { chatBinding, roleName, type CoordinatorRole } from './role.js'

const binding = (over: Partial<ExternalAgentBinding> = {}): ExternalAgentBinding => ({
  agentId: 'a',
  parentChatId: 1,
  description: 'Fix',
  model: 'default',
  operationId: 'op',
  ...over,
})
const meta = (externalAgent?: ExternalAgentBinding) => ({ metadata: externalAgent ? { externalAgent } : {} })

describe('chatBinding', () => {
  it('classifies a chat from its stored binding alone', () => {
    expect(chatBinding(undefined).kind).toBe('none')
    expect(chatBinding(meta()).kind).toBe('none')
    expect(chatBinding(meta(binding())).kind).toBe('thread')
    expect(chatBinding(meta(binding({ worker: 'private' })))).toMatchObject({ kind: 'worker', worker: 'private' })
    expect(chatBinding(meta(binding({ assistantActivityId: 'act' }))).kind).toBe('activity')
  })

  it('treats webhook workers and triggered threads as isolated before anything else', () => {
    expect(chatBinding(meta(binding({ worker: 'webhook' }))).kind).toBe('isolated')
    expect(chatBinding(meta(binding({ trigger: true }))).kind).toBe('isolated')
    // Isolation wins over the assistant: its output must still never reach a privileged parent.
    expect(chatBinding(meta(binding({ trigger: true, assistantActivityId: 'act' }))).kind).toBe('isolated')
  })
})

describe('roleName', () => {
  it('names every role the way tool scoping reads it', () => {
    const project = { kind: 'project', logicalProjectId: 'p' } as const
    const bot = { kind: 'bot', botId: 3 } as const
    const roles: [CoordinatorRole, string][] = [
      [{ kind: 'side', owner: project }, 'side'],
      [{ kind: 'main', owner: project, self: project }, 'project'],
      [{ kind: 'main', owner: bot, self: bot }, 'bot'],
      // A main chat that also mirrors a remote thread still speaks as itself.
      [{ kind: 'main', owner: project, self: bot }, 'bot'],
      [{ kind: 'thread', owner: project, binding: binding() }, 'thread'],
      [{ kind: 'worker', owner: bot, binding: binding({ worker: 'scheduled' }) }, 'worker'],
    ]
    for (const [role, name] of roles) expect(roleName(role)).toBe(name)
  })
})
