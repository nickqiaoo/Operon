import { describe, expect, it } from 'vitest'
import type { DispatchConfirmInput, DispatchConfirmRow } from '@shared/coordinators'
import {
  buildAnswers,
  canSubmit,
  dispatchConfirmInput,
  initialChoice,
  isDispatchConfirmForm,
  rowProblem,
  type RowChoice,
} from './dispatch-confirm'
import { isCompactEligible } from './compact-tool/isCompactEligible'

const row = (over: Partial<DispatchConfirmRow> = {}): DispatchConfirmRow => ({
  operationId: 'op-1',
  description: 'Investigate the crash',
  prompt: 'Find why it crashes',
  workspace: 'operon / main',
  locked: {},
  suggested: {},
  ...over,
})
const input = (runs: DispatchConfirmRow[] = [row()]): DispatchConfirmInput => ({
  runs,
  providers: [
    {
      providerId: 'codex',
      name: 'Codex',
      models: [{ id: 'gpt-6', name: 'GPT-6', efforts: ['low', 'high'] }, { id: 'gpt-6-mini' }],
    },
    { providerId: 'claude', name: 'Claude Code', models: [{ id: 'opus' }], efforts: ['medium'] },
  ],
  bots: [{ botId: 7, name: 'Alex', providerId: 'codex', model: 'gpt-6' }],
})

describe('recognising the form', () => {
  it("takes only the server's own tool with the form's shape", () => {
    expect(
      isDispatchConfirmForm({
        type: 'dynamic-tool',
        toolName: 'dispatch_confirm',
        input: input() as unknown as Record<string, unknown>,
      }),
    ).toBe(true)
    // The earlier yes/no confirm, an agent's own MCP tool, an empty form: ordinary rendering.
    expect(
      isDispatchConfirmForm({
        type: 'dynamic-tool',
        toolName: 'dispatch_confirm',
        input: { executor: 'Codex / gpt-6', task: 'x' },
      }),
    ).toBe(false)
    expect(
      isDispatchConfirmForm({
        type: 'dynamic-tool',
        toolName: 'mcp__operon__dispatch_confirm',
        input: input() as unknown as Record<string, unknown>,
      }),
    ).toBe(false)
    expect(dispatchConfirmInput({ ...input(), runs: [] })).toBeNull()
    expect(dispatchConfirmInput({ ...input(), runs: [{ description: 'no id' }] })).toBeNull()
  })

  it('never folds the form into a compact tool row', () => {
    expect(
      isCompactEligible({
        type: 'dynamic-tool',
        toolName: 'dispatch_confirm',
        input: input() as unknown as Record<string, unknown>,
        state: 'approval-requested',
      }),
    ).toBe(false)
    expect(
      isCompactEligible({
        type: 'dynamic-tool',
        toolName: 'dispatch_confirm',
        input: input() as unknown as Record<string, unknown>,
        state: 'output-available',
      }),
    ).toBe(false)
  })
})

describe('prefill', () => {
  it('uses a suggested Bot when nothing is locked', () => {
    expect(initialChoice(row({ suggested: { botId: 7 } }), input())).toEqual({
      selected: true,
      executor: 'bot',
      botId: 7,
    })
  })

  it('keeps to agent and model when any field is locked, even with a Bot suggested', () => {
    const r = row({ locked: { providerId: 'codex' }, suggested: { botId: 7, model: 'gpt-6' } })
    expect(initialChoice(r, input())).toEqual({
      selected: true,
      executor: 'provider',
      providerId: 'codex',
      model: 'gpt-6',
    })
  })

  it('drops suggestions this machine does not offer, and adds no default', () => {
    expect(initialChoice(row({ suggested: { providerId: 'codex', model: 'gpt-9', effort: 'high' } }), input())).toEqual(
      { selected: true, executor: 'provider', providerId: 'codex' },
    )
    expect(
      initialChoice(row({ suggested: { providerId: 'codex', model: 'gpt-6', effort: 'ultra' } }), input()),
    ).toEqual({ selected: true, executor: 'provider', providerId: 'codex', model: 'gpt-6' })
    expect(initialChoice(row(), input())).toEqual({ selected: true, executor: 'provider' })
  })
})

describe('what can be submitted', () => {
  it('needs a full runner for every chosen row, and at least one chosen row', () => {
    const runs = [row(), row({ operationId: 'op-2' })]
    const choices: Record<string, RowChoice> = {
      'op-1': { selected: true, executor: 'provider', providerId: 'codex' },
      'op-2': { selected: false, executor: 'provider' },
    }
    expect(canSubmit(input(runs), choices)).toBe(false)
    choices['op-1'] = { ...choices['op-1'], model: 'gpt-6' }
    expect(canSubmit(input(runs), choices)).toBe(true)
    choices['op-1'] = { ...choices['op-1'], selected: false }
    expect(canSubmit(input(runs), choices)).toBe(false)
  })

  it('waits for an agent when the named model is available', () => {
    const r = row({ locked: { model: 'gpt-6' } })
    const choice = initialChoice(r, input())
    expect(rowProblem(r, choice, input())).toBe('missing-runner')
    expect(rowProblem(r, { ...choice, providerId: 'codex' }, input())).toBeNull()
    expect(rowProblem(r, { ...choice, providerId: 'codex', effort: 'invalid' }, input())).toBe('unavailable')
  })

  it('flags a locked runner this machine lacks, and a Bot on a locked row', () => {
    const missing = row({ locked: { providerId: 'gemini' } })
    expect(
      rowProblem(missing, { selected: true, executor: 'provider', providerId: 'gemini', model: 'x' }, input()),
    ).toBe('unavailable')
    const lockedModel = row({ locked: { model: 'gpt-1' } })
    expect(
      rowProblem(lockedModel, { selected: true, executor: 'provider', providerId: 'codex', model: 'gpt-1' }, input()),
    ).toBe('unavailable')
    expect(
      rowProblem(row({ locked: { effort: 'high' } }), { selected: true, executor: 'bot', botId: 7 }, input()),
    ).toBe('unavailable')
    // Left out, it is no obstacle.
    expect(rowProblem(missing, { selected: false, executor: 'provider' }, input())).toBeNull()
  })
})

describe('the answer', () => {
  it("has one entry per row in order, with exactly the contract's fields", () => {
    const runs = [row(), row({ operationId: 'op-2' }), row({ operationId: 'op-3' }), row({ operationId: 'op-4' })]
    const answers = buildAnswers(input(runs), {
      'op-1': { selected: true, executor: 'bot', botId: 7, providerId: 'codex', model: 'stale' },
      'op-2': { selected: true, executor: 'provider', providerId: 'codex', model: 'gpt-6', effort: 'high', botId: 7 },
      'op-3': { selected: true, executor: 'provider', providerId: 'claude', model: 'opus' },
      'op-4': { selected: false, executor: 'provider', providerId: 'codex', model: 'gpt-6' },
    })
    expect(answers).toStrictEqual([
      { operationId: 'op-1', selected: true, botId: 7 },
      { operationId: 'op-2', selected: true, providerId: 'codex', model: 'gpt-6', effort: 'high' },
      { operationId: 'op-3', selected: true, providerId: 'claude', model: 'opus' },
      { operationId: 'op-4', selected: false },
    ])
  })
})

describe('the permission mode', () => {
  const form = (suggested: DispatchConfirmRow['suggested'] = {}): DispatchConfirmInput => ({
    ...input([row({ suggested: { providerId: 'claude-code', model: 'opus', ...suggested } })]),
    providers: [
      {
        providerId: 'claude-code',
        name: 'Claude Code',
        modes: ['default', 'auto', 'plan'].map((id) => ({ id, name: id })),
        models: [{ id: 'opus' }, { id: 'haiku', supportsAutoMode: false }],
      },
    ],
  })
  const sent = (f: DispatchConfirmInput, over: Partial<RowChoice> = {}) =>
    buildAnswers(f, { 'op-1': { ...initialChoice(f.runs[0], f), ...over } })[0]

  it('answers with auto by default, what it ran in before, or what was picked', () => {
    expect(sent(form())).toMatchObject({ modeId: 'auto' })
    expect(sent(form({ modeId: 'plan' }))).toMatchObject({ modeId: 'plan' })
    expect(sent(form({ modeId: 'plan' }), { modeId: 'default' })).toMatchObject({ modeId: 'default' })
    expect(sent(form(), { model: 'haiku' })).toMatchObject({ modeId: 'default' })
  })
})
