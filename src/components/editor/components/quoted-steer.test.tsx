// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, expect, it, vi } from 'vitest'
import { selectedTextForChat, useSelectedTextStore } from '@/stores/selected-text-store'
import { persistBlobUrl } from '@/lib/attachments'
import { restoreSteerDraft, takeSteerDraft } from '../hooks/useChatActions'
import { InjectedSteerMessage } from './InjectedSteerMessage'
import { SteerTray } from './SteerTray'
import { steerPreview } from './steer-message'

vi.mock('@/lib/attachments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/attachments')>()),
  persistBlobUrl: vi.fn(),
}))

const quote = { id: 'selection', workspaceId: 8, chatId: 1, text: 'First line\n\nSecond line', createdAt: 0 }
const prompt = 'How did you fix this?'

afterEach(() => {
  useSelectedTextStore.setState({ items: [] })
})

it('takes a quote with no other attachment once, without consuming another chat or a later selection', async () => {
  const store = useSelectedTextStore.getState()
  store.add(quote)
  store.add({ ...quote, id: 'other', chatId: 2 })
  const quotes = selectedTextForChat(useSelectedTextStore.getState().items, 8, 1)
  const sending = takeSteerDraft(prompt, { files: [], quotes })
  store.add({ ...quote, id: 'next' })
  const sent = await sending

  expect(sent.files).toEqual([])
  expect(sent.content).toBe(
    '[File: selected-text.md]\nSelected text:\n\n> First line\n> \n> Second line\n[/File]\n\n' + prompt,
  )
  expect(useSelectedTextStore.getState().items.map((s) => s.id)).toEqual(['other', 'next'])
  expect(steerPreview(sent.content, 'Quote')).toBe('Quote · ' + prompt)
})

it('keeps the quote in the composer if an upload fails', async () => {
  useSelectedTextStore.getState().add(quote)
  vi.mocked(persistBlobUrl).mockRejectedValueOnce(new Error('offline'))
  const files = [{ id: 'image', type: 'file' as const, mediaType: 'image/png', url: 'blob:image' }]
  await expect(takeSteerDraft(prompt, { files, quotes: [quote] })).rejects.toThrow('offline')
  expect(useSelectedTextStore.getState().items).toEqual([quote])
})

it('restores a withdrawn quote as a chip and sends it exactly once on resubmit', async () => {
  useSelectedTextStore.getState().add(quote)
  const sent = await takeSteerDraft(prompt, { files: [], quotes: [quote] })
  expect(useSelectedTextStore.getState().items).toEqual([])
  const restored = restoreSteerDraft(sent, 'New instructions')
  expect(restored).toEqual({ text: prompt + '\n\nNew instructions', files: [] })
  const quotes = selectedTextForChat(useSelectedTextStore.getState().items, 8, 1)
  expect(quotes).toEqual([quote])
  const resent = await takeSteerDraft(restored.text, { files: [], quotes })
  expect(resent.content).toBe(sent.content + '\n\nNew instructions')
  expect(useSelectedTextStore.getState().items).toEqual([])
})

it('shows a compact quote in the tray and bubble, with the exact passage available on demand', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const sent = await takeSteerDraft(prompt, { files: [], quotes: [quote] })
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en">
          <SteerTray
            items={[{ ...sent, localId: 'local', status: 'sent' }]}
            canRetry
            canWithdraw={false}
            canSendNow={false}
            onControl={vi.fn()}
            onRetry={vi.fn()}
            onDismiss={vi.fn()}
          />
        </IntlProvider>,
      ),
    )
    expect(host.textContent).toContain('Quote')
    expect(host.textContent).toContain(prompt)
    expect(host.innerHTML).not.toMatch(/First line|selected-text.md|Selected text:/)

    const legacy = 'Selected text:\n\n> First line\n> \n> Second line\n\n' + prompt
    for (const text of [sent.content, legacy]) {
      act(() =>
        root.render(
          <IntlProvider locale="en">
            <InjectedSteerMessage injected={{ id: 'steer-1', text }} />
          </IntlProvider>,
        ),
      )
      const button = host.querySelector('button')!
      expect(button.textContent).toBe('Quote')
      expect(host.textContent).toBe('Quote' + prompt)
      act(() => button.click())
      expect(host.textContent).toBe('Quote' + quote.text + prompt)
      act(() => button.click())
      expect(host.textContent).toBe('Quote' + prompt)
    }
  } finally {
    act(() => root.unmount())
  }
})
