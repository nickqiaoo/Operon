import { describe, it, expect, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { convertToModelMessages, type UIMessage } from 'ai'
import { cleanupTempFiles, convertPrompt } from '../../../../agent-runtime/src/providers/codex/message-mapper.js'
import { convertToAcpPrompt } from '../../../../agent-runtime/src/providers/acp/message-mapper.js'
import { convertToClaudeMessages } from '../../../../agent-runtime/src/providers/claude/message-mapper.js'
import { convertToOpencodeMessages } from '../../../../agent-runtime/src/providers/opencode/message-mapper.js'

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'operon-msgutils-'))
process.env.OPERON_DATA_DIR = TMP_DIR

const { putAttachment } = await import('../attachment-store.js')
const { normalizeUiMessagesFileAttachments } = await import('./message-utils.js')

afterAll(() => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true })
})

const userMessage = (parts: UIMessage['parts']): UIMessage => ({ id: 'm1', role: 'user', parts }) as UIMessage

describe('normalizeUiMessagesFileAttachments — stored attachments', () => {
  it.each(['stored', 'inline'] as const)(
    'forwards %s image bytes through AI SDK conversion to every provider',
    async (source) => {
      const pixels = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
      const dataUrl = `data:image/png;base64,${pixels.toString('base64')}`
      const url =
        source === 'stored' ? putAttachment(pixels, { mediaType: 'image/png', filename: 'shot.png' }).url : dataUrl
      const messages = await convertToModelMessages(
        normalizeUiMessagesFileAttachments([
          userMessage([
            { type: 'file', mediaType: 'image/png', url, filename: 'shot.png' },
            { type: 'text', text: 'Describe this image' },
          ]),
        ]),
      )

      const codex = convertPrompt(messages, 'persistent')
      try {
        expect(codex.warnings).toEqual([])
        expect(codex.inputs).toContainEqual({ type: 'image', url: dataUrl })
        expect(codex.inputs).toContainEqual({ type: 'text', text: 'Describe this image' })
      } finally {
        cleanupTempFiles(codex.tempFiles)
      }
      const acp = convertToAcpPrompt(messages)
      expect(acp.warnings).toEqual([])
      expect(acp.prompt).toContainEqual({ type: 'image', data: pixels.toString('base64'), mimeType: 'image/png' })

      const claude = convertToClaudeMessages(messages)
      expect(claude.warnings ?? []).toEqual([])
      expect(claude.streamingContentParts).toContainEqual({
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: pixels.toString('base64') },
      })

      const opencode = convertToOpencodeMessages(messages)
      expect(opencode.warnings).toEqual([])
      expect(opencode.parts).toContainEqual({ type: 'file', mime: 'image/png', filename: 'shot.png', url: dataUrl })
    },
  )

  it('reads a stored image back as a data URL for the model', () => {
    const pixels = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    const stored = putAttachment(pixels, { mediaType: 'image/png', filename: 'shot.png' })

    const [message] = normalizeUiMessagesFileAttachments([
      userMessage([{ type: 'file', mediaType: 'image/png', url: stored.url, filename: 'shot.png' }]),
    ])

    const part = message.parts[0] as { type: string; url: string; mediaType: string }
    expect(part.type).toBe('file')
    expect(part.mediaType).toBe('image/png')
    // ai@7 parses every file url with `new URL()`; bare base64 would throw.
    expect(part.url).toBe(`data:image/png;base64,${pixels.toString('base64')}`)
  })

  it('degrades to a text note when the blob is missing', () => {
    const [message] = normalizeUiMessagesFileAttachments([
      userMessage([
        {
          type: 'file',
          mediaType: 'image/png',
          url: `/api/attachments/${'c'.repeat(64)}`,
          filename: 'gone.png',
        },
      ]),
    ])

    const part = message.parts[0] as { type: string; text: string }
    expect(part.type).toBe('text')
    expect(part.text).toContain('gone.png')
  })

  it('keeps inline data URLs as they are', () => {
    const [message] = normalizeUiMessagesFileAttachments([
      userMessage([{ type: 'file', mediaType: 'image/jpeg', url: 'data:image/jpeg;base64,QUJD' }]),
    ])

    expect((message.parts[0] as { url: string }).url).toBe('data:image/jpeg;base64,QUJD')
  })

  it('gives bare base64 from older transcripts its scheme back', async () => {
    const base64 = Buffer.alloc(96, 7).toString('base64')
    const messages = normalizeUiMessagesFileAttachments([
      userMessage([{ type: 'file', mediaType: 'image/png', url: base64 }]),
    ])

    expect((messages[0].parts[0] as { url: string }).url).toBe(`data:image/png;base64,${base64}`)
    // The regression: convertToModelMessages threw "Invalid URL" on a pasted image.
    await expect(convertToModelMessages(messages)).resolves.toHaveLength(1)
  })

  it('describes a non-image attachment by filename, not by hash', () => {
    const stored = putAttachment(Buffer.from('%PDF-1.4'), {
      mediaType: 'application/pdf',
      filename: 'spec.pdf',
    })

    const [message] = normalizeUiMessagesFileAttachments([
      userMessage([{ type: 'file', mediaType: 'application/pdf', url: stored.url, filename: 'spec.pdf' }]),
    ])

    const part = message.parts[0] as { type: string; text: string }
    expect(part.type).toBe('text')
    expect(part.text).toContain('spec.pdf')
    expect(part.text).not.toContain(stored.hash)
  })

  it('leaves assistant messages untouched', () => {
    const assistant = {
      id: 'a1',
      role: 'assistant',
      parts: [{ type: 'file', mediaType: 'image/png', url: '/api/attachments/x' }],
    } as unknown as UIMessage

    expect(normalizeUiMessagesFileAttachments([assistant])[0]).toBe(assistant)
  })
})
