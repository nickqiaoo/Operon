import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { silentReport } from './turn.js'

const background = { parent: 1, request: 'report', batch: [], background: true }
const reply = (text: string): UIMessage => ({
  id: 'answer', role: 'assistant', parts: [{ type: 'text', text }],
})

describe('silentReport', () => {
  it.each([
    '', ' \n', '[[NO_REPLY]]', 'NO_REPLY', 'NO_REPLY残\n', '[[NO_REPLY]]残',
    '**[[no-reply]]**', '`NO_REPLY`.', '［［ＮＯ＿ＲＥＰＬＹ］］', 'NO_\u200bREPLY', 'no reply',
  ])('keeps a standalone bot silence response private (%j)', text => {
    expect(silentReport(background, reply(text), true)).toBe(true)
  })

  it.each([
    'No reply yet.', 'NO_REPLY is a marker.', 'NO_REPLY残留', 'NO_REPLY: 1',
    '[[NO_REPLY]]\nRelease failed.', 'Release complete.\nNO_REPLY', 'noreply@example.org',
  ])('keeps substantive updates visible (%j)', text => {
    expect(silentReport(background, reply(text), true)).toBe(false)
  })

  it('only interprets markers on background bot turns', () => {
    const marker = reply('[[NO_REPLY]]')
    expect(silentReport(undefined, marker, true)).toBe(false)
    expect(silentReport({ ...background, background: false }, marker, true)).toBe(false)
    expect(silentReport(background, marker, false)).toBe(false)
  })
})
