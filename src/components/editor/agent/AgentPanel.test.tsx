// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, test, vi } from 'vitest'
import { AgentPanel } from './AgentPanel'

vi.mock('./agentControl', async (original) => ({
  ...(await original<typeof import('./agentControl')>()),
  mcpList: () => Promise.reject(new Error('No active session')),
}))

const client = new QueryClient()
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const onClose = () => {}
let click: (open: boolean) => void

function Chat() {
  const [open, setOpen] = useState(false)
  click = (next) => flushSync(() => setOpen(next))
  return <AgentPanel open={open} live chatId={1} providerId="claude-code" onClose={onClose} />
}

// Not under act(), which renders everything at once: the timer that unmounts the closed
// panel had already run, and React replayed its update after the click's.
test('the panel stays up when it is opened long after the chat', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  root.render(
    <IntlProvider locale="en">
      <QueryClientProvider client={client}>
        <Chat />
      </QueryClientProvider>
    </IntlProvider>,
  )
  await wait(400)
  for (let i = 0; i < 2; i++) {
    click(true)
    await wait(100)
    expect(host.querySelector('[data-testid="session-machine"]')).not.toBeNull()
    expect(host.firstElementChild?.className).toContain('opacity-100')
    click(false)
    await wait(400)
    expect(host.firstElementChild).toBeNull()
  }
  root.unmount()
})
