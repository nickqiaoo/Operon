// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import type { ChannelMessage } from '@/types/channel'
import { ChannelMessageItem } from './ChannelMessageItem'

vi.mock('@/components/ui/markdown-renderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => content,
}))
vi.mock('./ChannelImages', () => ({ ChannelImages: () => <img alt="Attachment" /> }))

it('keeps touch actions tied to the saved message and never copies empty text', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const onReply = vi.fn()
  const writeText = vi.fn().mockResolvedValue(undefined)
  const message: ChannelMessage = {
    id: 8,
    channelId: 1,
    senderId: null,
    senderName: 'You',
    senderType: 'human',
    threadRootId: null,
    content: 'hi',
    replyCount: 0,
    lastReplyAt: null,
    createdAt: 10000,
  }
  const render = (changes: Partial<ChannelMessage>) =>
    act(async () =>
      root.render(
        <IntlProvider locale="en">
          <ChannelMessageItem message={{ ...message, ...changes }} agents={[]} onReply={onReply} />
        </IntlProvider>,
      ),
    )
  const action = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>(`[aria-label="${name}"]`)).at(-1)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  try {
    await render({ localState: 'sending' })
    expect(action('Reply')).toBeUndefined()
    expect(action('Copy')).toBeUndefined()
    await render({})
    await act(async () => action('Reply')!.click())
    expect(onReply).toHaveBeenCalledWith(8)
    await act(async () => action('Copy')!.click())
    expect(writeText).toHaveBeenCalledWith('hi')
    expect(action('Copied')).toBeTruthy()
    await render({ content: '', attachments: [{ url: 'image.png', mediaType: 'image/png' }] })
    expect(action('Reply')).toBeTruthy()
    expect(host.querySelector('button[aria-label^="Cop"]')).toBeNull()
  } finally {
    vi.unstubAllGlobals()
    await act(async () => root.unmount())
  }
})
