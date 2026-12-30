import { describe, expect, it } from 'vitest'
import type { RuntimeStreamPart } from '../../types.js'
import { ClaudeTextStreamBuilder } from './text-stream-builder.js'

function createBuilder(parts: RuntimeStreamPart[]) {
  const controller = {
    enqueue: (part: RuntimeStreamPart) => {
      parts.push(part)
    },
  } as ReadableStreamDefaultController<RuntimeStreamPart>

  return new ClaudeTextStreamBuilder({
    controller,
    modelId: 'sonnet',
    requestBody: { prompt: 'hello' },
    warnings: [],
    getSessionId: () => undefined,
  })
}

describe('ClaudeTextStreamBuilder', () => {
  it('does not flush a step for plain user echo messages', () => {
    const parts: RuntimeStreamPart[] = []
    const builder = createBuilder(parts)

    builder.emitStart()
    builder.handleStreamEvent(
      {
        type: 'stream_event',
        event: {
          type: 'message_start',
          message: {
            usage: {
              input_tokens: 10,
              output_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          },
        },
      } as never,
      false,
    )
    builder.handleStreamEvent(
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'Hi' },
        },
      } as never,
      false,
    )
    builder.handleStreamEvent(
      {
        type: 'stream_event',
        event: {
          type: 'message_stop',
        },
      } as never,
      false,
    )

    builder.handleUserMessage({
      type: 'user',
      message: {
        role: 'user',
        content: 'hello',
      },
      parent_tool_use_id: null,
      session_id: 'session-1',
    } as never)

    builder.handleAssistantMessage(
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hi! How can I help you today?' }],
        },
        parent_tool_use_id: null,
        session_id: 'session-1',
      } as never,
      false,
    )

    builder.handleResult(
      {
        type: 'result',
        subtype: 'success',
        session_id: 'session-1',
        usage: {
          input_tokens: 10,
          output_tokens: 12,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      } as never,
      false,
    )

    expect(parts.filter((part) => part.type === 'start-step')).toHaveLength(1)
    expect(parts.filter((part) => part.type === 'finish-step')).toHaveLength(1)
  })

  it('keeps tool state across multiple user tool error messages in the same step', () => {
    const parts: RuntimeStreamPart[] = []
    const builder = createBuilder(parts)

    builder.emitStart()
    builder.handleAssistantMessage(
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tool-1',
              name: 'Read',
              input: { file_path: '/tmp/a.ts' },
            },
            {
              type: 'tool_use',
              id: 'tool-2',
              name: 'Read',
              input: { file_path: '/tmp/b.ts' },
            },
          ],
        },
        parent_tool_use_id: null,
        session_id: 'session-1',
      } as never,
      false,
    )

    builder.handleUserMessage({
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_error',
            tool_use_id: 'tool-1',
            error: 'File does not exist',
          },
        ],
      },
      parent_tool_use_id: null,
      session_id: 'session-1',
    } as never)

    builder.handleUserMessage({
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_error',
            tool_use_id: 'tool-2',
            error: 'File does not exist',
          },
        ],
      },
      parent_tool_use_id: null,
      session_id: 'session-1',
    } as never)

    builder.handleResult(
      {
        type: 'result',
        subtype: 'success',
        session_id: 'session-1',
        usage: {
          input_tokens: 10,
          output_tokens: 2,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      } as never,
      false,
    )

    const toolCalls = parts.filter(
      (part): part is Extract<RuntimeStreamPart, { type: 'tool-call' }> => part.type === 'tool-call',
    )
    expect(toolCalls).toHaveLength(2)
    expect(toolCalls.map((part) => part.toolName)).toEqual(['Read', 'Read'])
    expect(toolCalls.map((part) => part.input)).toEqual(['{"file_path":"/tmp/a.ts"}', '{"file_path":"/tmp/b.ts"}'])

    const toolErrors = parts.filter(
      (part): part is Extract<RuntimeStreamPart, { type: 'tool-error' }> => part.type === 'tool-error',
    )
    expect(toolErrors).toHaveLength(2)
    expect(toolErrors.map((part) => part.toolName)).toEqual(['Read', 'Read'])
  })

  it('keeps an image Read result out of the stream', () => {
    const parts: RuntimeStreamPart[] = []
    const builder = createBuilder(parts)
    const bytes = 'iVBORw0KGgo'.repeat(2000)

    builder.emitStart()
    builder.handleAssistantMessage(
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'img-1', name: 'Read', input: { file_path: '/tmp/shot.png' } }],
        },
        parent_tool_use_id: null,
        session_id: 'session-1',
      } as never,
      false,
    )
    builder.handleUserMessage({
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'img-1',
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: bytes } }],
          },
        ],
      },
      parent_tool_use_id: null,
      session_id: 'session-1',
    } as never)

    const result = parts.find(
      (part): part is Extract<RuntimeStreamPart, { type: 'tool-result' }> => part.type === 'tool-result',
    )
    expect(result?.output).toBe('[image]')
    expect(JSON.stringify(result)).not.toContain(bytes.slice(0, 40))
  })

  it('does not emit duplicate text-end when a text block is closed before content_block_stop', () => {
    const parts: RuntimeStreamPart[] = []
    const builder = createBuilder(parts)

    builder.emitStart()
    builder.handleStreamEvent(
      {
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text' },
        },
      } as never,
      false,
    )
    builder.handleStreamEvent(
      {
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Hello' },
        },
      } as never,
      false,
    )
    builder.handleStreamEvent(
      {
        type: 'stream_event',
        parent_tool_use_id: null,
        event: {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'tool-1', name: 'Read' },
        },
      } as never,
      false,
    )
    builder.handleStreamEvent(
      {
        type: 'stream_event',
        event: {
          type: 'content_block_stop',
          index: 0,
        },
      } as never,
      false,
    )

    const textStarts = parts.filter(
      (part): part is Extract<RuntimeStreamPart, { type: 'text-start' }> => part.type === 'text-start',
    )
    const textEnds = parts.filter(
      (part): part is Extract<RuntimeStreamPart, { type: 'text-end' }> => part.type === 'text-end',
    )

    expect(textStarts).toHaveLength(1)
    expect(textEnds).toHaveLength(1)
    expect(textEnds[0]?.id).toBe(textStarts[0]?.id)
  })

  describe('narration', () => {
    // What the CLI sends for one thinking block in `thinking_display: 'updates'`
    // mode: the deltas, then the block's assistant message, then its stop.
    function streamThinking(
      builder: ClaudeTextStreamBuilder,
      index: number,
      chunks: string[],
      options: { narration?: boolean; display?: string; verdictAfterStop?: boolean } = {},
    ) {
      const display = options.display ?? 'updates'
      builder.handleStreamEvent(
        {
          type: 'stream_event',
          parent_tool_use_id: null,
          thinking_display: display,
          event: {
            type: 'content_block_start',
            index,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          },
        } as never,
        false,
      )
      for (const chunk of chunks) {
        builder.handleStreamEvent(
          {
            type: 'stream_event',
            parent_tool_use_id: null,
            thinking_display: display,
            event: { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: chunk } },
          } as never,
          false,
        )
      }
      const assistant = () =>
        builder.handleAssistantMessage(
          {
            type: 'assistant',
            parent_tool_use_id: null,
            thinking_display: display,
            ...(options.narration ? { narration_block_indexes: [0] } : {}),
            message: { role: 'assistant', content: [{ type: 'thinking', thinking: chunks.join(''), signature: 's' }] },
          } as never,
          false,
        )
      if (!options.verdictAfterStop) assistant()
      builder.handleStreamEvent(
        { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_stop', index } } as never,
        false,
      )
      if (options.verdictAfterStop) assistant()
    }

    const visible = (parts: RuntimeStreamPart[]) =>
      parts.flatMap((part) =>
        part.type === 'text-delta'
          ? [`text:${part.text}`]
          : part.type === 'reasoning-delta'
            ? [`reasoning:${part.text}`]
            : [],
      )

    it('shows a narration thinking block as text', () => {
      const parts: RuntimeStreamPart[] = []
      const builder = createBuilder(parts)
      builder.emitStart()
      streamThinking(builder, 0, [''])
      streamThinking(builder, 1, ['Found 30 folders. ', 'Next I read package.json.'], { narration: true })

      expect(visible(parts)).toEqual(['text:Found 30 folders. Next I read package.json.'])
      const starts = parts.filter((part) => part.type === 'reasoning-start').map((part) => part.id)
      const ends = parts.filter((part) => part.type === 'reasoning-end').map((part) => part.id)
      expect(ends).toEqual(starts)
      const textIndex = parts.findIndex((part) => part.type === 'text-start')
      expect(parts.slice(textIndex).map((part) => part.type)).toEqual(['text-start', 'text-delta', 'text-end'])
    })

    it('keeps ordinary thinking as reasoning', () => {
      const parts: RuntimeStreamPart[] = []
      const builder = createBuilder(parts)
      builder.emitStart()
      streamThinking(builder, 0, ['weighing ', 'options'])

      expect(visible(parts)).toEqual(['reasoning:weighing options'])
      expect(parts.filter((part) => part.type === 'reasoning-end')).toHaveLength(1)
      expect(parts.some((part) => part.type === 'text-start')).toBe(false)
    })

    it('streams thinking live outside the updates display mode', () => {
      const parts: RuntimeStreamPart[] = []
      const builder = createBuilder(parts)
      builder.emitStart()
      streamThinking(builder, 0, ['a', 'b'], { display: 'summarized' })

      expect(visible(parts)).toEqual(['reasoning:a', 'reasoning:b'])
    })

    it('falls back to reasoning when no verdict arrives before the next block', () => {
      const parts: RuntimeStreamPart[] = []
      const builder = createBuilder(parts)
      builder.emitStart()
      builder.handleStreamEvent(
        {
          type: 'stream_event',
          parent_tool_use_id: null,
          thinking_display: 'updates',
          event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
        } as never,
        false,
      )
      builder.handleStreamEvent(
        {
          type: 'stream_event',
          parent_tool_use_id: null,
          event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'late' } },
        } as never,
        false,
      )
      builder.handleStreamEvent(
        { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_stop', index: 0 } } as never,
        false,
      )
      expect(visible(parts)).toEqual([])
      builder.handleStreamEvent(
        {
          type: 'stream_event',
          parent_tool_use_id: null,
          event: {
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'tool_use', id: 'tool-1', name: 'Bash' },
          },
        } as never,
        false,
      )

      expect(visible(parts)).toEqual(['reasoning:late'])
      const reasoningEnd = parts.findIndex((part) => part.type === 'reasoning-end')
      const toolStart = parts.findIndex((part) => part.type === 'tool-input-start')
      expect(reasoningEnd).toBeGreaterThan(-1)
      expect(reasoningEnd).toBeLessThan(toolStart)
    })

    it('still shows narration whose verdict comes after the block stopped', () => {
      const parts: RuntimeStreamPart[] = []
      const builder = createBuilder(parts)
      builder.emitStart()
      streamThinking(builder, 0, ['Checking the config.'], { narration: true, verdictAfterStop: true })

      expect(visible(parts)).toEqual(['text:Checking the config.'])
      expect(parts.filter((part) => part.type === 'reasoning-end')).toHaveLength(1)
    })

    it('treats narration as text without stream events', () => {
      const parts: RuntimeStreamPart[] = []
      const builder = createBuilder(parts)
      builder.emitStart()
      builder.handleAssistantMessage(
        {
          type: 'assistant',
          parent_tool_use_id: null,
          narration_block_indexes: [1],
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'private', signature: 's' },
              { type: 'thinking', thinking: 'Reading the file now.', signature: 's' },
            ],
          },
        } as never,
        false,
      )

      expect(visible(parts)).toEqual(['text:Reading the file now.'])
    })
  })
})
