import { describe, expect, it } from 'vitest'
import type { FileUIPart, UIMessage } from 'ai'
import { conversationImages } from './conversation-images'

const read = (id: string, path: string) => ({
  type: 'dynamic-tool' as const,
  toolName: 'Read',
  toolCallId: id,
  state: 'output-available' as const,
  input: { file_path: path },
  output: '[image]',
})
const shot = (id: string, data: string) => ({
  type: 'dynamic-tool' as const,
  toolName: 'mcp__devtools__take_screenshot',
  toolCallId: id,
  state: 'output-available' as const,
  input: {},
  output: { content: [{ type: 'image', data, mimeType: 'image/png' }] },
})
const file = (filename: string, url: string): FileUIPart => ({ type: 'file', mediaType: 'image/png', filename, url })

const messages: UIMessage[] = [
  {
    id: 'u1',
    role: 'user',
    parts: [
      file('mine.png', 'data:image/png;base64,MINE'),
      { type: 'file', mediaType: 'text/plain', filename: 'a.txt', url: 'data:text/plain,a' },
      { type: 'text', text: 'Look' },
    ],
  },
  {
    id: 'a1',
    role: 'assistant',
    parts: [
      shot('s1', 'AAAA'),
      { type: 'data-injected-input', data: { id: 'steer-1', text: 'and this' } },
      read('r1', '/tmp/a.png'),
      { type: 'text', text: 'Saved /tmp/a.png and /tmp/b.png' },
    ],
  },
  { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Again' }] },
  { id: 'a2', role: 'assistant', parts: [read('r2', '/tmp/a.png'), { type: 'text', text: 'See /tmp/c.png' }] },
]

describe('conversationImages', () => {
  it('lists attachments, tool images, steer attachments and mentioned files in reading order', () => {
    const steers = new Map([['steer-1', [file('steer.png', 'data:image/png;base64,STEER')]]])
    const images = conversationImages(messages, steers, new Set(['a1']))
    expect(images.map((image) => image.name ?? image.path ?? image.src)).toEqual([
      'mine.png',
      'data:image/png;base64,AAAA',
      'steer.png',
      '/tmp/a.png',
      '/tmp/b.png',
      // The same file in a later message is its own stop; `/tmp/c.png` is not in a gallery.
      '/tmp/a.png',
    ])
    expect(new Set(images.map((image) => image.id)).size).toBe(images.length)
  })
})
