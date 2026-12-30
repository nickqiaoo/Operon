import type { UIMessage } from 'ai'
import { expect, it } from 'vitest'
import { BOT_AVATAR_IDS, BOT_EYES } from './bot-avatars'
import { botNotificationText, botReplyText, notificationIcon } from './notification-sender'

it('selects the exact Bot tile before the model provider, including legacy avatar defaults', () => {
  const icons = BOT_AVATAR_IDS.flatMap((shell) =>
    BOT_EYES.map((eyes) => notificationIcon({ id: 1, name: 'Mira', avatarId: `${shell}:${eyes}` }, 'codex')),
  )
  expect(icons).toEqual(Array.from({ length: 96 }, (_, index) => `ic_bot_${index}`))
  expect(notificationIcon({ id: 2, name: 'Mira' })).toBe('ic_bot_9')
  expect(notificationIcon(undefined, 'codex')).toBe('ic_provider_openai')
  expect(notificationIcon(undefined, 'claude-code')).toBe('ic_provider_claude')
  expect(notificationIcon(undefined, 'unknown')).toBeUndefined()
})

it('keeps progress, approvals, follow-ups and replaced replies out of Bot previews', () => {
  const reply = (...parts: UIMessage['parts']) => botReplyText({ id: '1', role: 'assistant', parts })
  const progress = { type: 'text', text: 'Progress' } as const
  expect(reply(progress, { type: 'data-injected-input', data: { id: '2', text: 'Follow up' } })).toBeUndefined()
  expect(reply(progress, { type: 'text', state: 'streaming', text: 'Incomplete' })).toBeUndefined()
  expect(reply({ ...progress, providerMetadata: { runtime: { questions: ['Review?'] } } })).toBeUndefined()
  expect(reply({ ...progress, providerMetadata: { runtime: { superseded: true } } })).toBeUndefined()
  expect(reply(progress, { type: 'text', text: 'Final' })).toBe('Final')
  const sent = (text: string) => ({ type: 'text', text, providerMetadata: { operon: { sent: true } } }) as const
  const tool = {
    type: 'dynamic-tool',
    toolName: 'write',
    toolCallId: 'c',
    state: 'output-available',
    input: {},
    output: '',
  } as const
  expect(reply(sent('On it'), tool, sent('Done'), tool)).toBe('Done')
})

it('formats a one-line preview and truncates without splitting an emoji', () => {
  expect(botNotificationText('**Review**\n\n[Completed](https://example.org)\n```\nprivate code')).toBe(
    'Review Completed',
  )
  expect(botNotificationText('```txt\ncommands\n```')).toBe('New message')
  expect(botNotificationText('🌟'.repeat(181))).toBe('🌟'.repeat(179) + '…')
})
