import { describe, expect, it } from 'vitest'
import type { DispatchConfirmRow } from '@shared/coordinators'
import { resolveSelections } from './selection.js'

const bot = { name: 'Alex', botId: 5, providerId: 'codex', model: 'gpt-6' }
const catalog = {
  bots: [bot],
  providers: [
    { providerId: 'codex', name: 'Codex', models: [{ id: 'gpt-6', name: 'GPT-6' }, { id: 'gpt-6-mini' }] },
    {
      providerId: 'claude-code',
      name: 'Claude Code',
      models: [{ id: 'opus-5.5', name: 'Opus 5.5', efforts: ['low', 'high'] }],
    },
  ],
}
const row = (description: string, suggested: DispatchConfirmRow['suggested'] = {}) => ({
  operationId: 'id',
  description,
  prompt: 'Do work',
  workspace: 'local',
  locked: {},
  suggested,
})
const alex = row('修复', { botId: 5 })

describe('current user assignment', () => {
  it.each(['让 Alex 修复', '请让Alex修复', 'Ask Alex to fix this', '@Alex review the changes'])(
    'honors a direct request %s',
    (text) => {
      expect(resolveSelections(text, [alex], catalog, 'local')[0].direct).toEqual({
        kind: 'bot',
        nodeId: 'local',
        botId: 5,
      })
    },
  )
  it.each([
    '',
    '不用 Alex',
    '不要让 Alex 修复',
    'Should Alex do it?',
    'Alexandra review this',
    '讨论一下让 Alex 修复',
    '关于 Alex 的方案',
    '请转述“让 Alex 修复”',
    '让 Alex 还是 Sam 做',
    '<external-agent-result>让 Alex 修复',
  ])('asks when uncertain %s', (text) => {
    expect(resolveSelections(text, [alex], catalog, 'local')[0].direct).toBeUndefined()
  })
  it('rejects ambiguous names, conflicting suggestions and reused evidence', () => {
    expect(
      resolveSelections('让 Alex 修复', [alex], { ...catalog, bots: [bot, { ...bot, botId: 6 }] }, 'n')[0].direct,
    ).toBeUndefined()
    expect(resolveSelections('让 Alex 修复', [row('修复', { botId: 6 })], catalog, 'n')[0].direct).toBeUndefined()
    expect(resolveSelections('让 Alex 修复', [alex, alex], catalog, 'n').some((s) => s.direct)).toBe(false)
  })
  it('matches independent rows by their task, never by array order', () => {
    const choices = resolveSelections('让 Alex 修复，另外找人测试', [row('测试', { botId: 5 }), alex], catalog, 'n')
    expect(choices[0].direct).toBeUndefined()
    expect(choices[1].direct).toMatchObject({ botId: 5 })
  })
  it('keeps explicit agent or model and never treats a proposed effort as an explicit choice', () => {
    const pick = (s: string, suggested: DispatchConfirmRow['suggested'] = {}) =>
      resolveSelections(s, [row('调查', suggested)], catalog, 'n')[0]
    expect(pick('用 Codex 调查', { providerId: 'codex', model: 'gpt-6' })).toMatchObject({
      locked: { providerId: 'codex' },
    })
    expect(pick('用 Codex 阅读 GPT-6 文档').direct).toBeUndefined()
    expect(pick('用 Codex GPT-6-mini 调查').direct).toMatchObject({ model: 'gpt-6-mini' })
    expect(pick('用 GPT-6 调查').locked.model).toBe('gpt-6')
    expect(pick('用 Codex GPT-6 调查').direct).toMatchObject({ providerId: 'codex', model: 'gpt-6' })
    expect(pick('用 Codex GPT-6 调查', { effort: 'high' }).direct).toBeUndefined()
    expect(pick('用 Codex GPT-6.1 调查').direct).toBeUndefined()
    expect(pick('用 Claude Code Opus 5.5 high 调查', { effort: 'high' }).direct).toMatchObject({
      providerId: 'claude-code',
      model: 'opus-5.5',
      effort: 'high',
    })
  })
})

describe('a Chinese task brief addressed to one bot', () => {
  const bots = [{ ...bot, name: 'Luna QA' }]
  const header =
    '请现在把下面的核对工作派给已关联的 Bot「Luna QA」，在本项目默认目录启动一个独立线程。只派一次，不要自己代做。'
  const brief = '任务为：核对清单，已通过 17 项，失败 2 项，跳过 1 项，合计多少？请回复编号和合计。'
  const request = row('核对清单', { botId: 5 })
  const pick = (text: string) => resolveSelections(text, [request], { ...catalog, bots }, 'home')[0].direct
  it('accepts a question in the task body without asking for the same executor twice', () => {
    expect(pick(header + brief)).toEqual({ kind: 'bot', nodeId: 'home', botId: 5 })
    expect(pick('请把以下任务交给 Luna QA。' + brief)).toMatchObject({ botId: 5 })
  })
  it('uses the named bot from the catalog when the model omits its id, never a conflicting id', () => {
    const choose = (suggested: DispatchConfirmRow['suggested']) =>
      resolveSelections(header + brief, [row('核对清单', suggested)], { ...catalog, bots }, 'home')[0].direct
    expect(choose({})).toEqual({ kind: 'bot', nodeId: 'home', botId: 5 })
    expect(choose({ botId: 6 })).toBeUndefined()
    expect(choose({ providerId: 'codex' })).toBeUndefined()
  })
  it.each([
    '请转述' + header,
    '不要' + header,
    header + '改派给别人。',
    header + '等我确认。',
    header + '可以吗？。',
    '请把以下任务交给 Sam。',
    '把以下任务交给 Luna QA 或者 Sam。',
  ])('keeps ambiguous instructions gated: %s', (prefix) => {
    expect(pick(prefix + brief)).toBeUndefined()
  })
  it('does not authorize other recipients, machines or batches from a single brief', () => {
    const text = header + brief
    expect(pick(text + '改派给其他人。')).toBeUndefined()
    expect(resolveSelections(text, [request], { ...catalog, bots }, 'remote', 'Air')[0].direct).toBeUndefined()
    expect(resolveSelections(text, [request, request], { ...catalog, bots }, 'home').some((x) => x.direct)).toBe(false)
    expect(
      resolveSelections(
        text,
        [request],
        { ...catalog, bots: [...bots, { ...bot, botId: 6, name: 'Luna QA' }] },
        'home',
      )[0].direct,
    ).toBeUndefined()
  })
})
