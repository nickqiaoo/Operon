import type { UIMessage } from 'ai'
import { expect, it } from 'vitest'
import { silentReport } from './turn.js'

const background = { parent: 1, request: 'report', batch: [], background: true }
const reply = (...parts: UIMessage['parts']): UIMessage => ({ id: 'answer', role: 'assistant', parts })

it('settles a report turn without a message only when it told the user nothing', () => {
  expect(silentReport(background, reply())).toBe(true)
  expect(silentReport(background, reply({ type: 'reasoning', text: 'Routine, skip' }))).toBe(true)
  expect(silentReport(background, reply({ type: 'text', text: 'Release failed.' }))).toBe(false)
  expect(silentReport({ ...background, background: false }, reply())).toBe(false)
  expect(silentReport(undefined, reply())).toBe(false)
})
