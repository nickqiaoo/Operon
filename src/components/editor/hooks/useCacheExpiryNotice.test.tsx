// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLAUDE_CACHE_TTL_MS, useCacheExpiryNotice } from './useCacheExpiryNotice'

let root: Root
let host: HTMLElement
const user = { role: 'user' }
const reply = { role: 'assistant' }

function Notice({ messages, generating }: { messages: { role: string }[]; generating: boolean }) {
  const { showCacheExpiredNotice } = useCacheExpiryNotice({
    isClaudeCode: true,
    messages,
    isGenerating: generating,
    lastMessageAt: 1,
  })
  return showCacheExpiredNotice ? 'expired' : null
}

function render(messages: { role: string }[], generating = false) {
  act(() => root.render(<Notice messages={messages} generating={generating} />))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.setSystemTime(2 * CLAUDE_CACHE_TTL_MS)
  host = document.createElement('div')
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('ignores the creation time of an empty chat and a prompt without a reply', () => {
  render([])
  expect(host.textContent).toBe('')
  render([user])
  act(() => vi.advanceTimersByTime(CLAUDE_CACHE_TTL_MS))
  expect(host.textContent).toBe('')
})

it('starts the first idle window after the reply, even in a pre-created chat', () => {
  render([])
  render([user], true)
  render([user, reply], true)
  render([user, reply])
  act(() => vi.advanceTimersByTime(CLAUDE_CACHE_TTL_MS - 1))
  expect(host.textContent).toBe('')
  act(() => vi.advanceTimersByTime(1))
  expect(host.textContent).toBe('expired')
})

it('warns on reopening old replies and removes the notice on clear', () => {
  render([user, reply])
  expect(host.textContent).toBe('expired')
  render([])
  expect(host.textContent).toBe('')
})
