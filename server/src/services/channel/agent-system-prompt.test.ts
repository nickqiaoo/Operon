import { describe, expect, it } from 'vitest'
import { buildPeerFollowUpPrompt, buildRecoveryPrompt, buildThreadStartPrompt, buildWakeUpPrompt } from './agent-system-prompt.js'

const line = '[target=#test msg=0000000b time=2026-11-22 19:15:25 sender=user type=user] 在么'

describe('wake-up prompts carry the messages themselves', () => {
  it('hands over the unread messages, already read, with no "go check" step', () => {
    const text = buildWakeUpPrompt('#test', { lines: [line], omitted: 0 })
    expect(text).toContain('New messages in #test (now marked read):')
    expect(text).toContain(line)
    expect(text).not.toContain('Call check_messages')
  })

  it('points to read_history for older messages it leaves out', () => {
    expect(buildWakeUpPrompt('#test', { lines: [line], omitted: 5 })).toContain('5 earlier unread message(s) not shown')
  })

  it('says so when nothing is unread', () => {
    expect(buildWakeUpPrompt('#test', { lines: [], omitted: 0 })).toContain('There are no unread messages in #test.')
  })

  it('states the follow-up limit without requesting an answer', () => {
    const text = buildPeerFollowUpPrompt('#test', { lines: [line], omitted: 0 }, true)
    expect(text).toContain(line)
    expect(text).not.toContain('Reply only')
    expect(text).toContain('last agent-to-agent follow-up')
  })

  it('recovery identifies the restart without directing the agent to resume work', () => {
    const text = buildRecoveryPrompt('#test', { lines: [line], omitted: 0 })
    expect(text).toContain('restart')
    expect(text).not.toContain('continue where you left off')
    expect(text).toContain(line)
  })

  it('separates history from unread messages without assigning work', () => {
    const messages = { identity: 'You are @Nova.', earlier: ['prior post'], lines: [line], omitted: 0 }
    const channel = buildWakeUpPrompt('#test', messages)
    const thread = buildThreadStartPrompt({ target: '#test:abc', context: [], root: 'root', earlier: [], messages, busy: [] })
    for (const prompt of [channel, thread]) {
      expect(prompt).toContain('You are @Nova.')
      expect(prompt.indexOf('prior post')).toBeLessThan(prompt.indexOf(line))
      expect(prompt).not.toMatch(/reply in|do what|update_thread|require action|requests you should/i)
    }
  })
})
