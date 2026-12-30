// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { botKeys } from '@/lib/bot-queries'
import type { ActiveEntry } from '@/lib/active-conversations'
import { AgentIcon } from './ActiveConversations'

it('draws the correct Bot for local and remote chats that share an id', () => {
  const client = new QueryClient()
  client.setQueryData(botKeys.list(), [{ id: 1, avatarId: 'fox:hearts' }])
  client.setQueryData(botKeys.list('air'), [{ id: 1, avatarId: 'wizard:stars' }])
  const entry: ActiveEntry = {
    key: 'chat:1',
    chatId: 1,
    group: 'recent',
    botId: 1,
    title: '#design · Mira',
    projectId: null,
    workspaceId: null,
    at: 1,
  }
  const render = (nodeId?: string) =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AgentIcon entry={{ ...entry, nodeId }} group="recent" providerId="codex" />
      </QueryClientProvider>,
    )
  expect(render()).toContain('data-bot-avatar="fox:hearts"')
  expect(render('air')).toContain('data-bot-avatar="wizard:stars"')
  client.clear()
})
