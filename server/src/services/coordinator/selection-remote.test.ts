import { describe, expect, it } from 'vitest'
import { resolveSelections } from './selection.js'

const catalog = {
  bots: [{ name: 'Alex', botId: 7, providerId: 'codex', model: 'gpt-6' }],
  providers: [{ name: 'Codex', providerId: 'codex', models: [{ id: 'gpt-6' }] }],
}
const row = { description: '修复', prompt: 'fix', operationId: 'one', workspace: 'ws', locked: {}, suggested: {} }
const pick = (text: string, label = 'Air') => resolveSelections(text, [row], catalog, 'air-id', label)[0]

describe('remote assignments', () => {
  it.each(['让 Air 上的 Alex 修复', '让Alex在Air上修复', '请在 Air 上让 Alex 修复', 'Ask Alex on Air to fix'])(
    'handles %s',
    (text) => {
      expect(pick(text).direct).toEqual({ kind: 'bot', botId: 7, nodeId: 'air-id' })
    },
  )
  it.each([
    '让 Air 修复',
    '让 Alex 修复',
    '在 Mac 上让 Alex 修复',
    '让 Alex 修复 Air',
    '不要让 Air 上的 Alex 修复',
    '让 Air Pro 上的 Alex 修复',
    '让 Air 上的 Alex 修复？',
    'Ask Alex on Airport to fix',
  ])('confirms %s', (text) => {
    expect(pick(text).direct).toBeUndefined()
  })
  it('retains explicit provider settings when the machine is ambiguous', () => {
    expect(pick('用 Codex GPT-6 修复')).toEqual({ locked: { providerId: 'codex', model: 'gpt-6' } })
    expect(pick('用 Air 上的 Codex GPT-6 修复').direct).toMatchObject({ providerId: 'codex', model: 'gpt-6' })
    expect(pick('让 Air 上的 Alex 修复', '').direct).toBeUndefined()
  })
})
