import { expect, it } from 'vitest'
import type { MemoryFact } from '../memory/types.js'
import { serializeTranscript } from './extractor.js'
import { saidAt } from './transcript.js'

const chunk = { messages: [{ role: 'user' as const, content: 'We moved to Tokyo.' }], lastSourceIndex: 3, overlap: 0 }

it('lists what the chat has recorded already, so that only the rest is written', () => {
  const fact: MemoryFact = {
    id: 12,
    kind: 'fact',
    project: null,
    tags: ['acme'],
    text: 'Acme deploys to Tokyo.',
    reason: null,
    source: 'chat:7',
    learned_at: 0,
  }
  const text = serializeTranscript(chunk, { recorded: [fact] })
  expect(text).toContain('- #12 Acme deploys to Tokyo.')
  expect(text.indexOf('#12')).toBeLessThan(text.indexOf('<transcript>'))
  expect(serializeTranscript(chunk, { recorded: [] })).not.toContain('Already in memory')
})

it('knows when a part of a conversation was said, as far as its turns tell', () => {
  const messages = [undefined, { turnStartedAt: 5 }, { turnStartedAt: 7, turnEndedAt: 9 }, {}, { turnEndedAt: 20 }].map(
    (metadata, messageIndex) => ({ messageIndex, payload: { metadata } }),
  )
  expect([0, 1, 2, 3, 4].map((last) => saidAt(messages, last))).toEqual([undefined, 5, 9, 9, 20])
})
