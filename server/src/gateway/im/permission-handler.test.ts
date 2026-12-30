import { describe, expect, it } from 'vitest'
import { permissionChoices } from './permission-handler.js'

describe('permissionChoices', () => {
  it('offers Allow and Deny only when the agent sent no options', () => {
    expect(permissionChoices(undefined).map((choice) => choice.id)).toEqual(['allow', 'deny'])
  })

  it('makes one button per option, with the rule a lasting allow adds', () => {
    const choices = permissionChoices([
      { id: 'allow-once', tone: 'allow', scope: 'once' },
      {
        id: 'dont-ask-again',
        tone: 'allow',
        scope: 'project',
        rule: 'Bash(npm test *)',
        savedTo: '.claude/settings.local.json',
      },
      { id: 'reject', tone: 'reject' },
    ])
    expect(choices).toEqual([
      { id: 'opt:allow:allow-once', label: '✅ Allow' },
      { id: 'opt:allow:dont-ask-again', label: '🔒 Always allow in this project · Bash(npm test *)' },
      { id: 'opt:reject:reject', label: '❌ Deny' },
    ])
  })

  it("keeps an ACP agent's own names and cuts a long rule", () => {
    const choices = permissionChoices([
      { id: 'allow-once', tone: 'allow', scope: 'once', label: 'Allow once' },
      { id: 'allow-always', tone: 'allow', label: 'Allow always' },
      { id: 'session', tone: 'allow', scope: 'session', rule: 'x'.repeat(60) },
      { id: 'reject-once', tone: 'reject', label: 'Reject' },
    ])
    expect(choices.map((choice) => choice.label)).toEqual([
      '✅ Allow once',
      '🔒 Allow always',
      `🔒 Allow for this chat · ${'x'.repeat(39)}…`,
      '❌ Reject',
    ])
  })
})
