import fs from 'node:fs'
import type { UIMessageChunk } from 'ai'
import { afterAll, describe, expect, it, vi } from 'vitest'

const dir = vi.hoisted(() => `${process.env.TMPDIR ?? '/tmp'}/operon-chat-images-${process.pid}`)
vi.mock('./operon-runtime/paths.js', () => ({ OPERON_DATA_DIR: dir }))

import { getAttachment, parseAttachmentUrl } from './attachment-store.js'
import { linkChunkImages, linkMessageImages } from './chat-images.js'

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const bytes = Buffer.alloc(9_000, 7)
const data = bytes.toString('base64')
const LINK = /^\/api\/attachments\/[a-f0-9]{64}$/
const message = (output: unknown) => ({
  id: 'm',
  role: 'assistant',
  parts: [
    { type: 'text', text: 'hi' },
    { type: 'dynamic-tool', toolName: 't', output },
  ],
})
const outputOf = (output: unknown) => (linkMessageImages(message(output)).parts[1] as { output: unknown }).output

describe('images in tool outputs', () => {
  it('are linked in every shape providers use, and the link serves the bytes', () => {
    const mcp = outputOf({
      result: {
        content: [
          { type: 'text', text: 'ok' },
          { type: 'image', data, mimeType: 'image/png' },
        ],
      },
    }) as { result: { content: Array<Record<string, unknown>> } }
    const url = mcp.result.content[1]?.url as string
    expect(mcp.result.content[1]).toEqual({ type: 'image', mimeType: 'image/png', url: expect.stringMatching(LINK) })
    expect(mcp.result.content[0]).toEqual({ type: 'text', text: 'ok' })
    const stored = getAttachment(parseAttachmentUrl(url) ?? '')
    expect(stored?.data.equals(bytes)).toBe(true)
    expect(stored?.meta.mediaType).toBe('image/png')

    expect(outputOf([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }])).toEqual([
      { type: 'image', url },
    ])
    expect(
      outputOf({ _meta: { 'codex/toolSurface': { screenshot: { url: `data:image/png;base64,${data}` } } } }),
    ).toEqual({ _meta: { 'codex/toolSurface': { screenshot: { url } } } })
    expect(outputOf([{ type: 'input_image', image_url: { url: `data:image/png;base64,${data}` } }])).toEqual([
      { type: 'input_image', image_url: { url } },
    ])
  })

  it('leaves everything else, and the stored message, untouched', () => {
    const plain = message({ output: 'x'.repeat(20_000), list: [1, null, { a: true }] })
    expect(linkMessageImages(plain)).toBe(plain)
    const small = message([{ type: 'image', data: 'aGk=', mimeType: 'image/png' }])
    expect(linkMessageImages(small)).toBe(small)
    const embedded = message(`<img src="data:image/png;base64,${data}">`)
    expect(linkMessageImages(embedded)).toBe(embedded)
    const withImage = message([{ type: 'image', data, mimeType: 'image/png' }])
    const before = JSON.stringify(withImage)
    linkMessageImages(withImage)
    expect(JSON.stringify(withImage)).toBe(before)
  })

  it('are linked in a live turn too', async () => {
    const chunks: UIMessageChunk[] = [
      { type: 'text-delta', id: '1', delta: 'a' },
      { type: 'tool-output-available', toolCallId: 'c', output: [{ type: 'image', data, mimeType: 'image/png' }] },
    ]
    const out: UIMessageChunk[] = []
    for await (const chunk of ReadableStream.from(chunks).pipeThrough(linkChunkImages())) out.push(chunk)
    expect(out[0]).toBe(chunks[0])
    expect(out[1]).toMatchObject({ toolCallId: 'c', output: [{ type: 'image', url: expect.stringMatching(LINK) }] })
  })
})
