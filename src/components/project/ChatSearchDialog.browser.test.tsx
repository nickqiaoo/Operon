import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { userEvent } from '@vitest/browser/context'
import { expect, it, vi } from 'vitest'
import { providerLogoSrc } from '@/lib/provider-logos'
import { ChatSearchDialog } from './ChatSearchDialog'

vi.mock('@/lib/chat-queries', () => ({
  useRecentChats: () => ({ data: [{ id: 1, providerId: 'codex', title: 'Recent chat', updatedAt: 1 }] }),
  useChatSearch: (q: string) => ({ data: q === 'needle' ? [2, 3].map(chatId => ({
    chatId, providerId: chatId === 2 ? 'claude-code' : null, title: `Needle ${chatId}`, workspaceId: 4, workspaceName: 'main',
    updatedAt: 1, snippet: '<img> \u0001needle\u0002',
  })) : [] }),
}))

it('switches from recent chats to highlighted results and opens the keyboard selection', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const onClose = vi.fn()
  const onOpen = vi.fn()
  try {
    await act(async () => root.render(<IntlProvider locale="en">
      <ChatSearchDialog onClose={onClose} onOpen={onOpen} />
    </IntlProvider>))
    expect(document.querySelector('[role=option]')?.textContent).toContain('Recent chat')
    expect(document.querySelector('[role=option] img')?.getAttribute('src')).toBe(providerLogoSrc('codex'))
    await act(async () => userEvent.keyboard('needle'))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 175)) })
    await expect.poll(() => document.querySelectorAll('mark').length).toBe(4)
    expect(document.querySelector('[role=option] img')?.getAttribute('src')).toBe(providerLogoSrc('claude-code'))
    expect(document.querySelectorAll('[role=listbox] img')).toHaveLength(1)
    await act(async () => userEvent.keyboard('{ArrowDown}{Enter}'))
    expect(onClose).toHaveBeenCalledOnce()
    expect(onOpen).toHaveBeenCalledWith({ id: 3, tp: 'chat', title: 'Needle 3' }, 4)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
