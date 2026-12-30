// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import type { UIMessage } from 'ai'
import { expect, it, vi } from 'vitest'
import { formatThreadMessage, parseThreadMessage } from '@shared/thread-message'
import { ProjectThreads } from '@/components/logical-project/project-thread-context'
import type { WorkItem } from '@shared/coordinators'
import { automatedTrigger } from './automated-turn'
import { buildChatNavigatorEntries } from './ChatNavigator'
import { threadSendOf } from './compact-tool/ThreadSend'
import { ThreadPeerMessage } from './PeerMessage'
import { steerPreview } from './steer-message'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const wire = formatThreadMessage({
  from: 'Checkout page',
  threadId: 'link-b',
  branch: 'checkout',
  text: 'Is the price in cents?\nI round on my side.',
})
const received: UIMessage = {
  id: 'p1',
  role: 'user',
  parts: [{ type: 'text', text: wire }],
  metadata: { threadMessage: { fromChatId: 7, linkId: 'link-b', title: 'Checkout page' } },
}

it('shows who asked and what, folded to the first line, and opens that thread', async () => {
  const open = vi.fn()
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const items = [{ linkId: 'link-b', chat: { nodeId: 'studio', chatId: 7 } }] as WorkItem[]
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        <ProjectThreads.Provider value={{ nodeId: 'studio', items, open }}>
          <ThreadPeerMessage message={parseThreadMessage(wire)!} />
        </ProjectThreads.Provider>
      </IntlProvider>,
    ),
  )
  expect(host.textContent).toContain('Checkout page')
  expect(host.textContent).toContain('Is the price in cents?')
  expect(host.textContent).not.toContain('I round on my side.')
  const [title, more] = host.querySelectorAll('button')
  await act(async () => more.click())
  expect(host.textContent).toContain('I round on my side.')
  expect(host.textContent).not.toContain('not from the user')
  await act(async () => title.click())
  expect(open).toHaveBeenCalledWith(7, 'studio')
  await act(async () => root.unmount())
})

it('is never read as something the user said', () => {
  expect(automatedTrigger(received)).toBe('silent')
  expect(buildChatNavigatorEntries([received])[0].title).toBe(
    'Checkout page: Is the price in cents? I round on my side.',
  )
  expect(steerPreview(wire, 'Quote')).toBe('Checkout page: Is the price in cents?\nI round on my side.')
})

it('reads what became of a sent message, however the provider wraps it', () => {
  const name = 'mcp__project_threads__project_thread_send'
  const input = { thread_id: 'link-b', message: 'Hi' }
  const text = JSON.stringify({ sent: true, to: 'Checkout page', delivery: 'steered' })
  for (const output of [
    text,
    { content: [{ type: 'text', text }] },
    { result: { content: [{ type: 'text', text }] } },
  ]) {
    expect(threadSendOf(name, input, { output, finished: true })).toEqual({ threadId: 'link-b', to: 'Checkout page' })
  }
  expect(threadSendOf('project_threads_project_thread_send', input, { finished: false })).toEqual({
    threadId: 'link-b',
  })
  expect(
    threadSendOf(name, input, {
      output: { content: [{ type: 'text', text: 'The user stopped it.' }] },
      finished: true,
    }),
  ).toEqual({ threadId: 'link-b', refused: 'The user stopped it.' })
  expect(threadSendOf(name, input, { errorText: 'No such thread', finished: true })?.refused).toBe('No such thread')
  expect(threadSendOf('mcp__external_agent__external_agent_send', input, { finished: true })).toBeUndefined()
})
