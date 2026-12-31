import { expect, it } from 'vitest'
import type { MemoryFact } from '../memory/types.js'
import { serializeTranscript } from './extractor.js'

const chunk = { messages: [{ role: 'user' as const, content: 'We moved to Tokyo.' }], lastSourceIndex: 3, overlap: 0 }

it('lists what the chat has recorded already, so that only the rest is written', () => {
  const fact: MemoryFact = {
    id: 12,
    page: 'acme',
    text: 'Acme deploys to Tokyo.',
    reason: null,
    source: 'chat:7',
    since: null,
    created_at: 0,
    updated_at: 0,
  }
  const text = serializeTranscript(chunk, { recorded: [fact] })
  expect(text).toContain('- #12 acme: Acme deploys to Tokyo.')
  expect(text.indexOf('#12')).toBeLessThan(text.indexOf('<transcript>'))
  expect(serializeTranscript(chunk, { recorded: [] })).not.toContain('Already in memory')
})
