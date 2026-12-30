import { renderToStaticMarkup } from 'react-dom/server'
import { IntlProvider, createIntl } from 'react-intl'
import type { UIMessage } from 'ai'
import type { ApprovalOption } from '@operon/agent-runtime'
import { describe, expect, it } from 'vitest'
import {
  APPROVAL_OPTIONS_PART,
  ApprovalOptionsProvider,
  approvalButtons,
  approvalOptionsOf,
  lastingApprovalRules,
  partitionApprovalButtons,
} from './approval-options'
import { CompactToolCall } from './compact-tool/CompactToolCall'
import { segmentMessageParts } from './compact-tool/segmentParts'

const intl = createIntl({ locale: 'en' })

describe('approval-options helpers', () => {
  it('extracts per-approval options from data-approval-options parts', () => {
    const claudeOptions: ApprovalOption[] = [
      { id: 'allow-once', tone: 'allow', scope: 'once' },
      {
        id: 'dont-ask-again',
        tone: 'allow',
        scope: 'project',
        rule: 'Bash(npm test *)',
        savedTo: '.claude/settings.local.json',
      },
      { id: 'reject', tone: 'reject' },
    ]
    const parts = [
      { type: 'text', text: 'Running tests' },
      { type: APPROVAL_OPTIONS_PART, id: 'ap-1', data: { approvalId: 'ap-1', options: claudeOptions } },
    ]
    const map = approvalOptionsOf(parts)
    expect(map.get('ap-1')?.options).toEqual(claudeOptions)
    expect(map.get('missing')).toBeUndefined()
  })

  it('falls back to Reject and Allow without fabricating Allow always', () => {
    const buttons = approvalButtons(undefined, intl)
    expect(buttons.map((b) => [b.tone, b.label, b.optionId])).toEqual([
      ['reject', 'Reject', undefined],
      ['allow', 'Allow', undefined],
    ])
  })

  it('places lasting allow options before the primary allow-once button', () => {
    const codexOptions: ApprovalOption[] = [
      { id: 'accept', tone: 'allow', scope: 'once' },
      { id: 'acceptForSession', tone: 'allow', scope: 'session', rule: 'curl -sI' },
      { id: 'execpolicy', tone: 'allow', scope: 'user', rule: 'curl -sI *', savedTo: '~/.codex/rules/default.rules' },
      { id: 'decline', tone: 'reject' },
    ]
    const { rejects, allows } = partitionApprovalButtons(approvalButtons(codexOptions, intl))
    expect(rejects.map((b) => b.optionId)).toEqual(['decline'])
    expect(allows.map((b) => [b.optionId, b.label])).toEqual([
      ['acceptForSession', 'Allow for this chat'],
      ['execpolicy', 'Always allow'],
      ['accept', 'Allow once'],
    ])
    expect(lastingApprovalRules(codexOptions).map((o) => o.id)).toEqual(['acceptForSession', 'execpolicy'])
  })
})

describe('CompactToolCall approval rendering', () => {
  it('renders provider options and saved-rule hint from ApprovalOptionsProvider', () => {
    const options: ApprovalOption[] = [
      { id: 'allow-once', tone: 'allow', scope: 'once' },
      {
        id: 'dont-ask-again',
        tone: 'allow',
        scope: 'project',
        rule: 'Bash(npm test *)',
        savedTo: '.claude/settings.local.json',
      },
      { id: 'reject', tone: 'reject' },
    ]
    const byId = new Map([['ap-1', { options }]])
    const toolPart = {
      type: 'dynamic-tool',
      toolName: 'Bash',
      toolCallId: 'call-1',
      state: 'approval-requested',
      input: { command: 'npm test' },
      approval: { id: 'ap-1' },
    }
    const markup = renderToStaticMarkup(
      <IntlProvider locale="en">
        <ApprovalOptionsProvider value={byId}>
          <CompactToolCall toolPart={toolPart} messageId="m1" partIndex={0} onPermissionDecide={async () => true} />
        </ApprovalOptionsProvider>
      </IntlProvider>,
    )

    expect(markup).toContain('data-testid="permission-reject-deny"')
    expect(markup).toContain('data-testid="permission-allow-dont-ask-again"')
    expect(markup).toContain('data-testid="permission-allow-allow"')
    expect(markup).toContain('Always allow in this project')
    expect(markup).toContain('Allow once')
    expect(markup).toContain('Always allow in this project: ')
    expect(markup).toContain('Bash(npm test *)')
    expect(markup).toContain('.claude/settings.local.json')
  })
})

describe('segmentMessageParts with data-approval-options', () => {
  it('skips data-approval-options without splitting a tool group', () => {
    const parts = [
      { type: 'dynamic-tool', toolName: 'Bash', toolCallId: 'c1', state: 'output-available', input: { command: 'ls' } },
      { type: APPROVAL_OPTIONS_PART, id: 'ap-1', data: { approvalId: 'ap-1', options: [] } },
      {
        type: 'dynamic-tool',
        toolName: 'Bash',
        toolCallId: 'c2',
        state: 'output-available',
        input: { command: 'pwd' },
      },
    ] as unknown as UIMessage['parts']
    expect(segmentMessageParts(parts, new Set())).toEqual([{ type: 'tool-group', partIndices: [0, 2] }])
  })
})
