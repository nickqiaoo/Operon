import { describe, expect, it } from 'vitest'
import { readUIMessageStream, type UIMessage } from 'ai'
import { chooseApprovalOption } from './approval-options.js'
import { toUIMessageStream, APPROVAL_OPTIONS_PART } from './ai-sdk/index.js'
import { claudeApprovalOptions, CLAUDE_DONT_ASK_AGAIN } from './providers/claude/approval-options.js'
import { acpApprovalOptions } from './providers/acp/permission-choice.js'
import { opencodeApprovalOptions, opencodeReply } from './providers/opencode/approval-options.js'
import { copilotApprovalChoices, copilotPermissionResult } from './providers/copilot/approval-options.js'
import type { ApprovalOption, RuntimeStreamPart } from './types.js'

// Request shapes below are copied from real prompts (agent CLIs as of 2026-12-11).

describe('chooseApprovalOption', () => {
  const options: ApprovalOption[] = [
    { id: 'once', tone: 'allow', scope: 'once' },
    { id: 'session', tone: 'allow', scope: 'session' },
    { id: 'no', tone: 'reject' },
  ]

  it('takes a named option of the right tone', () => {
    expect(chooseApprovalOption(options, { type: 'allow', optionId: 'session' })?.id).toBe('session')
    expect(chooseApprovalOption(options, { type: 'deny', optionId: 'session' })?.id).toBe('no')
  })

  it('reads plain allow as allow-once, allow-always as the allow that lasts longest', () => {
    expect(chooseApprovalOption(options, { type: 'allow' })?.id).toBe('once')
    expect(chooseApprovalOption(options, { type: 'allow-always' })?.id).toBe('session')
    const withForever: ApprovalOption[] = [...options, { id: 'forever', tone: 'allow', scope: 'user' }]
    expect(chooseApprovalOption(withForever, { type: 'allow-always' })?.id).toBe('forever')
  })

  it('falls back to allow-once when nothing outlasts the call', () => {
    expect(chooseApprovalOption([options[0], options[2]], { type: 'allow-always' })?.id).toBe('once')
  })
})

describe('Claude Code options', () => {
  it('turns a Bash suggestion into a project rule saved to settings.local.json', () => {
    const options = claudeApprovalOptions(
      [
        {
          type: 'addRules',
          rules: [{ toolName: 'Bash', ruleContent: 'npm test *' }],
          behavior: 'allow',
          destination: 'localSettings',
        } as never,
      ],
      '.claude',
    )
    expect(options).toEqual([
      { id: 'allow-once', tone: 'allow', scope: 'once' },
      {
        id: CLAUDE_DONT_ASK_AGAIN,
        tone: 'allow',
        scope: 'project',
        rule: 'Bash(npm test *)',
        savedTo: '.claude/settings.local.json',
      },
      { id: 'reject', tone: 'reject' },
    ])
  })

  it('turns an edit suggestion into acceptEdits for the session', () => {
    const options = claudeApprovalOptions([{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }], '.claude')
    expect(options[1]).toEqual({ id: CLAUDE_DONT_ASK_AGAIN, tone: 'allow', scope: 'session', rule: 'acceptEdits mode' })
  })

  it('offers no "don\'t ask again" without suggestions', () => {
    expect(claudeApprovalOptions(undefined, '.claude').map((option) => option.id)).toEqual(['allow-once', 'reject'])
  })
})

describe('ACP options', () => {
  it("keeps the agent's own options and names (Cursor)", () => {
    expect(
      acpApprovalOptions([
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow-always', name: 'Allow always', kind: 'allow_always' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ]),
    ).toEqual([
      { id: 'allow-once', tone: 'allow', scope: 'once', label: 'Allow once' },
      { id: 'allow-always', tone: 'allow', label: 'Allow always' },
      { id: 'reject-once', tone: 'reject', label: 'Reject' },
    ])
  })

  it('has no always when the agent offers none (Antigravity)', () => {
    const options = acpApprovalOptions([
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
    ])
    expect(options.some((option) => option.tone === 'allow' && option.scope !== 'once')).toBe(false)
    expect(chooseApprovalOption(options, { type: 'allow-always' })?.id).toBe('allow')
  })
})

describe('OpenCode options', () => {
  it("saves the request's always patterns for the project", () => {
    const options = opencodeApprovalOptions({ permission: 'shell', always: ['npm test *'] })
    expect(options[1]).toEqual({ id: 'always', tone: 'allow', scope: 'project', rule: 'shell: npm test *' })
    expect(opencodeReply(options, { type: 'allow', optionId: 'always' })).toBe('always')
    expect(opencodeReply(options, { type: 'allow' })).toBe('once')
    expect(opencodeReply(options, { type: 'deny' })).toBe('reject')
  })

  it('has no always without patterns', () => {
    const options = opencodeApprovalOptions({ permission: 'edit', always: [] })
    expect(opencodeReply(options, { type: 'allow-always' })).toBe('once')
  })
})

describe('Copilot options', () => {
  it('offers no session approval for a shell prompt that cannot have one', () => {
    const choices = copilotApprovalChoices({
      kind: 'shell',
      toolCallId: 'c',
      fullCommandText: 'npm test .',
      intention: 'Run tests',
      commands: [{ identifier: 'npm test .', readOnly: false }],
      possiblePaths: [],
      possibleUrls: [],
      hasWriteFileRedirection: false,
      canOfferSessionApproval: false,
    } as never)
    expect(choices.options.map((option) => option.id)).toEqual(['approve-once', 'reject'])
    expect(copilotPermissionResult(choices, { type: 'allow-always' })).toEqual({ kind: 'approve-once' })
  })

  it('says what to remember on a session approval', () => {
    const choices = copilotApprovalChoices({
      kind: 'write',
      toolCallId: 'c',
      intention: 'Create file',
      fileName: '/w/hello.txt',
      diff: '',
      canOfferSessionApproval: true,
    } as never)
    expect(copilotPermissionResult(choices, { type: 'allow', optionId: 'approve-for-session' })).toEqual({
      kind: 'approve-for-session',
      approval: { kind: 'write' },
    })
    expect(copilotPermissionResult(choices, { type: 'deny', reason: 'no' })).toEqual({ kind: 'reject', feedback: 'no' })
  })
})

describe('UI stream', () => {
  it('puts the options beside the approval, keyed by its id', async () => {
    const options: ApprovalOption[] = [
      { id: 'once', tone: 'allow', scope: 'once' },
      { id: 'no', tone: 'reject' },
    ]
    async function* parts(): AsyncIterable<RuntimeStreamPart> {
      yield {
        type: 'tool-call',
        toolCallId: 't1',
        toolName: 'Bash',
        input: { command: 'ls' },
        dynamic: true,
      } as RuntimeStreamPart
      yield {
        type: 'tool-approval-request',
        approvalId: 'a1',
        toolCall: { type: 'tool-call', toolCallId: 't1', toolName: 'Bash', input: {}, dynamic: true },
        options,
      } as RuntimeStreamPart
    }
    let message: UIMessage | undefined
    for await (const next of readUIMessageStream({ stream: toUIMessageStream(parts(), { messageId: 'm1' }) }))
      message = next
    expect(message?.parts).toContainEqual({
      type: APPROVAL_OPTIONS_PART,
      id: 'a1',
      data: { approvalId: 'a1', options },
    })
  })
})
